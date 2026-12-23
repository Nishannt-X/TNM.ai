import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCatalog } from '../shop/catalog.mjs'
import { ShopError } from '../shop/errors.mjs'
import { applyCoupons } from '../shop/coupons.mjs'

const cat = createCatalog([{ sku: 'A', name: 'Apple', price: 1000, category: 'food', taxable: false }])
const cart = { lines: [{ sku: 'A', qty: 2 }] }

const isShopError = (error) => error instanceof ShopError && typeof error.code === 'string' && error.code.length > 0

test('applyCoupons rejects null or missing arguments with a ShopError', () => {
  const calls = {
    'null cart': () => applyCoupons(null, cat, []),
    'undefined cart': () => applyCoupons(undefined, cat, []),
    'cart without lines': () => applyCoupons({}, cat, []),
    'cart with null lines': () => applyCoupons({ lines: null }, cat, []),
    'cart with a null line': () => applyCoupons({ lines: [null] }, cat, []),
    'null catalog': () => applyCoupons(cart, null, []),
    'undefined catalog': () => applyCoupons(cart, undefined, []),
    'null coupons': () => applyCoupons(cart, cat, null),
    'undefined coupons': () => applyCoupons(cart, cat, undefined),
    'null options': () => applyCoupons(cart, cat, [], null),
    'null uses': () => applyCoupons(cart, cat, [], { now: 1, uses: null }),
    'null coupon entry': () => applyCoupons(cart, cat, [null]),
    'undefined coupon entry': () => applyCoupons(cart, cat, [undefined])
  }
  for (const [name, call] of Object.entries(calls)) {
    assert.throws(call, isShopError, name)
  }
})

test('applyCoupons still accepts omitted options and omitted uses', () => {
  const coupon = { code: 'p', type: 'percent', value: 10 }
  assert.equal(applyCoupons(cart, cat, [coupon], { now: 1 }).discount, 200)
  assert.equal(applyCoupons(cart, cat, [], undefined).discount, 0)
})
