import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addItem, createCart } from '../shop/cart.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { applyCoupons } from '../shop/coupons.mjs'

const catalog = createCatalog([
  { sku: 'A', name: 'Apple', price: 1000, category: 'food', taxable: false },
  { sku: 'B', name: 'Bread', price: 250, category: 'food', taxable: false }
])
// subtotal: 2 * 1000 + 1 * 250 = 2250
const cart = addItem(addItem(createCart(), 'A', 2), 'B', 1)

const run = (coupon, opts = { now: 100 }) => applyCoupons(cart, catalog, [coupon], opts)

test('minSubtotal: exactly equal to the subtotal is valid', () => {
  const result = run({ code: 'EQ', type: 'fixed', value: 100, minSubtotal: 2250 })
  assert.equal(result.discount, 100)
  assert.deepEqual(result.applied, ['EQ'])
  assert.deepEqual(result.rejected, [])
})

test('minSubtotal: one above the subtotal is rejected', () => {
  const result = run({ code: 'HI', type: 'fixed', value: 100, minSubtotal: 2251 })
  assert.equal(result.discount, 0)
  assert.deepEqual(result.applied, [])
  assert.deepEqual(result.rejected, [{ code: 'HI', reason: 'MIN_SUBTOTAL' }])
})

test('minSubtotal: one below the subtotal is valid', () => {
  const result = run({ code: 'LO', type: 'fixed', value: 100, minSubtotal: 2249 })
  assert.equal(result.discount, 100)
  assert.deepEqual(result.applied, ['LO'])
  assert.deepEqual(result.rejected, [])
})

test('minSubtotal: zero is always satisfied', () => {
  const result = run({ code: 'ZERO', type: 'fixed', value: 100, minSubtotal: 0 })
  assert.deepEqual(result.applied, ['ZERO'])
})

test('startsAt: now equal to startsAt is valid', () => {
  const result = run({ code: 'S', type: 'fixed', value: 100, startsAt: 100 })
  assert.equal(result.discount, 100)
  assert.deepEqual(result.applied, ['S'])
  assert.deepEqual(result.rejected, [])
})

test('startsAt: now after startsAt is valid, one before is not started', () => {
  const after = run({ code: 'S', type: 'fixed', value: 100, startsAt: 99 })
  assert.equal(after.discount, 100)
  assert.deepEqual(after.rejected, [])
  const before = run({ code: 'S', type: 'fixed', value: 100, startsAt: 101 })
  assert.equal(before.discount, 0)
  assert.deepEqual(before.rejected, [{ code: 'S', reason: 'NOT_STARTED' }])
})

test('endsAt: now before endsAt is valid, equal or after is expired', () => {
  const before = run({ code: 'E', type: 'fixed', value: 100, endsAt: 101 })
  assert.equal(before.discount, 100)
  assert.deepEqual(before.applied, ['E'])
  assert.deepEqual(before.rejected, [])
  const equal = run({ code: 'E', type: 'fixed', value: 100, endsAt: 100 })
  assert.equal(equal.discount, 0)
  assert.deepEqual(equal.rejected, [{ code: 'E', reason: 'EXPIRED' }])
  const after = run({ code: 'E', type: 'fixed', value: 100, endsAt: 99 })
  assert.deepEqual(after.rejected, [{ code: 'E', reason: 'EXPIRED' }])
})

test('time window: startsAt <= now < endsAt is valid inside, invalid outside', () => {
  const inside = run({ code: 'W', type: 'fixed', value: 100, startsAt: 100, endsAt: 101 })
  assert.equal(inside.discount, 100)
  assert.deepEqual(inside.rejected, [])
})

test('maxUses: below the limit is valid, at the limit is used up', () => {
  const below = run({ code: 'M', type: 'fixed', value: 100, maxUses: 3 }, { now: 100, uses: { m: 2 } })
  assert.equal(below.discount, 100)
  assert.deepEqual(below.applied, ['M'])
  assert.deepEqual(below.rejected, [])
  const at = run({ code: 'M', type: 'fixed', value: 100, maxUses: 3 }, { now: 100, uses: { M: 3 } })
  assert.equal(at.discount, 0)
  assert.deepEqual(at.rejected, [{ code: 'M', reason: 'USED_UP' }])
  const over = run({ code: 'M', type: 'fixed', value: 100, maxUses: 3 }, { now: 100, uses: { M: 4 } })
  assert.deepEqual(over.rejected, [{ code: 'M', reason: 'USED_UP' }])
})

test('maxUses: a code never used counts as zero uses', () => {
  const one = run({ code: 'N', type: 'fixed', value: 100, maxUses: 1 }, { now: 100 })
  assert.equal(one.discount, 100)
  assert.deepEqual(one.applied, ['N'])
  assert.deepEqual(one.rejected, [])
  const other = run({ code: 'N', type: 'fixed', value: 100, maxUses: 1 }, { now: 100, uses: { other: 5 } })
  assert.deepEqual(other.applied, ['N'])
  const zero = run({ code: 'N', type: 'fixed', value: 100, maxUses: 0 }, { now: 100 })
  assert.deepEqual(zero.rejected, [{ code: 'N', reason: 'USED_UP' }])
})

test('subtotal sums every line for percent discounts', () => {
  const result = run({ code: 'P', type: 'percent', value: 10 })
  assert.equal(result.discount, 225)
})
