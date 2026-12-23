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
