import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCatalog } from '../shop/catalog.mjs'

const products = [
  { sku: 'B', name: 'Blue Mug', price: 500, category: 'kitchen', taxable: true },
  { sku: 'A', name: 'Apple', price: 500, category: 'food', taxable: false },
  { sku: 'C', name: 'Candle', price: 900, category: 'home', taxable: true }
]

test('catalog get and search', () => {
  const catalog = createCatalog(products)
  assert.equal(catalog.get('A').name, 'Apple')
  assert.throws(() => catalog.get('Z'), { code: 'UNKNOWN_SKU' })
  assert.deepEqual(catalog.search({ maxPrice: 500 }).map((p) => p.sku), ['A', 'B'])
  assert.deepEqual(catalog.search({ text: 'MUG' }).map((p) => p.sku), ['B'])
  assert.deepEqual(catalog.search({ category: 'home' }).map((p) => p.sku), ['C'])
})

test('catalog rejects bad products', () => {
  assert.throws(() => createCatalog([products[0], products[0]]), { code: 'DUPLICATE_SKU' })
  assert.throws(() => createCatalog([{ ...products[0], price: -1 }]), { code: 'BAD_PRICE' })
  assert.throws(() => createCatalog([{ ...products[0], price: 1.5 }]), { code: 'BAD_PRICE' })
})
