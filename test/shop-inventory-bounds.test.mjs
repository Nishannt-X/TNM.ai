import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createInventory } from '../shop/inventory.mjs'

const badQty = { code: 'BAD_QTY' }

test('initial and restock counts must be non-negative safe integers', () => {
  for (const bad of [-1, 1.5, NaN, Infinity, '3', null, undefined, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => createInventory({ A: bad }), badQty)
    assert.throws(() => createInventory().restock('A', bad), badQty)
  }
  const inventory = createInventory({ Z: 0, O: 1 })
  assert.equal(inventory.available('Z', 0), 0)
  assert.equal(inventory.available('O', 0), 1)
  inventory.restock('Z', 0)
  assert.equal(inventory.available('Z', 0), 0)
  inventory.restock('Z', 1)
  assert.equal(inventory.available('Z', 0), 1)
})

test('unknown sku has zero available', () => {
  const inventory = createInventory({ A: 3 })
  assert.equal(inventory.available('NOPE', 0), 0)
  assert.throws(() => inventory.reserve('r', [{ sku: 'NOPE', qty: 1 }], 0), (e) => e.code === 'OUT_OF_STOCK' && e.sku === 'NOPE')
})

test('reservations of other skus do not reduce availability', () => {
  const inventory = createInventory({ A: 5, B: 5 })
  inventory.reserve('r1', [{ sku: 'A', qty: 2 }], 0, 1000)
  assert.equal(inventory.available('B', 0), 5)
  assert.equal(inventory.available('A', 0), 3)
  inventory.reserve('r2', [{ sku: 'B', qty: 5 }], 0, 1000)
  assert.equal(inventory.available('A', 0), 3)
  assert.equal(inventory.available('B', 0), 0)
})

test('reserve rejects non-positive and non-integer quantities', () => {
  const inventory = createInventory({ A: 5 })
  for (const qty of [0, -1, 1.5, NaN, Infinity, '1', undefined]) {
    assert.throws(() => inventory.reserve('r', [{ sku: 'A', qty }], 0), badQty)
  }
  assert.equal(inventory.available('A', 0), 5)
  inventory.reserve('r', [{ sku: 'A', qty: 1 }], 0)
  assert.equal(inventory.available('A', 0), 4)
})

test('default reservation ttl is 900000 ms', () => {
  const inventory = createInventory({ A: 5 })
  inventory.reserve('r', [{ sku: 'A', qty: 2 }], 0)
  assert.equal(inventory.available('A', 899999), 3)
  assert.equal(inventory.available('A', 900000), 5)
  assert.throws(() => inventory.commit('r', 900000), { code: 'RESERVATION_GONE' })
  inventory.reserve('r', [{ sku: 'A', qty: 1 }], 900000)
  inventory.commit('r', 1799999)
  assert.equal(inventory.available('A', 1800000), 4)
})
