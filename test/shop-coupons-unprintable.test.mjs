import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCatalog } from '../shop/catalog.mjs'
import { applyCoupons } from '../shop/coupons.mjs'
import { ShopError } from '../shop/errors.mjs'

const unprintable = () => [
  Symbol('s'),
  Object.create(null),
  {
    toString() {
      throw new Error('boom')
    }
  }
]

const refusedWith = (code) => (error) => error instanceof ShopError && error.code === code

test('an unprintable sku the catalog does not know is UNKNOWN_SKU', () => {
  for (const sku of unprintable()) {
    assert.throws(
      () => applyCoupons({ lines: [{ sku, qty: 1 }] }, { get: () => undefined }, [], { now: 1 }),
      refusedWith('UNKNOWN_SKU')
    )
  }
})

test('an unprintable coupon type is BAD_COUPON', () => {
  const catalog = createCatalog([{ sku: 'A', name: 'Apple', price: 100, category: 'food' }])
  for (const type of unprintable()) {
    assert.throws(
      () => applyCoupons({ lines: [{ sku: 'A', qty: 1 }] }, catalog, [{ code: 'x', type, value: 1 }], { now: 1 }),
      refusedWith('BAD_COUPON')
    )
  }
})
