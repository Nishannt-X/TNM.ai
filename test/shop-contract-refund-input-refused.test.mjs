import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspect } from 'node:util'
import { ShopError } from '../shop/errors.mjs'
import { refund } from '../shop/refunds.mjs'

// RULE: a refund is only worked out from a request whose every layer has been checked. If the
// order, its status, its lines, its money, its earlier refunds, the items to refund or the
// time is missing, null, of the wrong kind (text, Symbol, object without a prototype ...),
// not a whole number or out of range, the refund is refused with a ShopError that has a code.
// It never ends as a raw JavaScript error, never stores a bad time, never produces a NaN or
// negative amount, and a refused refund leaves the order exactly as it was.

const show = (value) => {
  try {
    return inspect(value, { depth: 2, breakLength: Infinity })
  } catch {
    return typeof value
  }
}

const nullProto = () => Object.assign(Object.create(null), { sku: 'A', qty: 1 })

function baseOrder() {
  return {
    id: 'o',
    status: 'paid',
    lines: [
      { sku: 'A', qty: 2, paid: 101 },
      { sku: 'B', qty: 1, paid: 50 }
    ],
    shipping: 7,
    total: 158,
    refunds: []
  }
}
const baseItems = () => [{ sku: 'A', qty: 1 }]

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

// Runs one refund that must be refused, and checks the order was left untouched.
function mustBeRefused(label, given, codes) {
  // A key that is present counts as given, even when its value is undefined.
  const order = 'order' in given ? given.order : baseOrder()
  const items = 'items' in given ? given.items : baseItems()
  const now = 'now' in given ? given.now : 1
  const before = typeof order === 'object' && order !== null ? structuredCloneSafe(order) : undefined
  const result = outcome(() => refund(order, items, now))
  assert.ok(
    result.startsWith('shop-error:'),
    `RULE BROKEN (a bad refund request must be refused with a ShopError that has a code): ${label} ended as ${result}`
  )
  if (codes) {
    assert.ok(codes.includes(result.slice('shop-error:'.length)), `${label} must be refused with one of ${codes.join('/')} but ended as ${result}`)
  }
  if (before !== undefined) {
    assert.deepEqual(order, before, `RULE BROKEN (a refused refund must leave the order unchanged): ${label} changed the order`)
  }
}

function structuredCloneSafe(order) {
  // Orders in these tests are plain data; Symbols and null-prototype objects are cloned by hand.
  return deepCopy(order)
}
function deepCopy(value) {
  if (Array.isArray(value)) return value.map(deepCopy)
  const proto = typeof value === 'object' && value !== null ? Object.getPrototypeOf(value) : undefined
  if (proto === null || proto === Object.prototype) {
    const copy = Object.getPrototypeOf(value) === null ? Object.create(null) : {}
    for (const key of Reflect.ownKeys(value)) copy[key] = deepCopy(value[key])
    return copy
  }
  return value
}

const NOT_OBJECTS = [undefined, null, 0, 1, NaN, '', 'x', true, false, 10n, Symbol('s'), () => 1, [], [{}]]
const NOT_LISTS = [undefined, null, 0, 1, NaN, '', 'x', true, 10n, Symbol('s'), () => 1, {}, { length: 1, 0: {} }, new Map(), new Set(), nullProto()]
// Not a usable whole count or amount of cents (qty and cents).
const NOT_COUNTS = [undefined, null, NaN, Infinity, -Infinity, -1, 0.5, 1.5, 2 ** 53, 1e300, '1', 'x', '', true, 10n, Symbol('n'), {}, [], nullProto(), () => 1]
const NOT_STRINGS = [undefined, null, 0, 1, NaN, true, false, 10n, Symbol('x'), {}, [], ['A'], nullProto(), () => 1]
const NOT_TIMES = [undefined, null, NaN, Infinity, -Infinity, -1, '1', 'x', '', true, 10n, Symbol('t'), {}, [], nullProto(), () => 1]
const BUILTIN_NAMES = ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf', 'length']

