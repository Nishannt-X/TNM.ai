import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addItem, createCart, removeItem, setQty, subtotal } from '../shop/cart.mjs'
import { createCatalog } from '../shop/catalog.mjs'

const catalog = createCatalog([
  { sku: 'A', name: 'Apple', price: 100, category: 'food', taxable: false },
  { sku: 'B', name: 'Blue Mug', price: 500, category: 'kitchen', taxable: true }
])

test('cart edits return new carts', () => {
  const empty = createCart()
  const one = addItem(empty, 'A', 2)
  const merged = addItem(one, 'A', 3)
  assert.deepEqual(empty.lines, [])
  assert.deepEqual(merged.lines, [{ sku: 'A', qty: 5 }])
  const two = addItem(merged, 'B', 1)
  assert.equal(subtotal(two, catalog), 1000)
  assert.deepEqual(setQty(two, 'A', 1).lines[0], { sku: 'A', qty: 1 })
  assert.deepEqual(setQty(two, 'A', 0).lines, [{ sku: 'B', qty: 1 }])
  assert.deepEqual(removeItem(two, 'B').lines, [{ sku: 'A', qty: 5 }])
})

test('cart rejects bad quantities', () => {
  assert.throws(() => addItem(createCart(), 'A', 0), { code: 'BAD_QTY' })
  assert.throws(() => addItem(createCart(), 'A', 100), { code: 'BAD_QTY' })
  assert.throws(() => addItem(addItem(createCart(), 'A', 60), 'A', 60), { code: 'BAD_QTY' })
  assert.throws(() => addItem(createCart(), 'A', 1.5), { code: 'BAD_QTY' })
})
