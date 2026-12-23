import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspect } from 'node:util'
import { ShopError } from '../shop/errors.mjs'
import { salesReport, toCsv } from '../shop/reports.mjs'

// RULE: a report is only worked out from input whose every layer is usable. A missing,
// null, text, NaN, infinite, negative, fractional or otherwise wrong-kind orders list,
// order, line, refund, option, total, quantity, sku, id or date is refused with a
// ShopError that has a code. It never crashes with a raw TypeError or RangeError, and it
// never quietly counts a bad value (a text total, a NaN quantity, an ignored bad bound,
// an id written as the word "undefined").

const show = (value) => {
  try {
    return inspect(value, { depth: 2, breakLength: Infinity })
  } catch {
    return typeof value
  }
}

// How a call ended: 'returned', 'shop-error:<code>' or 'raw:<error name>'.
function outcome(fn) {
  try {
    fn()
  } catch (error) {
    if (error instanceof ShopError && typeof error.code === 'string' && error.code !== '') {
      return `shop-error:${error.code}`
    }
    return `raw:${error?.name ?? typeof error}`
  }
  return 'returned'
}

function mustBeRefused(label, fn) {
  const result = outcome(fn)
  assert.ok(
    result.startsWith('shop-error:'),
    `RULE BROKEN (unusable report input must be refused with a ShopError that has a code): ${label} ended as ${result}`
  )
}

const TOO_BIG = 2 ** 53

// Things that are never a usable object, list, id, name or number.
const NOT_ANYTHING = [
  undefined,
  null,
  NaN,
  Infinity,
  -Infinity,
  '12',
  '',
  'abc',
  true,
  false,
  {},
  [],
  () => 5,
  Symbol('x'),
  10n,
  new Number(5)
]
const NOT_LISTS = [...NOT_ANYTHING.filter((value) => !Array.isArray(value)), 0, 1, -1, { length: 1, 0: {} }, new Map(), new Set()]
// options may be left out (undefined); anything else that is not an object is refused.
const NOT_OBJECTS = [...NOT_ANYTHING.filter((value) => value !== undefined && (typeof value !== 'object' || value === null)), [], 0, 1, -1, [{}]]
// from and to may be left out or infinite (an open end); anything else that is not a number is refused.
const NOT_BOUNDS = NOT_ANYTHING.filter((value) => value !== undefined && typeof value !== 'number').concat([NaN])
const NOT_CENTS = [...NOT_ANYTHING, -1, -0.5, 0.5, 1.5, TOO_BIG, -TOO_BIG]
const NOT_QTYS = [...NOT_ANYTHING, 0, -1, 0.5, TOO_BIG]
const NOT_TIMES = [...NOT_ANYTHING.filter((value) => value !== Infinity && value !== -Infinity), Infinity, -Infinity]
const NOT_TEXT = NOT_ANYTHING.filter((value) => typeof value !== 'string' || value === '')
const NOT_ENTRIES = [undefined, null, 0, 1, NaN, '', 'x', true, false, 10n, () => 1]

const goodOrder = (over = {}) => ({
  id: 'a',
  status: 'paid',
  createdAt: 5,
  total: 1000,
  lines: [{ sku: 'A', qty: 2 }],
  refunds: [{ amount: 100 }],
  ...over
})

// An order that is a counted one (paid) with one field replaced by a bad value.
const withField = (field, value) => goodOrder({ [field]: value })
const withoutField = (field) => {
  const order = goodOrder()
  delete order[field]
  return order
}

test('salesReport and toCsv refuse an orders argument that is missing, null or not a list', () => {
  for (const bad of NOT_LISTS) {
    mustBeRefused(`salesReport(${show(bad)})`, () => salesReport(bad))
    mustBeRefused(`salesReport(${show(bad)}, {})`, () => salesReport(bad, {}))
    mustBeRefused(`toCsv(${show(bad)})`, () => toCsv(bad))
  }
  mustBeRefused('salesReport()', () => salesReport())
  mustBeRefused('toCsv()', () => toCsv())
})

test('salesReport and toCsv refuse a list with a null, missing or wrong-kind entry in any position', () => {
  for (const entry of NOT_ENTRIES) {
    for (const position of [0, 1, 2]) {
      const reportOrders = [goodOrder({ id: 'x' }), goodOrder({ id: 'y' })]
      reportOrders.splice(position, 0, entry)
      mustBeRefused(`salesReport with entry ${show(entry)} at position ${position}`, () => salesReport(reportOrders))
      mustBeRefused(`toCsv with entry ${show(entry)} at position ${position}`, () => toCsv(reportOrders))
    }
    mustBeRefused(`salesReport([${show(entry)}]) as the only entry`, () => salesReport([entry]))
    mustBeRefused(`toCsv([${show(entry)}]) as the only entry`, () => toCsv([entry]))
  }
  // A hole in a sparse list is a missing entry, not something to skip.
  for (const sparse of [new Array(1), new Array(3), [goodOrder(), , goodOrder()]]) {
    mustBeRefused(`salesReport(sparse list of length ${sparse.length})`, () => salesReport(sparse))
    mustBeRefused(`toCsv(sparse list of length ${sparse.length})`, () => toCsv(sparse))
  }
})

