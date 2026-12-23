import { test } from 'node:test'
import assert from 'node:assert/strict'
import { salesReport } from '../shop/reports.mjs'

function order(id, lines) {
  return { id, status: 'paid', total: 100, createdAt: 1, lines, refunds: [] }
}

test('topSkus orders many equal-unit skus by sku ascending and keeps the smallest five', () => {
  const lines = []
  for (let i = 199; i >= 0; i--) lines.push({ sku: `S${String(i).padStart(3, '0')}`, qty: 2 })
  const report = salesReport([order('o1', lines)])
  assert.deepEqual(
    report.topSkus,
    ['S000', 'S001', 'S002', 'S003', 'S004'].map((sku) => ({ sku, units: 2 }))
  )
})

test('topSkus ranks a high-unit sku first among many tied skus and sorts the rest by sku', () => {
  const lines = []
  for (let i = 0; i < 100; i++) lines.push({ sku: `T${String(99 - i).padStart(2, '0')}`, qty: 1 })
  lines.push({ sku: 'Z', qty: 3 })
  lines.push({ sku: 'Y', qty: 3 })
  const report = salesReport([order('o1', lines)])
  assert.deepEqual(report.topSkus, [
    { sku: 'Y', units: 3 },
    { sku: 'Z', units: 3 },
    { sku: 'T00', units: 1 },
    { sku: 'T01', units: 1 },
    { sku: 'T02', units: 1 }
  ])
})
