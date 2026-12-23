import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addItem, createCart, setQty } from '../shop/cart.mjs'

test('quantity 99 is accepted and 100 is rejected', () => {
  assert.deepEqual(addItem(createCart(), 'A', 99).lines, [{ sku: 'A', qty: 99 }])
  assert.deepEqual(addItem(addItem(createCart(), 'A', 98), 'A', 1).lines, [{ sku: 'A', qty: 99 }])
  assert.deepEqual(addItem(addItem(createCart(), 'A', 49), 'A', 50).lines, [{ sku: 'A', qty: 99 }])
  assert.throws(() => addItem(addItem(createCart(), 'A', 99), 'A', 1), { code: 'BAD_QTY' })
  assert.throws(() => addItem(createCart(), 'A', 100), { code: 'BAD_QTY' })
  const cart = addItem(createCart(), 'A', 1)
  assert.deepEqual(setQty(cart, 'A', 99).lines, [{ sku: 'A', qty: 99 }])
  assert.throws(() => setQty(cart, 'A', 100), { code: 'BAD_QTY' })
})

test('setQty changes only a sku that is in the cart', () => {
  const single = addItem(createCart(), 'A', 2)
  assert.deepEqual(setQty(single, 'A', 5).lines, [{ sku: 'A', qty: 5 }])
  assert.throws(() => setQty(single, 'B', 1), { code: 'NOT_IN_CART' })
  assert.throws(() => setQty(createCart(), 'A', 1), { code: 'NOT_IN_CART' })

  const two = addItem(single, 'B', 3)
  assert.deepEqual(setQty(two, 'B', 4).lines, [
    { sku: 'A', qty: 2 },
    { sku: 'B', qty: 4 }
  ])
  assert.throws(() => setQty(two, 'C', 1), { code: 'NOT_IN_CART' })
})