test('refund refuses a missing, null or wrong-kind order, and an order that is not refundable, with a coded ShopError', () => {
  for (const bad of NOT_OBJECTS) {
    mustBeRefused(`refund(order = ${show(bad)}, items, 1)`, { order: bad })
  }
  mustBeRefused('refund(order = null-prototype object, items, 1)', { order: nullProto() })
  const notRefundable = [undefined, null, 0, 5, NaN, true, 10n, Symbol('s'), {}, [], nullProto(), () => 1, 'pending', 'cancelled', '', 'PAID', ...BUILTIN_NAMES]
  for (const status of notRefundable) {
    mustBeRefused(`refund with order.status = ${show(status)}`, { order: { ...baseOrder(), status } }, ['NOT_REFUNDABLE'])
  }
  for (const status of ['paid', 'shipped', 'delivered']) {
    assert.equal(refund({ ...baseOrder(), status }, baseItems(), 1).amount, 51, `a ${status} order must still be refundable (first unit of 101 is 51)`)
  }
})

test('refund refuses missing, null or wrong-kind lines, line entries and line fields', () => {
  for (const lines of NOT_LISTS) {
    mustBeRefused(`refund with order.lines = ${show(lines)}`, { order: { ...baseOrder(), lines } })
  }
  for (const entry of [...NOT_OBJECTS, nullProto()]) {
    for (const position of [0, 1, 2]) {
      const lines = baseOrder().lines
      lines.splice(position, 0, entry)
      mustBeRefused(`refund with order.lines entry ${show(entry)} at position ${position}`, { order: { ...baseOrder(), lines } })
    }
  }
  for (const sku of NOT_STRINGS) {
    mustBeRefused(`refund with a line sku = ${show(sku)}`, { order: { ...baseOrder(), lines: [{ sku, qty: 2, paid: 101 }] } })
  }
  for (const qty of [...NOT_COUNTS, 0, 2 ** 40, 10001]) {
    mustBeRefused(`refund with a line qty = ${show(qty)}`, { order: { ...baseOrder(), lines: [{ sku: 'A', qty, paid: 101 }] } })
  }
  for (const paid of NOT_COUNTS) {
    mustBeRefused(`refund with a line paid = ${show(paid)}`, { order: { ...baseOrder(), lines: [{ sku: 'A', qty: 2, paid }] } })
  }
})

test('refund refuses a missing or bad shipping or total, and never answers NaN', () => {
  for (const field of ['shipping', 'total']) {
    for (const bad of NOT_COUNTS) {
      mustBeRefused(`refund with order.${field} = ${show(bad)}`, { order: { ...baseOrder(), [field]: bad }, items: [{ sku: 'A', qty: 2 }, { sku: 'B', qty: 1 }] })
    }
    const order = baseOrder()
    delete order[field]
    mustBeRefused(`refund with order.${field} missing`, { order, items: [{ sku: 'A', qty: 2 }, { sku: 'B', qty: 1 }] })
  }
})

test('refund refuses a bad list of earlier refunds, bad records and bad items inside them', () => {
  for (const refunds of NOT_LISTS.filter((value) => value !== undefined)) {
    mustBeRefused(`refund with order.refunds = ${show(refunds)}`, { order: { ...baseOrder(), refunds } })
  }
  for (const entry of [...NOT_OBJECTS, nullProto()]) {
    for (const position of [0, 1]) {
      const refunds = [{ amount: 10, items: [{ sku: 'B', qty: 1 }], shipping: false }]
      refunds.splice(position, 0, entry)
      mustBeRefused(`refund with order.refunds entry ${show(entry)} at position ${position}`, { order: { ...baseOrder(), refunds } })
    }
  }
  const record = (over) => ({ amount: 10, items: [{ sku: 'B', qty: 1 }], shipping: false, ...over })
  for (const amount of NOT_COUNTS) {
    mustBeRefused(`refund with a refund record amount = ${show(amount)}`, { order: { ...baseOrder(), refunds: [record({ amount })] } })
  }
  for (const recordItems of NOT_LISTS) {
    mustBeRefused(`refund with a refund record items = ${show(recordItems)}`, { order: { ...baseOrder(), refunds: [record({ items: recordItems })] } })
  }
  const missing = { amount: 0 }
  mustBeRefused('refund with a refund record without items', { order: { ...baseOrder(), refunds: [missing] } })
  for (const entry of [...NOT_OBJECTS, Object.create(null)]) {
    mustBeRefused(`refund with a refund record item ${show(entry)}`, { order: { ...baseOrder(), refunds: [record({ items: [entry] })] } })
  }
  for (const sku of NOT_STRINGS) {
    mustBeRefused(`refund with a refund record item sku = ${show(sku)}`, { order: { ...baseOrder(), refunds: [record({ items: [{ sku, qty: 1 }] })] } })
  }
  for (const qty of NOT_COUNTS) {
    mustBeRefused(`refund with a refund record item qty = ${show(qty)}`, { order: { ...baseOrder(), refunds: [record({ items: [{ sku: 'B', qty }] })] } })
  }
})

