import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCatalog } from '../shop/catalog.mjs'
import { createInventory } from '../shop/inventory.mjs'
import { checkout } from '../shop/orders.mjs'

const catalog = createCatalog([
  { sku: 'A', name: 'Apple', price: 1000, category: 'food', taxable: true },
  { sku: 'B', name: 'Bread', price: 500, category: 'food', taxable: false }
])

test('checkout of a made-up sku after a valid line is UNKNOWN_SKU and reserves nothing', () => {
  const inventory = createInventory({ A: 5, B: 5 })
  const cart = {
    lines: [
      { sku: 'A', qty: 2 },
      { sku: 'NOPE', qty: 1 }
    ]
  }
  const attempt = () =>
    checkout({ id: 'o1', cart, catalog, inventory, now: 0, shipping: { weightGrams: 1000 } })
  assert.throws(attempt, { code: 'UNKNOWN_SKU' })
  assert.equal(inventory.available('A', 0), 5)
  assert.equal(inventory.available('B', 0), 5)
  const good = checkout({
    id: 'o1',
    cart: { lines: [{ sku: 'A', qty: 2 }] },
    catalog,
    inventory,
    now: 0,
    shipping: { weightGrams: 1000 }
  })
  assert.equal(good.status, 'pending')
  assert.equal(inventory.available('A', 0), 3)
})

test('checkout of an unknown sku does not touch an existing reservation of the same id', () => {
  const inventory = createInventory({ A: 5, B: 5 })
  inventory.reserve('o1', [{ sku: 'B', qty: 3 }], 0)
  const cart = { lines: [{ sku: 'NOPE', qty: 1 }] }
  assert.throws(
    () => checkout({ id: 'o1', cart, catalog, inventory, now: 0, shipping: { weightGrams: 1000 } }),
    { code: 'UNKNOWN_SKU' }
  )
  assert.equal(inventory.available('B', 0), 2)
})
