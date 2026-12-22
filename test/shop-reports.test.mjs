import { test } from 'node:test'
import assert from 'node:assert/strict'
import { salesReport, toCsv } from '../shop/reports.mjs'

const orders = [
  { id: 'o1', status: 'paid', total: 1000, createdAt: 1000, lines: [{ sku: 'A', qty: 2 }], refunds: [{ amount: 200 }] },
  { id: 'o2', status: 'delivered', total: 501, createdAt: 2000, lines: [{ sku: 'B', qty: 2 }, { sku: 'A', qty: 1 }], refunds: [] },
  { id: 'o3', status: 'cancelled', total: 999, createdAt: 1500, lines: [{ sku: 'C', qty: 9 }], refunds: [] },
  { id: 'o4', status: 'paid', total: 700, createdAt: 5000, lines: [{ sku: 'A', qty: 1 }], refunds: [] }
]

test('salesReport totals a period', () => {
  const report = salesReport(orders, { from: 1000, to: 5000 })
  assert.equal(report.orders, 2)
  assert.equal(report.gross, 1501)
  assert.equal(report.refunds, 200)
  assert.equal(report.net, 1301)
  assert.equal(report.averageOrder, 751)
  assert.deepEqual(report.topSkus, [{ sku: 'A', units: 3 }, { sku: 'B', units: 2 }])
})

test('salesReport on an empty period is all zeros', () => {
  const report = salesReport(orders, { from: 10000, to: 20000 })
  assert.deepEqual(report, { orders: 0, gross: 0, refunds: 0, net: 0, averageOrder: 0, topSkus: [] })
})

test('toCsv quotes awkward fields', () => {
  const csv = toCsv([{ id: 'a,"b"', status: 'paid', total: 100, createdAt: 0 }])
  assert.equal(csv, 'id,status,total,createdAt\n"a,""b""",paid,100,1970-01-01T00:00:00.000Z')
})
