import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCatalog } from '../shop/catalog.mjs'
import { applyCoupons } from '../shop/coupons.mjs'

const catalog = createCatalog([{ sku: 'A', name: 'Apple', price: 100, category: 'food', taxable: false }])
const coupons = [{ code: 'f', type: 'fixed', value: 5 }]

test('a cart line whose sku is not a known string is refused with UNKNOWN_SKU', () => {
  const skus = [
    Symbol('s'),
    Object.create(null),
    {
      toString() {
        throw new Error('boom')
      }
    },
    5,
    null,
    undefined,
    '',
    'a',
    ['A']
  ]
  for (const sku of skus) {
    assert.throws(
      () => applyCoupons({ lines: [{ sku, qty: 1 }] }, catalog, coupons, { now: 100 }),
      (error) => error.name === 'ShopError' && error.code === 'UNKNOWN_SKU'
    )
  }
})

test('a refused unknown sku discounts nothing and a known sku still works beside it', () => {
  const ok = applyCoupons({ lines: [{ sku: 'A', qty: 2 }] }, catalog, coupons, { now: 100 })
  assert.equal(ok.discount, 5)
  assert.deepEqual(ok.applied, ['f'])
  assert.throws(
    () =>
      applyCoupons(
        {
          lines: [
            { sku: 'A', qty: 1 },
            { sku: Symbol('x'), qty: 1 }
          ]
        },
        catalog,
        coupons,
        { now: 100 }
      ),
    { name: 'ShopError', code: 'UNKNOWN_SKU' }
  )
})