test('refund refuses missing, null or wrong-kind items to refund, and bad entries, skus and quantities in them', () => {
  for (const items of NOT_LISTS) {
    mustBeRefused(`refund with items = ${show(items)}`, { items })
  }
  mustBeRefused('refund with an empty items list', { items: [] })
  for (const entry of [...NOT_OBJECTS, Object.create(null)]) {
    for (const position of [0, 1, 2]) {
      const items = [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 1 }]
      items.splice(position, 0, entry)
      mustBeRefused(`refund with items entry ${show(entry)} at position ${position}`, { items })
    }
  }
  for (const sku of NOT_STRINGS) {
    mustBeRefused(`refund with an item sku = ${show(sku)}`, { items: [{ sku, qty: 1 }] }, ['BAD_SKU', 'UNKNOWN_SKU', 'BAD_ITEMS'])
  }
  for (const sku of ['', 'Z', 'a', ...BUILTIN_NAMES]) {
    mustBeRefused(`refund with an item sku that is not in the order = ${show(sku)}`, { items: [{ sku, qty: 1 }] }, ['BAD_SKU', 'UNKNOWN_SKU'])
  }
  for (const qty of [...NOT_COUNTS, 0, 3, 2 ** 40, Number.MAX_SAFE_INTEGER]) {
    mustBeRefused(`refund with an item qty = ${show(qty)}`, { items: [{ sku: 'A', qty }] })
  }
  mustBeRefused('refund of more units than were bought, split over two entries', { items: [{ sku: 'A', qty: 2 }, { sku: 'A', qty: 1 }] }, ['BAD_QTY'])
  mustBeRefused('refund of a unit already refunded earlier', {
    order: { ...baseOrder(), refunds: [{ amount: 51, items: [{ sku: 'B', qty: 1 }], shipping: false }] },
    items: [{ sku: 'B', qty: 1 }]
  }, ['BAD_QTY'])
})

test('refund refuses a missing, null, text, NaN, infinite or negative time and never stores it', () => {
  for (const now of NOT_TIMES) {
    mustBeRefused(`refund with now = ${show(now)}`, { now })
  }
  for (const now of [0, 1, 1700000000000]) {
    const result = refund(baseOrder(), baseItems(), now)
    assert.equal(result.order.refunds[0].at, now, `a good time ${now} must be stored as it is in the refund record`)
  }
})

test('whatever a refund is handed, it either refuses with a coded ShopError or returns a sane refund', () => {
  const orders = [baseOrder(), { ...baseOrder(), refunds: [{ amount: 51, items: [{ sku: 'A', qty: 1 }], shipping: false }] }]
  const itemLists = [baseItems(), [{ sku: 'A', qty: 2 }, { sku: 'B', qty: 1 }], [{ sku: 'B', qty: 1 }, { sku: 'B', qty: 1 }], [{ sku: 'A', qty: 1 }, null]]
  const times = [0, 1, 5, NaN, undefined, 'x']
  for (const order of orders) {
    for (const items of itemLists) {
      for (const now of times) {
        const before = deepCopy(order)
        let result
        const kind = outcome(() => {
          result = refund(order, items, now)
        })
        const label = `refund(order with ${order.refunds.length} earlier refunds, items ${show(items)}, now ${show(now)})`
        assert.ok(kind === 'returned' || kind.startsWith('shop-error:'), `RULE BROKEN (no raw error may escape a refund): ${label} ended as ${kind}`)
        assert.deepEqual(order, before, `RULE BROKEN (a refund must never change the order it was given): ${label} changed it`)
        if (kind !== 'returned') continue
        const { amount } = result
        assert.ok(Number.isSafeInteger(amount) && amount >= 0, `${label} returned an amount that is not whole cents: ${show(amount)}`)
        const paidBefore = order.refunds.reduce((sum, record) => sum + record.amount, 0)
        assert.ok(paidBefore + amount <= order.total, `${label} refunded more than the order total in all`)
        const record = result.order.refunds.at(-1)
        assert.equal(record.at, now, `${label} must store the time it was given`)
        assert.equal(record.amount, amount, `${label} must store the same amount it returns`)
        assert.ok(Number.isFinite(record.at), `${label} stored a time that is not a number`)
      }
    }
  }
})
