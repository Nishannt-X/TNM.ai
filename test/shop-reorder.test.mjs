import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reorderPlan } from '../shop/reorder.mjs'

// 14 sold in 7 days: rate 2 per day. With leadDays 3 the trigger is 9 and the target is 18.
const opts = { days: 7, leadDays: 3 }
const row = (available, extra = {}) => ({ sku: 'A', available, soldLastDays: 14, packSize: 1, ...extra })

test('input rows: empty input gives an empty plan', () => {
  assert.deepEqual(reorderPlan([], opts), [])
})

test('daily rate is soldLastDays / days: a different days value changes the trigger', () => {
  // 14 sold in 14 days: rate 1, trigger 4.5
  assert.equal(reorderPlan([row(4)], { days: 14, leadDays: 3 }).length, 1)
  assert.equal(reorderPlan([row(5)], { days: 14, leadDays: 3 }).length, 0)
  // 14 sold in 7 days: rate 2, trigger 9
  assert.equal(reorderPlan([row(8)], opts).length, 1)
  assert.equal(reorderPlan([row(9)], opts).length, 0)
})

test('reorder trigger: below rate * leadDays * 1.5 reorders, equal and above do not', () => {
  assert.equal(reorderPlan([row(8)], opts).length, 1)
  assert.equal(reorderPlan([row(9)], opts).length, 0)
  assert.equal(reorderPlan([row(10)], opts).length, 0)
  assert.equal(reorderPlan([row(0)], opts).length, 1)
})

test('reorder trigger: lead time scales the trigger', () => {
  // leadDays 2: trigger 6
  assert.equal(reorderPlan([row(5)], { days: 7, leadDays: 2 }).length, 1)
  assert.equal(reorderPlan([row(6)], { days: 7, leadDays: 2 }).length, 0)
  // leadDays 4: trigger 12
  assert.equal(reorderPlan([row(11)], { days: 7, leadDays: 4 }).length, 1)
  assert.equal(reorderPlan([row(12)], { days: 7, leadDays: 4 }).length, 0)
})

test('order quantity tops up to rate * leadDays * 3 (pack size 1)', () => {
  assert.equal(reorderPlan([row(8)], opts)[0].quantity, 10)
  assert.equal(reorderPlan([row(0)], opts)[0].quantity, 18)
  assert.equal(reorderPlan([row(8)], { days: 7, leadDays: 4 })[0].quantity, 16)
})

test('order quantity rounds up to whole packs', () => {
  // need 10 units
  assert.equal(reorderPlan([row(8, { packSize: 3 })], opts)[0].quantity, 12)
  assert.equal(reorderPlan([row(8, { packSize: 4 })], opts)[0].quantity, 12)
  assert.equal(reorderPlan([row(8, { packSize: 10 })], opts)[0].quantity, 10)
  assert.equal(reorderPlan([row(8, { packSize: 11 })], opts)[0].quantity, 11)
  assert.equal(reorderPlan([row(8, { packSize: 5 })], opts)[0].quantity, 10)
  assert.equal(reorderPlan([row(8, { packSize: 6 })], opts)[0].quantity, 12)
})

test('order quantity: fractional rate is not rounded before the top-up', () => {
  // 10 sold in 3 days, lead 3: trigger 15, target 30
  const r = { sku: 'F', available: 14, soldLastDays: 10, packSize: 4 }
  assert.deepEqual(reorderPlan([r], { days: 3, leadDays: 3 }), [{ sku: 'F', daysLeft: 4.2, quantity: 16 }])
  assert.equal(reorderPlan([{ ...r, available: 15 }], { days: 3, leadDays: 3 }).length, 0)
})

test('plan rows carry sku, days of stock left and quantity', () => {
  assert.deepEqual(reorderPlan([row(8)], opts), [{ sku: 'A', daysLeft: 4, quantity: 10 }])
})

test('sorting: rows are sorted by days of stock left, lowest first', () => {
  const plan = reorderPlan(
    [
      { sku: 'A', available: 8, soldLastDays: 14, packSize: 1 }, // 4 days
      { sku: 'B', available: 2, soldLastDays: 14, packSize: 1 }, // 1 day
      { sku: 'C', available: 5, soldLastDays: 14, packSize: 1 }, // 2.5 days
      { sku: 'D', available: 4, soldLastDays: 70, packSize: 1 } // 0.4 days
    ],
    opts
  )
  assert.deepEqual(plan.map((p) => p.sku), ['D', 'B', 'C', 'A'])
  assert.deepEqual(plan.map((p) => p.daysLeft), [0.4, 1, 2.5, 4])
})

test('sorting: equal days left are ordered by sku', () => {
  const plan = reorderPlan(
    [
      { sku: 'c', available: 4, soldLastDays: 14, packSize: 1 },
      { sku: 'a', available: 4, soldLastDays: 14, packSize: 1 },
      { sku: 'b', available: 4, soldLastDays: 14, packSize: 1 },
      { sku: 'z', available: 1, soldLastDays: 14, packSize: 1 }
    ],
    opts
  )
  assert.deepEqual(plan.map((p) => p.sku), ['z', 'a', 'b', 'c'])
})

test('sorting: repeated skus are all kept', () => {
  const plan = reorderPlan([row(6), row(6), row(2)], opts)
  assert.deepEqual(plan.map((p) => p.daysLeft), [1, 3, 3])
  assert.equal(plan.length, 3)
})

test('no sales: skus with no sales are never reordered', () => {
  const rows = [
    { sku: 'N', available: 0, soldLastDays: 0, packSize: 5 },
    { sku: 'S', available: 0, soldLastDays: 1, packSize: 5 }
  ]
  assert.deepEqual(reorderPlan(rows, opts), [{ sku: 'S', daysLeft: 0, quantity: 5 }])
  assert.deepEqual(reorderPlan([rows[0]], opts), [])
})

test('no sales: zero lead time still never reorders a sku without sales', () => {
  assert.deepEqual(reorderPlan([{ sku: 'N', available: -1, soldLastDays: 0, packSize: 1 }], { days: 7, leadDays: 0 }), [])
})

test('input rows are not mutated and the plan is a new array', () => {
  const rows = [row(8, { sku: 'B' }), row(2)]
  const copy = structuredClone(rows)
  const plan = reorderPlan(rows, opts)
  assert.deepEqual(rows, copy)
  assert.notEqual(plan, rows)
  assert.deepEqual(plan.map((p) => p.sku), ['A', 'B'])
})

test('bad input: days must be above zero, packSize a positive integer', () => {
  assert.throws(() => reorderPlan([row(1)], { days: 0, leadDays: 3 }), { code: 'BAD_DAYS' })
  assert.throws(() => reorderPlan([row(1)], { days: -7, leadDays: 3 }), { code: 'BAD_DAYS' })
  assert.throws(() => reorderPlan([row(1)], { days: Number.NaN, leadDays: 3 }), { code: 'BAD_DAYS' })
  assert.throws(() => reorderPlan([row(1, { packSize: 0 })], opts), { code: 'BAD_QTY' })
  assert.throws(() => reorderPlan([row(1, { packSize: 1.5 })], opts), { code: 'BAD_QTY' })
  assert.equal(reorderPlan([row(1, { packSize: 1 })], opts).length, 1)
})
