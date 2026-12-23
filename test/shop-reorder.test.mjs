import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reorderPlan } from '../shop/reorder.mjs'
import { ShopError } from '../shop/errors.mjs'

// days 10, leadDays 5, 20 sold: rate 2 a day, reorder below 15, top up to 30.
const options = { days: 10, leadDays: 5 }
const row = (over) => ({ sku: 'A', available: 0, soldLastDays: 20, packSize: 1, ...over })
const plan = (over, opts = options) => reorderPlan([row(over)], opts)

function refused(call, code) {
  assert.throws(call, (error) => error instanceof ShopError && error.code === code)
}

test('criterion 1: takes rows and options and returns sku and quantity per reorder', () => {
  assert.deepEqual(reorderPlan([row({ sku: 'X', available: 10, packSize: 4 })], options), [{ sku: 'X', quantity: 20 }])
  assert.deepEqual(reorderPlan([], options), [])
})

test('criterion 2: reorder only when available is below rate * leadDays * 1.5', () => {
  assert.deepEqual(plan({ available: 14 }), [{ sku: 'A', quantity: 16 }])
  assert.deepEqual(plan({ available: 15 }), [])
  assert.deepEqual(plan({ available: 16 }), [])
  assert.deepEqual(plan({ available: 0 }), [{ sku: 'A', quantity: 30 }])
})

test('criterion 2: the daily rate is soldLastDays / days', () => {
  // 40 sold in 20 days is the same rate as 20 in 10.
  assert.deepEqual(plan({ available: 14, soldLastDays: 40 }, { days: 20, leadDays: 5 }), [{ sku: 'A', quantity: 16 }])
  // 20 sold in 5 days is rate 4: threshold 30, target 60.
  assert.deepEqual(plan({ available: 29 }, { days: 5, leadDays: 5 }), [{ sku: 'A', quantity: 31 }])
  assert.deepEqual(plan({ available: 30 }, { days: 5, leadDays: 5 }), [])
  // leadDays scales the threshold: rate 2, lead 2 gives threshold 6, target 12.
  assert.deepEqual(plan({ available: 5 }, { days: 10, leadDays: 2 }), [{ sku: 'A', quantity: 7 }])
  assert.deepEqual(plan({ available: 6 }, { days: 10, leadDays: 2 }), [])
})

test('criterion 2: fractional stock decides the threshold exactly', () => {
  assert.deepEqual(plan({ available: 14.5 }), [{ sku: 'A', quantity: 16 }])
  assert.deepEqual(plan({ available: 14.9 }), [{ sku: 'A', quantity: 16 }])
  assert.deepEqual(plan({ available: 15.1 }), [])
})

test('criterion 2: float noise never tips the reorder test', () => {
  // days 3, lead 7, 14 sold: the threshold is exactly 49 (floats give 49.00000000000001).
  const noisy = { days: 3, leadDays: 7 }
  assert.deepEqual(plan({ available: 49, soldLastDays: 14 }, noisy), [])
  assert.deepEqual(plan({ available: 48.9, soldLastDays: 14 }, noisy).length, 1)
  // days 3, lead 7, 4 sold: the threshold is exactly 14 (floats give 13.999999999999998).
  assert.deepEqual(plan({ available: 14, soldLastDays: 4 }, noisy), [])
  assert.equal(plan({ available: 13.9, soldLastDays: 4 }, noisy).length, 1)
})

test('criterion 3: order quantity tops stock up to rate * leadDays * 3', () => {
  assert.deepEqual(plan({ available: 0 }), [{ sku: 'A', quantity: 30 }])
  assert.deepEqual(plan({ available: 1 }), [{ sku: 'A', quantity: 29 }])
  assert.deepEqual(plan({ available: 14 }), [{ sku: 'A', quantity: 16 }])
  assert.deepEqual(plan({ available: 0 }, { days: 10, leadDays: 2 }), [{ sku: 'A', quantity: 12 }])
})