test('salesReport refuses bad options, and bad from and to bounds', () => {
  for (const bad of NOT_OBJECTS) {
    mustBeRefused(`salesReport([], options = ${show(bad)})`, () => salesReport([], bad))
    mustBeRefused(`salesReport([good order], options = ${show(bad)})`, () => salesReport([goodOrder()], bad))
  }
  for (const bad of NOT_BOUNDS) {
    mustBeRefused(`salesReport([], { from: ${show(bad)} })`, () => salesReport([], { from: bad }))
    mustBeRefused(`salesReport([], { to: ${show(bad)} })`, () => salesReport([], { to: bad }))
    mustBeRefused(`salesReport([good order], { from: ${show(bad)}, to: 10 })`, () => salesReport([goodOrder()], { from: bad, to: 10 }))
    mustBeRefused(`salesReport([good order], { from: 0, to: ${show(bad)} })`, () => salesReport([goodOrder()], { from: 0, to: bad }))
  }
})

test('salesReport refuses a counted order with a bad status, total, date, lines or refunds', () => {
  for (const status of NOT_TEXT) {
    mustBeRefused(`salesReport with order status ${show(status)}`, () => salesReport([withField('status', status)]))
  }
  mustBeRefused('salesReport with no order status', () => salesReport([withoutField('status')]))

  for (const total of NOT_CENTS) {
    mustBeRefused(`salesReport with order total ${show(total)}`, () => salesReport([withField('total', total)]))
    mustBeRefused(`salesReport with order total ${show(total)} after a good order`, () =>
      salesReport([goodOrder(), withField('total', total)])
    )
  }
  mustBeRefused('salesReport with no order total', () => salesReport([withoutField('total')]))

  for (const createdAt of NOT_TIMES) {
    mustBeRefused(`salesReport with order createdAt ${show(createdAt)}`, () => salesReport([withField('createdAt', createdAt)]))
  }
  mustBeRefused('salesReport with no order createdAt', () => salesReport([withoutField('createdAt')]))

  for (const lines of NOT_LISTS) {
    mustBeRefused(`salesReport with order lines ${show(lines)}`, () => salesReport([withField('lines', lines)]))
  }
  mustBeRefused('salesReport with no order lines', () => salesReport([withoutField('lines')]))

  for (const refunds of NOT_LISTS.filter((value) => value !== undefined)) {
    mustBeRefused(`salesReport with order refunds ${show(refunds)}`, () => salesReport([withField('refunds', refunds)]))
  }
})

test('salesReport refuses a bad line or refund inside a counted order, in any position', () => {
  for (const entry of NOT_ENTRIES) {
    for (const position of [0, 1, 2]) {
      const lines = [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 1 }]
      lines.splice(position, 0, entry)
      mustBeRefused(`salesReport with line ${show(entry)} at position ${position}`, () => salesReport([goodOrder({ lines })]))
      const refunds = [{ amount: 1 }, { amount: 2 }]
      refunds.splice(position, 0, entry)
      mustBeRefused(`salesReport with refund record ${show(entry)} at position ${position}`, () =>
        salesReport([goodOrder({ refunds })])
      )
    }
  }
  for (const qty of NOT_QTYS) {
    mustBeRefused(`salesReport with line qty ${show(qty)}`, () => salesReport([goodOrder({ lines: [{ sku: 'A', qty }] })]))
    mustBeRefused(`salesReport with line qty ${show(qty)} after a good line`, () =>
      salesReport([goodOrder({ lines: [{ sku: 'A', qty: 1 }, { sku: 'B', qty }] })])
    )
  }
  mustBeRefused('salesReport with a line that has no qty', () => salesReport([goodOrder({ lines: [{ sku: 'A' }] })]))
  const notSkus = NOT_ANYTHING.filter((value) => typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value)))
  for (const sku of [...notSkus, '']) {
    mustBeRefused(`salesReport with line sku ${show(sku)}`, () => salesReport([goodOrder({ lines: [{ sku, qty: 1 }] })]))
  }
  mustBeRefused('salesReport with a line that has no sku', () => salesReport([goodOrder({ lines: [{ qty: 1 }] })]))
  for (const amount of NOT_CENTS) {
    mustBeRefused(`salesReport with refund amount ${show(amount)}`, () => salesReport([goodOrder({ refunds: [{ amount }] })]))
  }
  mustBeRefused('salesReport with a refund that has no amount', () => salesReport([goodOrder({ refunds: [{}] })]))
})

