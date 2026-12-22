import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createInventory } from '../shop/inventory.mjs'

test('reserve, expire and commit', () => {
  const inventory = createInventory({ A: 5, B: 1 })
  inventory.reserve('r1', [{ sku: 'A', qty: 2 }, { sku: 'A', qty: 1 }], 0, 1000)
  assert.equal(inventory.available('A', 999), 2)
  assert.equal(inventory.available('A', 1000), 5)
  assert.throws(() => inventory.reserve('r1', [{ sku: 'A', qty: 1 }], 10), { code: 'DUPLICATE_RESERVATION' })
  inventory.commit('r1', 500)
  assert.equal(inventory.available('A', 500), 2)
  assert.throws(() => inventory.commit('r1', 500), { code: 'RESERVATION_GONE' })
})

test('reserve is all or nothing', () => {
  const inventory = createInventory({ A: 5, B: 1 })
  assert.throws(
    () => inventory.reserve('r2', [{ sku: 'A', qty: 2 }, { sku: 'B', qty: 2 }], 0),
    (error) => error.code === 'OUT_OF_STOCK' && error.sku === 'B'
  )
  assert.equal(inventory.available('A', 0), 5)
  inventory.release('r2')
  inventory.release('r2')
  inventory.restock('B', 3)
  assert.equal(inventory.available('B', 0), 4)
})
