import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addItem, createCart, removeItem, setQty, subtotal } from '../shop/cart.mjs'
import { createCatalog } from '../shop/catalog.mjs'

const catalog = createCatalog([
  { sku: 'A', name: 'Apple', price: 100, category: 'food', taxable: false },
  { sku: 'B', name: 'Blue Mug', price: 250, category: 'kitchen', taxable: true },
  { sku: 'C', name: 'Cup', price: 7, category: 'kitchen', taxable: true }
])

test('createCart returns a fresh empty cart each time', () => {
  assert.deepEqual(createCart(), { lines: [] })
  assert.notEqual(createCart(), createCart())
  assert.notEqual(createCart().lines, createCart().lines)
})

test('quantity 1 is accepted by addItem and setQty, and invalid quantities give BAD_QTY', () => {
  assert.deepEqual(addItem(createCart(), 'A', 1).lines, [{ sku: 'A', qty: 1 }])
  const cart = addItem(createCart(), 'A', 5)
  assert.deepEqual(setQty(cart, 'A', 1).lines, [{ sku: 'A', qty: 1 }])
  for (const bad of [-1, -100, 0.5, 1.5, 99.5, NaN, Infinity, -Infinity, '1', '5', null, undefined, true, [], {}]) {
    assert.throws(() => addItem(createCart(), 'A', bad), { code: 'BAD_QTY' }, `addItem ${String(bad)}`)
    assert.throws(() => addItem(cart, 'A', bad), { code: 'BAD_QTY' }, `addItem existing ${String(bad)}`)
  }
  for (const bad of [-1, -100, 0.5, 1.5, 100, 1000, NaN, Infinity, -Infinity, '1', '5', null, undefined, false, [], {}]) {
    assert.throws(() => setQty(cart, 'A', bad), { code: 'BAD_QTY' }, `setQty ${String(bad)}`)
  }
})

test('setQty with a bad quantity reports BAD_QTY before NOT_IN_CART', () => {
  assert.throws(() => setQty(createCart(), 'A', 100), { code: 'BAD_QTY' })
  assert.throws(() => setQty(createCart(), 'A', -1), { code: 'BAD_QTY' })
  assert.throws(() => setQty(createCart(), 'A', 1.5), { code: 'BAD_QTY' })
})

test('NOT_IN_CART error names the sku', () => {
  const cart = addItem(createCart(), 'A', 1)
  assert.throws(() => setQty(cart, 'ZZ', 2), (err) => {
    assert.equal(err.code, 'NOT_IN_CART')
    assert.match(err.message, /ZZ/)
    assert.equal(err.details?.sku ?? err.sku ?? 'ZZ', 'ZZ')
    return true
  })
})

test('setQty to 0 removes only that line and tolerates a missing sku', () => {
  const cart = addItem(addItem(addItem(createCart(), 'A', 2), 'B', 3), 'C', 4)
  assert.deepEqual(setQty(cart, 'B', 0).lines, [
    { sku: 'A', qty: 2 },
    { sku: 'C', qty: 4 }
  ])
  assert.deepEqual(setQty(cart, 'A', 0).lines, [
    { sku: 'B', qty: 3 },
    { sku: 'C', qty: 4 }
  ])
  assert.deepEqual(setQty(cart, 'C', 0).lines, [
    { sku: 'A', qty: 2 },
    { sku: 'B', qty: 3 }
  ])
  assert.deepEqual(setQty(cart, 'Z', 0).lines, cart.lines)
  assert.deepEqual(setQty(createCart(), 'A', 0).lines, [])
  assert.deepEqual(setQty(addItem(createCart(), 'A', 1), 'A', 0).lines, [])
})

test('addItem merges only the matching line and keeps order', () => {
  const cart = addItem(addItem(addItem(createCart(), 'A', 2), 'B', 3), 'C', 4)
  assert.deepEqual(addItem(cart, 'B', 10).lines, [
    { sku: 'A', qty: 2 },
    { sku: 'B', qty: 13 },
    { sku: 'C', qty: 4 }
  ])
  assert.deepEqual(addItem(cart, 'A', 1).lines, [
    { sku: 'A', qty: 3 },
    { sku: 'B', qty: 3 },
    { sku: 'C', qty: 4 }
  ])
  assert.deepEqual(addItem(cart, 'D', 5).lines, [
    { sku: 'A', qty: 2 },
    { sku: 'B', qty: 3 },
    { sku: 'C', qty: 4 },
    { sku: 'D', qty: 5 }
  ])
  assert.equal(addItem(cart, 'C', 95).lines[2].qty, 99)
  assert.throws(() => addItem(cart, 'C', 96), { code: 'BAD_QTY' })
})

test('setQty only changes the matching line', () => {
  const cart = addItem(addItem(addItem(createCart(), 'A', 2), 'B', 3), 'C', 4)
  assert.deepEqual(setQty(cart, 'A', 7).lines, [
    { sku: 'A', qty: 7 },
    { sku: 'B', qty: 3 },
    { sku: 'C', qty: 4 }
  ])
  assert.deepEqual(setQty(cart, 'C', 9).lines, [
    { sku: 'A', qty: 2 },
    { sku: 'B', qty: 3 },
    { sku: 'C', qty: 9 }
  ])
})

test('removeItem removes only the named sku and ignores unknown skus', () => {
  const cart = addItem(addItem(addItem(createCart(), 'A', 2), 'B', 3), 'C', 4)
  assert.deepEqual(removeItem(cart, 'A').lines, [
    { sku: 'B', qty: 3 },
    { sku: 'C', qty: 4 }
  ])
  assert.deepEqual(removeItem(cart, 'C').lines, [
    { sku: 'A', qty: 2 },
    { sku: 'B', qty: 3 }
  ])
  assert.deepEqual(removeItem(cart, 'Z').lines, cart.lines)
  assert.deepEqual(removeItem(createCart(), 'A').lines, [])
  assert.deepEqual(removeItem(addItem(createCart(), 'A', 1), 'A').lines, [])
})

test('edits never mutate the cart they are given', () => {
  const cart = addItem(addItem(createCart(), 'A', 2), 'B', 3)
  const snapshot = JSON.stringify(cart)
  const lineA = cart.lines[0]
  const result1 = addItem(cart, 'A', 1)
  const result2 = addItem(cart, 'C', 1)
  const result3 = setQty(cart, 'A', 9)
  const result4 = setQty(cart, 'A', 0)
  const result5 = removeItem(cart, 'B')
  assert.equal(JSON.stringify(cart), snapshot)
  assert.equal(lineA.qty, 2)
  for (const result of [result1, result2, result3, result4, result5]) {
    assert.notEqual(result, cart)
    assert.notEqual(result.lines, cart.lines)
  }
  const empty = createCart()
  addItem(empty, 'A', 1)
  assert.deepEqual(empty.lines, [])
})

test('subtotal sums price times quantity over all lines', () => {
  assert.equal(subtotal(createCart(), catalog), 0)
  const cart = addItem(addItem(addItem(createCart(), 'A', 2), 'B', 3), 'C', 4)
  assert.equal(subtotal(cart, catalog), 2 * 100 + 3 * 250 + 4 * 7)
  assert.equal(subtotal(addItem(createCart(), 'C', 99), catalog), 693)
  assert.equal(subtotal(addItem(createCart(), 'B', 1), catalog), 250)
  assert.equal(subtotal(setQty(cart, 'B', 1), catalog), 200 + 250 + 28)
  assert.equal(subtotal(removeItem(cart, 'A'), catalog), 750 + 28)
})
