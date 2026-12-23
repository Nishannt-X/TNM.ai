import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addItem, createCart } from '../shop/cart.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { applyCoupons } from '../shop/coupons.mjs'

const catalog = createCatalog([{ sku: 'A', name: 'Apple', price: 1000, category: 'food', taxable: false }])
const cart = addItem(createCart(), 'A', 2)

test('bogo, percent and fixed stack in order', () => {
  const coupons = [
    { code: 'five', type: 'fixed', value: 300 },
    { code: 'TEN', type: 'percent', value: 10 },
    { code: 'two', type: 'bogo', sku: 'A' }
  ]
  const result = applyCoupons(cart, catalog, coupons, { now: 100 })
  assert.equal(result.discount, 1400)
  assert.deepEqual(result.applied, ['two', 'TEN', 'five'])
  assert.deepEqual(result.rejected, [])
})

test('invalid coupons are rejected with a reason', () => {
  const coupons = [
    { code: 'OLD', type: 'percent', value: 10, endsAt: 100 },
    { code: 'SOON', type: 'percent', value: 10, startsAt: 101 },
    { code: 'BIG', type: 'percent', value: 10, minSubtotal: 5000 },
    { code: 'USED', type: 'percent', value: 10, maxUses: 1 },
    { code: 'ELSE', type: 'percent', value: 10, category: 'toys' },
    { code: 'ok', type: 'fixed', value: 50 },
    { code: 'OK', type: 'fixed', value: 50 }
  ]
  const result = applyCoupons(cart, catalog, coupons, { now: 100, uses: { used: 1 } })
  assert.deepEqual(result.rejected.map((r) => [r.code, r.reason]), [
    ['OLD', 'EXPIRED'],
    ['SOON', 'NOT_STARTED'],
    ['BIG', 'MIN_SUBTOTAL'],
    ['USED', 'USED_UP'],
    ['OK', 'DUPLICATE'],
    ['ELSE', 'NO_MATCH']
  ])
  assert.equal(result.discount, 50)
})

const reasonsFor = (coupon, options = { now: 100 }) => {
  const result = applyCoupons(cart, catalog, [{ code: 'C', type: 'fixed', value: 100, ...coupon }], options)
  return { applied: result.applied, rejected: result.rejected, discount: result.discount }
}

test('startsAt is inclusive and open when missing', () => {
  assert.deepEqual(reasonsFor({ startsAt: 100 }), { applied: ['C'], rejected: [], discount: 100 })
  assert.deepEqual(reasonsFor({ startsAt: 50 }), { applied: ['C'], rejected: [], discount: 100 })
  assert.deepEqual(reasonsFor({ startsAt: 101 }).rejected, [{ code: 'C', reason: 'NOT_STARTED' }])
  assert.deepEqual(reasonsFor({}), { applied: ['C'], rejected: [], discount: 100 })
})

test('endsAt is exclusive and open when missing', () => {
  assert.deepEqual(reasonsFor({ endsAt: 101 }), { applied: ['C'], rejected: [], discount: 100 })
  assert.deepEqual(reasonsFor({ endsAt: 500 }), { applied: ['C'], rejected: [], discount: 100 })
  assert.deepEqual(reasonsFor({ endsAt: 100 }).rejected, [{ code: 'C', reason: 'EXPIRED' }])
  assert.deepEqual(reasonsFor({ endsAt: 99 }).rejected, [{ code: 'C', reason: 'EXPIRED' }])
})

test('minSubtotal is compared with the exact cart subtotal (2000)', () => {
  assert.deepEqual(reasonsFor({ minSubtotal: 2000 }), { applied: ['C'], rejected: [], discount: 100 })
  assert.deepEqual(reasonsFor({ minSubtotal: 1999 }), { applied: ['C'], rejected: [], discount: 100 })
  assert.deepEqual(reasonsFor({ minSubtotal: 0 }), { applied: ['C'], rejected: [], discount: 100 })
  assert.deepEqual(reasonsFor({ minSubtotal: 2001 }).rejected, [{ code: 'C', reason: 'MIN_SUBTOTAL' }])
})

test('maxUses allows uses strictly below the limit', () => {
  assert.deepEqual(reasonsFor({ maxUses: 1 }), { applied: ['C'], rejected: [], discount: 100 })
  assert.deepEqual(reasonsFor({ maxUses: 1 }, { now: 100, uses: {} }).applied, ['C'])
  assert.deepEqual(reasonsFor({ maxUses: 3 }, { now: 100, uses: { c: 2 } }).applied, ['C'])
  assert.deepEqual(reasonsFor({ maxUses: 3 }, { now: 100, uses: { c: 3 } }).rejected, [
    { code: 'C', reason: 'USED_UP' }
  ])
  assert.deepEqual(reasonsFor({ maxUses: 3 }, { now: 100, uses: { c: 4 } }).rejected, [
    { code: 'C', reason: 'USED_UP' }
  ])
})
