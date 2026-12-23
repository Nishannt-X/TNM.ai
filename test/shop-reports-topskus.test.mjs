import { test } from 'node:test'
import assert from 'node:assert/strict'
import { salesReport } from '../shop/reports.mjs'

function order(id, lines) {
  return { id, status: 'paid', total: 100, createdAt: 1, lines, refunds: [] }
}

test('topSkus ranks by units descending even when sku order disagrees', () => {
  const report = salesReport([order('o1', [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 3 }, { sku: 'C', qty: 2 }])])
  assert.deepEqual(report.topSkus, [
    { sku: 'B', units: 3 },
    { sku: 'C', units: 2 },
    { sku: 'A', units: 1 }
  ])
})

test('topSkus breaks unit ties by sku ascending regardless of insertion order', () => {
  const report = salesReport([order('o1', [{ sku: 'C', qty: 2 }, { sku: 'A', qty: 2 }, { sku: 'B', qty: 2 }])])
  assert.deepEqual(report.topSkus, [
    { sku: 'A', units: 2 },
    { sku: 'B', units: 2 },
    { sku: 'C', units: 2 }
  ])
})

test('topSkus mixes unit ranking and sku tie-breaks and keeps only five', () => {
  const lines = [
    { sku: 'G', qty: 1 },
    { sku: 'F', qty: 1 },
    { sku: 'E', qty: 5 },
    { sku: 'D', qty: 2 },
    { sku: 'C', qty: 5 },
    { sku: 'B', qty: 2 },
    { sku: 'A', qty: 1 }
  ]
  const report = salesReport([order('o1', lines)])
  assert.deepEqual(report.topSkus, [
    { sku: 'C', units: 5 },
    { sku: 'E', units: 5 },
    { sku: 'B', units: 2 },
    { sku: 'D', units: 2 },
    { sku: 'A', units: 1 }
  ])
})

test('topSkus treats skus that compare equal as a tie and keeps their first-seen order', () => {
  const report = salesReport([order('o1', [{ sku: '1', qty: 2 }, { sku: 1, qty: 2 }])])
  assert.deepEqual(report.topSkus, [
    { sku: '1', units: 2 },
    { sku: 1, units: 2 }
  ])
})

test('topSkus sums units across orders before ranking', () => {
  const report = salesReport([
    order('o1', [{ sku: 'Z', qty: 1 }, { sku: 'Y', qty: 2 }]),
    order('o2', [{ sku: 'Z', qty: 2 }, { sku: 'X', qty: 3 }])
  ])
  assert.deepEqual(report.topSkus, [
    { sku: 'X', units: 3 },
    { sku: 'Z', units: 3 },
    { sku: 'Y', units: 2 }
  ])
})
