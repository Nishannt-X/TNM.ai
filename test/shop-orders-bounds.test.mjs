import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addItem, createCart } from '../shop/cart.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { createInventory } from '../shop/inventory.mjs'
import { checkout } from '../shop/orders.mjs'

const catalog = createCatalog([
  { sku: 'A', name: 'Apple', price: 1000, category: 'food', taxable: true },
  { sku: 'B', name: 'Bread', price: 500, category: 'food', taxable: false },
  { sku: 'S', name: 'Small', price: 2, category: 'misc', taxable: true },
  { sku: 'F', name: 'Free taxable', price: 0, category: 'misc', taxable: true },
  { sku: 'G', name: 'Free plain', price: 0, category: 'misc', taxable: false }
])

function order(items, extra = {}) {
  const cart = items.reduce((acc, [sku, qty]) => addItem(acc, sku, qty), createCart())
  const inventory = createInventory({ A: 10, B: 10, S: 10, F: 10, G: 10 })
  return checkout({ id: 'o', cart, catalog, inventory, now: 0, shipping: { weightGrams: 1000 }, ...extra })
}

test('checkout without a taxRate charges no tax at all', () => {
  const result = order([['A', 2], ['B', 1]])
  assert.equal(result.tax, 0)
  assert.deepEqual(result.lines.map((line) => line.tax), [0, 0])
  assert.deepEqual(result.lines.map((line) => line.paid), [2000, 500])
  assert.equal(result.total, 2500 + 500)
})

test('checkout with a zero tax rate gives every line zero tax', () => {
  const result = order([['A', 1], ['B', 1]], { taxRate: 0 })
  assert.equal(result.tax, 0)
  assert.deepEqual(result.lines.map((line) => line.tax), [0, 0])
})

test('checkout without a discount gives every line zero discount', () => {
  const result = order([['A', 1], ['B', 1]])
  assert.equal(result.discount, 0)
  assert.deepEqual(result.lines.map((line) => line.discount), [0, 0])
  assert.deepEqual(result.lines.map((line) => line.paid), [1000, 500])
})

test('checkout of zero priced lines with no discount and no tax does not fail', () => {
  const result = order([['F', 1], ['G', 2]], { taxRate: 0.1 })
  assert.equal(result.subtotal, 0)
  assert.equal(result.discount, 0)
  assert.equal(result.tax, 0)
  assert.deepEqual(result.lines.map((line) => line.discount), [0, 0])
  assert.deepEqual(result.lines.map((line) => line.tax), [0, 0])
  assert.equal(result.total, 500)
})

test('checkout with only non-taxable lines has zero tax even at a high rate', () => {
  const result = order([['B', 2], ['G', 1]], { taxRate: 0.5 })
  assert.equal(result.tax, 0)
  assert.deepEqual(result.lines.map((line) => line.tax), [0, 0])
})

test('checkout spreads a one cent discount onto the largest line', () => {
  const result = order([['A', 1], ['B', 1]], {
    coupons: [{ code: 'ONE', type: 'fixed', value: 1 }]
  })
  assert.equal(result.discount, 1)
  assert.deepEqual(result.lines.map((line) => line.discount), [1, 0])
  assert.deepEqual(result.lines.map((line) => line.paid), [999, 500])
})

test('checkout spreads a one cent tax onto the taxable line', () => {
  const result = order([['A', 1], ['B', 1]], { taxRate: 0.001 })
  assert.equal(result.tax, 1)
  assert.deepEqual(result.lines.map((line) => line.tax), [1, 0])
  assert.deepEqual(result.lines.map((line) => line.paid), [1001, 500])
  assert.equal(result.total, 1500 + 1 + 500)
})

test('checkout gives non-taxable lines no share of the tax', () => {
  const result = order([['S', 1], ['B', 1]], { taxRate: 1 })
  assert.equal(result.tax, 2)
  assert.deepEqual(result.lines.map((line) => line.tax), [2, 0])
  assert.deepEqual(result.lines.map((line) => line.paid), [4, 500])
})
