import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createInventory } from '../shop/inventory.mjs'

test('reserving exactly the available stock succeeds, one more is out of stock', () => {
  const inventory = createInventory({ A: 3 })
  assert.throws(
    () => inventory.reserve('r0', [{ sku: 'A', qty: 4 }], 0),
    (e) => e.code === 'OUT_OF_STOCK' && e.sku === 'A'
  )
  inventory.reserve('r1', [{ sku: 'A', qty: 3 }], 0, 100)
  assert.equal(inventory.available('A', 0), 0)
  assert.throws(
    () => inventory.reserve('r2', [{ sku: 'A', qty: 1 }], 50),
    (e) => e.code === 'OUT_OF_STOCK' && e.sku === 'A'
  )
})

test('repeated skus are added together before the stock check', () => {
  const inventory = createInventory({ A: 3 })
  assert.throws(
    () => inventory.reserve('r', [{ sku: 'A', qty: 2 }, { sku: 'A', qty: 2 }], 0),
    (e) => e.code === 'OUT_OF_STOCK' && e.sku === 'A'
  )
  assert.equal(inventory.available('A', 0), 3)
  inventory.reserve('r', [{ sku: 'A', qty: 2 }, { sku: 'A', qty: 1 }], 0)
  assert.equal(inventory.available('A', 0), 0)
})

test('active reservations stack and each reduces availability', () => {
  const inventory = createInventory({ A: 10 })
  inventory.reserve('r1', [{ sku: 'A', qty: 2 }], 0, 100)
  inventory.reserve('r2', [{ sku: 'A', qty: 3 }], 0, 200)
  assert.equal(inventory.available('A', 99), 5)
  assert.equal(inventory.available('A', 100), 7)
  assert.equal(inventory.available('A', 199), 7)
  assert.equal(inventory.available('A', 200), 10)
})

test('a short line reserves nothing and reports the short sku', () => {
  const inventory = createInventory({ A: 5, B: 5, C: 1 })
  assert.throws(
    () => inventory.reserve('r', [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 1 }, { sku: 'C', qty: 2 }], 0),
    (e) => e.code === 'OUT_OF_STOCK' && e.sku === 'C'
  )
  assert.equal(inventory.available('A', 0), 5)
  assert.equal(inventory.available('B', 0), 5)
  assert.equal(inventory.available('C', 0), 1)
  inventory.reserve('r', [{ sku: 'A', qty: 5 }], 0)
  assert.equal(inventory.available('A', 0), 0)
})

test('a reservation id is reusable exactly at expiry but not one ms before', () => {
  const inventory = createInventory({ A: 5 })
  inventory.reserve('r', [{ sku: 'A', qty: 2 }], 10, 90)
  assert.throws(() => inventory.reserve('r', [{ sku: 'A', qty: 1 }], 99), { code: 'DUPLICATE_RESERVATION' })
  inventory.reserve('r', [{ sku: 'A', qty: 1 }], 100, 50)
  assert.equal(inventory.available('A', 100), 4)
  assert.equal(inventory.available('A', 149), 4)
  assert.equal(inventory.available('A', 150), 5)
})

test('a rejected duplicate leaves the original reservation untouched', () => {
  const inventory = createInventory({ A: 5 })
  inventory.reserve('r', [{ sku: 'A', qty: 2 }], 0, 100)
  assert.throws(() => inventory.reserve('r', [{ sku: 'A', qty: 3 }], 50, 1000), { code: 'DUPLICATE_RESERVATION' })
  assert.equal(inventory.available('A', 50), 3)
  assert.equal(inventory.available('A', 100), 5)
})

test('custom ttl sets the expiry', () => {
  const inventory = createInventory({ A: 5 })
  inventory.reserve('r', [{ sku: 'A', qty: 2 }], 1000, 500)
  assert.equal(inventory.available('A', 1499), 3)
  assert.equal(inventory.available('A', 1500), 5)
})

test('commit works until one ms before expiry and fails at expiry', () => {
  const inventory = createInventory({ A: 5 })
  inventory.reserve('r', [{ sku: 'A', qty: 2 }], 0, 100)
  inventory.commit('r', 99)
  assert.equal(inventory.available('A', 99), 3)
  assert.equal(inventory.available('A', 100000), 3)

  inventory.reserve('e', [{ sku: 'A', qty: 2 }], 0, 100)
  assert.throws(() => inventory.commit('e', 100), { code: 'RESERVATION_GONE' })
  assert.equal(inventory.available('A', 100), 3)
  assert.throws(() => inventory.commit('e', 50), { code: 'RESERVATION_GONE' })
})