test('criterion 3: the quantity is rounded up to whole packs', () => {
  // Needed 30: exactly 3 packs of 10, one more than 3 packs of 11 would be.
  assert.deepEqual(plan({ available: 0, packSize: 10 }), [{ sku: 'A', quantity: 30 }])
  assert.deepEqual(plan({ available: 0, packSize: 11 }), [{ sku: 'A', quantity: 33 }])
  assert.deepEqual(plan({ available: 0, packSize: 29 }), [{ sku: 'A', quantity: 58 }])
  assert.deepEqual(plan({ available: 0, packSize: 30 }), [{ sku: 'A', quantity: 30 }])
  assert.deepEqual(plan({ available: 0, packSize: 31 }), [{ sku: 'A', quantity: 31 }])
  // Needed 16: one unit over a whole pack takes another pack.
  assert.deepEqual(plan({ available: 14, packSize: 8 }), [{ sku: 'A', quantity: 16 }])
  assert.deepEqual(plan({ available: 14, packSize: 15 }), [{ sku: 'A', quantity: 30 }])
  assert.deepEqual(plan({ available: 14, packSize: 16 }), [{ sku: 'A', quantity: 16 }])
  assert.deepEqual(plan({ available: 14, packSize: 17 }), [{ sku: 'A', quantity: 17 }])
  assert.deepEqual(plan({ available: 14, packSize: 5 }), [{ sku: 'A', quantity: 20 }])
})

test('criterion 3: a fractional need still rounds up to a whole pack', () => {
  // Needed 15.5 with pack 5 is 4 packs; needed 15.5 with pack 31 is 1 pack.
  assert.deepEqual(plan({ available: 14.5, packSize: 5 }), [{ sku: 'A', quantity: 20 }])
  assert.deepEqual(plan({ available: 14.5, packSize: 31 }), [{ sku: 'A', quantity: 31 }])
})

test('criterion 3: float noise never adds a pack', () => {
  // days 3, lead 7, 7 sold: target is exactly 49 (floats give 49.00000000000001), 7 packs of 7.
  assert.deepEqual(plan({ available: 0, soldLastDays: 7, packSize: 7 }, { days: 3, leadDays: 7 }), [
    { sku: 'A', quantity: 49 }
  ])
  // days 3, lead 7, 16 sold: target is exactly 112 (floats give 111.99999999999999).
  assert.deepEqual(plan({ available: 0, soldLastDays: 16, packSize: 8 }, { days: 3, leadDays: 7 }), [
    { sku: 'A', quantity: 112 }
  ])
  assert.deepEqual(plan({ available: 0, soldLastDays: 16, packSize: 113 }, { days: 3, leadDays: 7 }), [
    { sku: 'A', quantity: 113 }
  ])
})

test('criterion 3: huge quantities stay exact, and unsafe ones are refused', () => {
  const big = 2 ** 40
  assert.deepEqual(plan({ available: 0, soldLastDays: big, packSize: 3 }, { days: 1, leadDays: 1 }), [
    { sku: 'A', quantity: Math.ceil((big * 3) / 3) * 3 }
  ])
  refused(() => plan({ available: 0, soldLastDays: 2 ** 52 }, { days: 1, leadDays: 10 }), 'BAD_QUANTITY')
})

test('criterion 4: skus with no sales are never reordered', () => {
  assert.deepEqual(plan({ available: 0, soldLastDays: 0 }), [])
  assert.deepEqual(plan({ sku: 'N', available: 0, soldLastDays: 0 }, { days: 1, leadDays: 1 }), [])
  const rows = [row({ sku: 'N', available: 0, soldLastDays: 0 }), row({ sku: 'S', available: 0, soldLastDays: 1 })]
  assert.deepEqual(reorderPlan(rows, options), [{ sku: 'S', quantity: 2 }])
})