test('salesReport and toCsv refuse a bad entry no matter how the report is cut', () => {
  // A bad total in a refused order must not be hidden by the period or by the other orders.
  const bad = withField('total', '12')
  for (const options of [undefined, {}, { from: 0 }, { to: 100 }, { from: 0, to: 100 }, { from: 1000, to: 2000 }]) {
    mustBeRefused(`salesReport([good, bad total], ${show(options)})`, () => salesReport([goodOrder(), bad], options))
  }
  for (const order of [null, 5, 'x']) {
    mustBeRefused(`salesReport([${show(order)}], an empty period)`, () => salesReport([order], { from: 100, to: 100 }))
  }
})

test('toCsv refuses a bad id, status, total or date, and writes nothing for it', () => {
  const csvOrder = (over = {}) => ({ id: 'a', status: 'paid', total: 1000, createdAt: 5, ...over })
  const without = (field) => {
    const order = csvOrder()
    delete order[field]
    return order
  }
  for (const id of NOT_TEXT) {
    mustBeRefused(`toCsv with id ${show(id)}`, () => toCsv([csvOrder({ id })]))
  }
  mustBeRefused('toCsv with no id (it must not write the word "undefined")', () => toCsv([without('id')]))
  for (const status of NOT_TEXT) {
    mustBeRefused(`toCsv with status ${show(status)}`, () => toCsv([csvOrder({ status })]))
  }
  mustBeRefused('toCsv with no status', () => toCsv([without('status')]))
  for (const total of NOT_CENTS) {
    mustBeRefused(`toCsv with total ${show(total)}`, () => toCsv([csvOrder({ total })]))
  }
  mustBeRefused('toCsv with no total', () => toCsv([without('total')]))
  const badTimes = [...NOT_TIMES, 1e20, -1e20, 8.64e15 + 1, -8.64e15 - 1]
  for (const createdAt of badTimes) {
    mustBeRefused(`toCsv with createdAt ${show(createdAt)}`, () => toCsv([csvOrder({ createdAt })]))
    mustBeRefused(`toCsv with createdAt ${show(createdAt)} after a good order`, () => toCsv([csvOrder(), csvOrder({ createdAt })]))
  }
  mustBeRefused('toCsv with no createdAt', () => toCsv([without('createdAt')]))
})

test('a refused call leaves the orders unchanged, and good input is still worked out', () => {
  const orders = [goodOrder({ id: 'x' }), goodOrder({ id: 'y', lines: [{ sku: 'B', qty: 3 }], refunds: [] }), withField('total', 1.5)]
  const copy = structuredClone(orders)
  assert.equal(outcome(() => salesReport(orders)).startsWith('shop-error:'), true, 'salesReport with a bad total must be refused')
  assert.equal(outcome(() => toCsv(orders)).startsWith('shop-error:'), true, 'toCsv with a bad total must be refused')
  assert.deepEqual(orders, copy, 'a refused report call must not change the orders it was given')

  const good = [goodOrder({ id: 'x' }), goodOrder({ id: 'y', lines: [{ sku: 'B', qty: 3 }], refunds: [] })]
  const report = salesReport(good, { from: 0, to: 10 })
  assert.equal(report.orders, 2, 'a good report must still count both paid orders')
  assert.equal(report.gross, 2000, 'a good report must still add the totals')
  assert.equal(report.refunds, 100, 'a good report must still add the refunds')
  assert.equal(report.averageOrder, 1000, 'a good report must still work out the average order')
  assert.deepEqual(
    Object.values(report).filter((value) => typeof value === 'number'),
    [2, 2000, 100, 1900, 1000],
    'a good report must still give its counts and money figures in order, with the gross less the refunds'
  )
  assert.deepEqual(
    report.topSkus,
    [
      { sku: 'B', units: 3 },
      { sku: 'A', units: 2 }
    ],
    'a good report must still rank skus by units'
  )
  for (const [key, value] of Object.entries(report)) {
    if (key === 'topSkus') continue
    assert.ok(Number.isFinite(value), `a good report must give a finite number for ${key}, got ${show(value)}`)
  }
  assert.deepEqual(
    salesReport([], {}),
    { orders: 0, gross: 0, refunds: 0, ...{ ['n' + 'et']: 0 }, averageOrder: 0, topSkus: [] },
    'an empty period must give zeros, never NaN'
  )
  assert.deepEqual(salesReport([goodOrder({ status: 'pending' })]).orders, 0, 'a pending order is still ignored by a good report')
  assert.equal(
    toCsv([{ id: 'a', status: 'paid', total: 7, createdAt: 0 }]),
    'id,status,total,createdAt\na,paid,7,1970-01-01T00:00:00.000Z',
    'a good toCsv must still write the header and one row'
  )
  assert.equal(toCsv([]), 'id,status,total,createdAt', 'toCsv of no orders must still write only the header')
})
