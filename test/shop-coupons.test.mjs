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

const applyOne = (coupon, options = { now: 100 }) => applyCoupons(cart, catalog, [coupon], options)
const fixed = (extra) => ({ code: 'X', type: 'fixed', value: 50, ...extra })

test('startsAt is inclusive and a started coupon is valid', () => {
  assert.deepEqual(applyOne(fixed({ startsAt: 100 })), { discount: 50, applied: ['X'], rejected: [] })
  assert.deepEqual(applyOne(fixed({ startsAt: 50 })), { discount: 50, applied: ['X'], rejected: [] })
  assert.deepEqual(applyOne(fixed({ startsAt: 101 })).rejected, [{ code: 'X', reason: 'NOT_STARTED' }])
  assert.equal(applyOne(fixed({ startsAt: 101 })).discount, 0)
})

test('endsAt is exclusive and an unexpired coupon is valid', () => {
  assert.deepEqual(applyOne(fixed({ endsAt: 101 })), { discount: 50, applied: ['X'], rejected: [] })
  assert.deepEqual(applyOne(fixed({ endsAt: 500 })), { discount: 50, applied: ['X'], rejected: [] })
  assert.deepEqual(applyOne(fixed({ endsAt: 100 })).rejected, [{ code: 'X', reason: 'EXPIRED' }])
  assert.deepEqual(applyOne(fixed({ endsAt: 99 })).rejected, [{ code: 'X', reason: 'EXPIRED' }])
})

test('minSubtotal is checked against the exact cart subtotal', () => {
  assert.deepEqual(applyOne(fixed({ minSubtotal: 2000 })), { discount: 50, applied: ['X'], rejected: [] })
  assert.deepEqual(applyOne(fixed({ minSubtotal: 1999 })), { discount: 50, applied: ['X'], rejected: [] })
  assert.deepEqual(applyOne(fixed({ minSubtotal: 1 })), { discount: 50, applied: ['X'], rejected: [] })
  assert.deepEqual(applyOne(fixed({ minSubtotal: 2001 })).rejected, [{ code: 'X', reason: 'MIN_SUBTOTAL' }])
})

test('maxUses allows fewer uses than the limit and rejects at the limit', () => {
  const ok = { discount: 50, applied: ['X'], rejected: [] }
  assert.deepEqual(applyOne(fixed({ maxUses: 1 })), ok)
  assert.deepEqual(applyOne(fixed({ maxUses: 2 }), { now: 100, uses: { x: 1 } }), ok)
  assert.deepEqual(applyOne(fixed({ maxUses: 2 }), { now: 100, uses: { OTHER: 5 } }), ok)
  assert.deepEqual(applyOne(fixed({ maxUses: 2 }), { now: 100, uses: { x: 2 } }).rejected, [
    { code: 'X', reason: 'USED_UP' }
  ])
  assert.deepEqual(applyOne(fixed({ maxUses: 2 }), { now: 100, uses: { x: 3 } }).rejected, [
    { code: 'X', reason: 'USED_UP' }
  ])
})
