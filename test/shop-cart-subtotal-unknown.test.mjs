import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addItem, createCart, setQty, subtotal } from '../shop/cart.mjs'
import { createCatalog } from '../shop/catalog.mjs'

const catalog = createCatalog([
  { sku: 'A', name: 'Apple', price: 100, category: 'food', taxable: false },
  { sku: 'Z', name: 'Free', price: 0, category: 'food', taxable: false },
  { sku: 'M', name: 'Big', price: 1000000000, category: 'food', taxable: false }
])

test('subtotal refuses a sku the catalog does not know with UNKNOWN_SKU', () => {
  const cart = addItem(addItem(createCart(), 'A', 1), 'NOPE', 1)
  assert.throws(() => subtotal(cart, catalog), { code: 'UNKNOWN_SKU' })
})

test('subtotal treats built-in object names as unknown skus', () => {
  for (const name of ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf']) {
    const cart = addItem(createCart(), name, 2)
    assert.deepEqual(cart.lines, [{ sku: name, qty: 2 }])
    assert.throws(() => subtotal(cart, catalog), { code: 'UNKNOWN_SKU' }, name)
  }
})

test('subtotal counts each line once with its own quantity and handles free items', () => {
  const cart = addItem(addItem(addItem(createCart(), 'Z', 99), 'A', 1), 'M', 99)
  assert.equal(subtotal(cart, catalog), 99 * 1000000000 + 100)
  assert.equal(subtotal(setQty(cart, 'M', 1), catalog), 1000000000 + 100)
  assert.equal(subtotal(addItem(createCart(), 'Z', 1), catalog), 0)
})

test('subtotal does not change the cart', () => {
  const cart = addItem(addItem(createCart(), 'A', 3), 'M', 2)
  const snapshot = JSON.stringify(cart)
  subtotal(cart, catalog)
  assert.equal(JSON.stringify(cart), snapshot)
})

test('a failed edit leaves the original cart untouched', () => {
  const cart = addItem(createCart(), 'A', 98)
  assert.throws(() => addItem(cart, 'A', 2), { code: 'BAD_QTY' })
  assert.throws(() => setQty(cart, 'B', 2), { code: 'NOT_IN_CART' })
  assert.deepEqual(cart.lines, [{ sku: 'A', qty: 98 }])
})

test('the merged quantity limit is checked on the merged total, not only the added amount', () => {
  const cart = addItem(createCart(), 'A', 50)
  assert.throws(() => addItem(cart, 'A', 50), { code: 'BAD_QTY' })
  assert.deepEqual(addItem(cart, 'A', 49).lines, [{ sku: 'A', qty: 99 }])
  assert.deepEqual(addItem(cart, 'B', 99).lines, [
    { sku: 'A', qty: 50 },
    { sku: 'B', qty: 99 }
  ])
})