test('criterion 4: rows are sorted by days of stock left', () => {
  const rows = [
    row({ sku: 'A', available: 4, soldLastDays: 20 }), // 2 days
    row({ sku: 'B', available: 1, soldLastDays: 40 }), // 0.25 days
    row({ sku: 'C', available: 6, soldLastDays: 20 }), // 3 days
    row({ sku: 'D', available: 0, soldLastDays: 10 }) // 0 days
  ]
  assert.deepEqual(reorderPlan(rows, options), [
    { sku: 'D', quantity: 15 },
    { sku: 'B', quantity: 59 },
    { sku: 'A', quantity: 26 },
    { sku: 'C', quantity: 24 }
  ])
  assert.deepEqual(reorderPlan([...rows].reverse(), options).map((r) => r.sku), ['D', 'B', 'A', 'C'])
})

test('criterion 4: equal days of stock left sort by sku', () => {
  const rows = [
    row({ sku: 'B', available: 2, soldLastDays: 10 }), // 2 days
    row({ sku: 'A', available: 4, soldLastDays: 20 }), // 2 days
    row({ sku: 'a', available: 4, soldLastDays: 20 }), // 2 days
    row({ sku: 'Z', available: 1, soldLastDays: 20 }) // 0.5 days
  ]
  assert.deepEqual(reorderPlan(rows, options).map((r) => r.sku), ['Z', 'A', 'B', 'a'])
})

test('criterion 4: days of stock left is compared exactly, not as rounded floats', () => {
  // 1/3 day versus 0.3333333333333333 day: the first one is longer, so it sorts later.
  const rows = [
    row({ sku: 'A', available: 1, soldLastDays: 30 }), // 1 / 3 days
    row({ sku: 'B', available: 0.3333333333333333, soldLastDays: 10 }) // 0.3333333333333333 days
  ]
  assert.deepEqual(reorderPlan(rows, options).map((r) => r.sku), ['B', 'A'])
  assert.deepEqual(reorderPlan([...rows].reverse(), options).map((r) => r.sku), ['B', 'A'])
})

test('criterion 4: rows are not changed and nothing is shared between calls', () => {
  const rows = [row({ sku: 'B', available: 1 }), row({ sku: 'A', available: 0 })]
  const copy = JSON.parse(JSON.stringify(rows))
  reorderPlan(rows, options)
  assert.deepEqual(rows, copy)
})

test('criterion 1: skus named like built-in objects are plain skus', () => {
  const rows = [row({ sku: '__proto__' }), row({ sku: 'constructor' }), row({ sku: 'toString' })]
  assert.deepEqual(reorderPlan(rows, options).map((r) => r.sku), ['__proto__', 'constructor', 'toString'])
})

test('criterion 1: bad arguments are refused with a coded ShopError', () => {
  for (const bad of [undefined, null, 'rows', 5, {}]) refused(() => reorderPlan(bad, options), 'BAD_ARGUMENTS')
  for (const bad of [undefined, null, 'opts', 5]) refused(() => reorderPlan([], bad), 'BAD_ARGUMENTS')
  for (const bad of [undefined, null, '10', 0, -1, NaN, Infinity]) {
    refused(() => reorderPlan([], { days: bad, leadDays: 5 }), 'BAD_DAYS')
    refused(() => reorderPlan([], { days: 10, leadDays: bad }), 'BAD_LEAD_DAYS')
  }
})

test('criterion 1: bad rows are refused with a coded ShopError', () => {
  for (const bad of [undefined, null, 'row', 5]) refused(() => reorderPlan([bad], options), 'BAD_ROW')
  for (const bad of [undefined, null, '', 5, {}]) refused(() => plan({ sku: bad }), 'BAD_SKU')
  for (const bad of [undefined, null, '5', -1, NaN, Infinity]) {
    refused(() => plan({ available: bad }), 'BAD_STOCK')
    refused(() => plan({ soldLastDays: bad }), 'BAD_SALES')
  }
  for (const bad of [undefined, null, '5', 0, -1, 1.5, NaN, Infinity, 2 ** 53]) {
    refused(() => plan({ packSize: bad }), 'BAD_PACK_SIZE')
  }
})

test('criterion 4: a bad row is refused even when it has no sales or comes later', () => {
  refused(() => reorderPlan([row({ soldLastDays: 0, packSize: 0 })], options), 'BAD_PACK_SIZE')
  refused(() => reorderPlan([row({}), null], options), 'BAD_ROW')
})
