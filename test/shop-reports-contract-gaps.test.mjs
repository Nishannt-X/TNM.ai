import { test } from 'node:test'
import assert from 'node:assert/strict'
import { salesReport, toCsv } from '../shop/reports.mjs'

function order(id, status, createdAt, total, lines = [], refunds = []) {
  return { id, status, createdAt, total, lines, refunds }
}

test('salesReport counts paid, shipped and delivered orders and ignores pending and cancelled', () => {
  const report = salesReport([
    order('a', 'paid', 1, 100, [{ sku: 'P', qty: 1 }]),
    order('b', 'shipped', 2, 200, [{ sku: 'S', qty: 2 }]),
    order('c', 'delivered', 3, 400, [{ sku: 'D', qty: 3 }]),
    order('d', 'pending', 4, 800, [{ sku: 'X', qty: 9 }], [{ amount: 50 }]),
    order('e', 'cancelled', 5, 1600, [{ sku: 'Y', qty: 9 }], [{ amount: 60 }])
  ])
  assert.equal(report.orders, 3)
  assert.equal(report.gross, 700)
  assert.equal(report.refunds, 0)
  assert.equal(report.net, 700)
  assert.equal(report.averageOrder, 233)
  assert.deepEqual(report.topSkus, [
    { sku: 'D', units: 3 },
    { sku: 'S', units: 2 },
    { sku: 'P', units: 1 }
  ])
})

test('salesReport treats from as inclusive and to as exclusive', () => {
  const orders = [
    order('a', 'paid', 99, 1),
    order('b', 'paid', 100, 10),
    order('c', 'paid', 150, 100),
    order('d', 'paid', 199, 1000),
    order('e', 'paid', 200, 10000)
  ]
  const report = salesReport(orders, { from: 100, to: 200 })
  assert.equal(report.orders, 3)
  assert.equal(report.gross, 1110)
})

test('salesReport with only from or only to leaves the other side open', () => {
  const orders = [order('a', 'paid', -5, 1), order('b', 'paid', 10, 10), order('c', 'paid', 1e15, 100)]
  assert.equal(salesReport(orders).gross, 111)
  assert.equal(salesReport(orders, {}).gross, 111)
  assert.equal(salesReport(orders, { from: 10 }).gross, 110)
  assert.equal(salesReport(orders, { to: 10 }).gross, 1)
  assert.equal(salesReport(orders, { to: 1e15 }).gross, 11)
})

test('salesReport sums every refund record of counted orders only and tolerates a missing refunds list', () => {
  const noRefunds = { id: 'n', status: 'paid', createdAt: 1, total: 500, lines: [] }
  const report = salesReport([
    order('a', 'paid', 1, 1000, [], [{ amount: 100 }, { amount: 25 }]),
    order('b', 'delivered', 2, 2000, [], [{ amount: 300 }]),
    noRefunds,
    order('c', 'cancelled', 3, 4000, [], [{ amount: 1000 }]),
    order('d', 'paid', 99, 8000, [], [{ amount: 2000 }])
  ], { from: 0, to: 50 })
  assert.equal(report.orders, 3)
  assert.equal(report.gross, 3500)
  assert.equal(report.refunds, 425)
  assert.equal(report.net, 3075)
})

test('salesReport rounds the average half up and below half down', () => {
  assert.equal(salesReport([order('a', 'paid', 1, 100), order('b', 'paid', 1, 100), order('c', 'paid', 1, 101)]).averageOrder, 100)
  assert.equal(salesReport([order('a', 'paid', 1, 100), order('b', 'paid', 1, 101)]).averageOrder, 101)
  assert.equal(salesReport([order('a', 'paid', 1, 100), order('b', 'paid', 1, 100), order('c', 'paid', 1, 102)]).averageOrder, 101)
  assert.equal(salesReport([order('a', 'paid', 1, 7)]).averageOrder, 7)
})

test('salesReport sums repeated skus inside one order and keeps only the top five', () => {
  const report = salesReport([
    order('a', 'paid', 1, 1, [
      { sku: 'A', qty: 1 },
      { sku: 'B', qty: 1 },
      { sku: 'A', qty: 4 },
      { sku: 'C', qty: 2 },
      { sku: 'D', qty: 2 },
      { sku: 'E', qty: 2 },
      { sku: 'F', qty: 2 },
      { sku: 'G', qty: 2 }
    ])
  ])
  assert.equal(report.topSkus.length, 5)
  assert.deepEqual(report.topSkus, [
    { sku: 'A', units: 5 },
    { sku: 'C', units: 2 },
    { sku: 'D', units: 2 },
    { sku: 'E', units: 2 },
    { sku: 'F', units: 2 }
  ])
})

test('salesReport of no orders at all returns zeros', () => {
  assert.deepEqual(salesReport([]), { orders: 0, gross: 0, refunds: 0, net: 0, averageOrder: 0, topSkus: [] })
})

test('toCsv of no orders is just the header', () => {
  assert.equal(toCsv([]), 'id,status,total,createdAt')
})

test('toCsv writes one row per order, joined by newlines, with ISO dates', () => {
  const csv = toCsv([
    { id: 'o1', status: 'paid', total: 1050, createdAt: 0 },
    { id: 'o2', status: 'shipped', total: 0, createdAt: 86400000 * 365 + 1234 }
  ])
  assert.equal(
    csv,
    'id,status,total,createdAt\no1,paid,1050,1970-01-01T00:00:00.000Z\no2,shipped,0,1971-01-01T00:00:01.234Z'
  )
})

test('toCsv quotes fields with a comma, a quote, a newline or a carriage return, and only those', () => {
  const row = (id, status = 'paid') => toCsv([{ id, status, total: 5, createdAt: 0 }]).split('\n').slice(1).join('\n')
  const date = '1970-01-01T00:00:00.000Z'
  assert.equal(row('plain'), `plain,paid,5,${date}`)
  assert.equal(row('a,b'), `"a,b",paid,5,${date}`)
  assert.equal(row('a"b'), `"a""b",paid,5,${date}`)
  assert.equal(row('a\nb'), `"a\nb",paid,5,${date}`)
  assert.equal(row('a\rb'), `"a\rb",paid,5,${date}`)
  assert.equal(row('""'), `"""""",paid,5,${date}`)
  assert.equal(row('x', 'on,hold'), `x,"on,hold",5,${date}`)
  assert.equal(row("it's a space"), `it's a space,paid,5,${date}`)
})