test('commit of an unknown id is gone and changes nothing', () => {
  const inventory = createInventory({ A: 5 })
  inventory.reserve('r', [{ sku: 'A', qty: 2 }], 0, 100)
  assert.throws(() => inventory.commit('nope', 0), { code: 'RESERVATION_GONE' })
  assert.equal(inventory.available('A', 0), 3)
  inventory.commit('r', 0)
  assert.equal(inventory.available('A', 0), 3)
})

test('commit removes stock for every sku of the reservation', () => {
  const inventory = createInventory({ A: 5, B: 4 })
  inventory.reserve('r', [{ sku: 'A', qty: 2 }, { sku: 'B', qty: 3 }, { sku: 'A', qty: 1 }], 0, 100)
  inventory.commit('r', 10)
  assert.equal(inventory.available('A', 10), 2)
  assert.equal(inventory.available('B', 10), 1)
  assert.equal(inventory.available('A', 1e9), 2)
  assert.equal(inventory.available('B', 1e9), 1)
})

test('commit only removes its own reservation, others stay active', () => {
  const inventory = createInventory({ A: 10 })
  inventory.reserve('r1', [{ sku: 'A', qty: 2 }], 0, 100)
  inventory.reserve('r2', [{ sku: 'A', qty: 3 }], 0, 100)
  inventory.commit('r1', 10)
  assert.equal(inventory.available('A', 10), 5)
  inventory.commit('r2', 10)
  assert.equal(inventory.available('A', 10), 5)
  assert.throws(() => inventory.commit('r1', 10), { code: 'RESERVATION_GONE' })
})

test('a committed id can be reserved again', () => {
  const inventory = createInventory({ A: 5 })
  inventory.reserve('r', [{ sku: 'A', qty: 2 }], 0, 100)
  inventory.commit('r', 10)
  inventory.reserve('r', [{ sku: 'A', qty: 3 }], 20, 100)
  assert.equal(inventory.available('A', 20), 0)
})

test('release frees stock, is idempotent and only affects its id', () => {
  const inventory = createInventory({ A: 5 })
  inventory.reserve('r1', [{ sku: 'A', qty: 2 }], 0, 100)
  inventory.reserve('r2', [{ sku: 'A', qty: 1 }], 0, 100)
  inventory.release('r1')
  assert.equal(inventory.available('A', 0), 4)
  inventory.release('r1')
  inventory.release('unknown')
  assert.equal(inventory.available('A', 0), 4)
  assert.throws(() => inventory.commit('r1', 0), { code: 'RESERVATION_GONE' })
  inventory.reserve('r1', [{ sku: 'A', qty: 4 }], 0, 100)
  assert.equal(inventory.available('A', 0), 0)
  inventory.commit('r2', 0)
  assert.equal(inventory.available('A', 0), 0)
})

test('restock adds to existing and unknown skus', () => {
  const inventory = createInventory({ A: 2 })
  inventory.restock('A', 3)
  assert.equal(inventory.available('A', 0), 5)
  inventory.restock('NEW', 4)
  assert.equal(inventory.available('NEW', 0), 4)
  inventory.reserve('r', [{ sku: 'A', qty: 5 }], 0, 100)
  inventory.restock('A', 2)
  assert.equal(inventory.available('A', 0), 2)
})

test('restock after commit counts against the reduced stock', () => {
  const inventory = createInventory({ A: 3 })
  inventory.reserve('r', [{ sku: 'A', qty: 3 }], 0, 100)
  inventory.commit('r', 0)
  assert.equal(inventory.available('A', 0), 0)
  assert.throws(() => inventory.reserve('s', [{ sku: 'A', qty: 1 }], 0), { code: 'OUT_OF_STOCK' })
  inventory.restock('A', 1)
  inventory.reserve('s', [{ sku: 'A', qty: 1 }], 0)
  assert.equal(inventory.available('A', 0), 0)
})

test('reserving an empty item list is allowed and holds nothing', () => {
  const inventory = createInventory({ A: 2 })
  inventory.reserve('r', [], 0, 100)
  assert.equal(inventory.available('A', 0), 2)
  assert.throws(() => inventory.reserve('r', [], 50), { code: 'DUPLICATE_RESERVATION' })
})

test('inventories are independent of each other and of the initial object', () => {
  const initial = { A: 2 }
  const one = createInventory(initial)
  const two = createInventory(initial)
  one.restock('A', 5)
  one.reserve('r', [{ sku: 'A', qty: 1 }], 0, 100)
  initial.A = 99
  assert.equal(one.available('A', 0), 6)
  assert.equal(two.available('A', 0), 2)
  two.reserve('r', [{ sku: 'A', qty: 2 }], 0, 100)
})
