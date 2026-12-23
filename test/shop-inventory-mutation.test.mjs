import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createInventory } from '../shop/inventory.mjs'

const NAMES = ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf', 'prototype']

test('names of built-in objects are unknown skus, never accepted by accident', () => {
  const inventory = createInventory({ A: 3 })
  for (const name of NAMES) {
    assert.equal(inventory.available(name, 0), 0, name)
    assert.throws(
      () => inventory.reserve('r', [{ sku: name, qty: 1 }], 0),
      (e) => e.code === 'OUT_OF_STOCK' && e.sku === name,
      name
    )
    assert.equal(inventory.available('A', 0), 3, name)
  }
})

test('names of built-in objects are unknown reservation ids', () => {
  const inventory = createInventory({ A: 3 })
  inventory.reserve('r', [{ sku: 'A', qty: 1 }], 0, 100)
  for (const name of NAMES) {
    assert.throws(() => inventory.commit(name, 0), { code: 'RESERVATION_GONE' }, name)
    inventory.release(name)
    assert.equal(inventory.available('A', 0), 2, name)
  }
})

test('built-in looking names work as ordinary skus and ids once they are real', () => {
  const inventory = createInventory({ constructor: 2, toString: 1 })
  assert.equal(inventory.available('constructor', 0), 2)
  assert.equal(inventory.available('toString', 0), 1)
  assert.equal(inventory.available('valueOf', 0), 0)
  inventory.restock('__proto__', 4)
  assert.equal(inventory.available('__proto__', 0), 4)
  assert.equal(inventory.available('hasOwnProperty', 0), 0)
  inventory.reserve('constructor', [{ sku: 'constructor', qty: 2 }, { sku: '__proto__', qty: 1 }], 0, 100)
  assert.equal(inventory.available('constructor', 0), 0)
  assert.equal(inventory.available('__proto__', 0), 3)
  assert.throws(
    () => inventory.reserve('constructor', [{ sku: 'toString', qty: 1 }], 50),
    { code: 'DUPLICATE_RESERVATION' }
  )
  assert.throws(() => inventory.reserve('toString', [{ sku: 'constructor', qty: 1 }], 50), { code: 'OUT_OF_STOCK' })
  inventory.commit('constructor', 99)
  assert.equal(inventory.available('constructor', 99), 0)
  assert.equal(inventory.available('__proto__', 99), 3)
  assert.throws(() => inventory.commit('constructor', 99), { code: 'RESERVATION_GONE' })
})

test('inherited properties of the initial object are not stock', () => {
  const initial = Object.create({ A: 5 })
  initial.B = 1
  const inventory = createInventory(initial)
  assert.equal(inventory.available('A', 0), 0)
  assert.equal(inventory.available('B', 0), 1)
})

test('a bad quantity on a later line reserves nothing and leaves the id free', () => {
  const inventory = createInventory({ A: 5, B: 5 })
  for (const qty of [0, -1, 1.5, NaN, '2', null, undefined]) {
    assert.throws(
      () => inventory.reserve('r', [{ sku: 'A', qty: 2 }, { sku: 'B', qty }], 0, 100),
      { code: 'BAD_QTY' }
    )
    assert.equal(inventory.available('A', 0), 5)
    assert.equal(inventory.available('B', 0), 5)
  }
  inventory.reserve('r', [{ sku: 'A', qty: 5 }], 0, 100)
  assert.equal(inventory.available('A', 0), 0)
})

test('a missing items list or a null line is refused and reserves nothing', () => {
  const inventory = createInventory({ A: 5 })
  for (const items of [null, undefined, [null], [{ sku: 'A', qty: 1 }, null], [undefined]]) {
    assert.throws(() => inventory.reserve('r', items, 0, 100))
    assert.equal(inventory.available('A', 0), 5)
  }
  inventory.reserve('r', [{ sku: 'A', qty: 2 }], 0, 100)
  assert.equal(inventory.available('A', 0), 3)
})

test('the stock of a rejected reservation is not held even when an earlier line was fine', () => {
  const inventory = createInventory({ A: 2, B: 1, C: 1 })
  assert.throws(
    () => inventory.reserve('r', [{ sku: 'A', qty: 2 }, { sku: 'B', qty: 2 }, { sku: 'C', qty: 2 }], 0, 100),
    (e) => e.code === 'OUT_OF_STOCK' && e.sku === 'B'
  )
  assert.equal(inventory.available('A', 0), 2)
  assert.equal(inventory.available('B', 0), 1)
  assert.equal(inventory.available('C', 0), 1)
  assert.throws(() => inventory.commit('r', 0), { code: 'RESERVATION_GONE' })
})

test('the first short sku in item order is the one reported, repeated skus keep their first place', () => {
  const inventory = createInventory({ A: 1, B: 1, C: 5 })
  assert.throws(
    () => inventory.reserve('r', [{ sku: 'C', qty: 1 }, { sku: 'B', qty: 2 }, { sku: 'A', qty: 2 }], 0),
    (e) => e.code === 'OUT_OF_STOCK' && e.sku === 'B'
  )
  assert.throws(
    () => inventory.reserve('r', [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 1 }, { sku: 'A', qty: 1 }], 0),
    (e) => e.code === 'OUT_OF_STOCK' && e.sku === 'A'
  )
  assert.equal(inventory.available('B', 0), 1)
})

test('a duplicate active id is reported before the items are looked at', () => {
  const inventory = createInventory({ A: 5 })
  inventory.reserve('r', [{ sku: 'A', qty: 1 }], 0, 100)
  assert.throws(() => inventory.reserve('r', [{ sku: 'A', qty: 0 }], 10), { code: 'DUPLICATE_RESERVATION' })
  assert.throws(() => inventory.reserve('r', [{ sku: 'A', qty: 99 }], 10), { code: 'DUPLICATE_RESERVATION' })
  assert.equal(inventory.available('A', 10), 4)
})

test('an expired reservation does not hold stock for a new one, and a replaced id holds only the new items', () => {
  const inventory = createInventory({ A: 3, B: 3 })
  inventory.reserve('old', [{ sku: 'A', qty: 3 }], 0, 100)
  assert.throws(() => inventory.reserve('x', [{ sku: 'A', qty: 1 }], 99), { code: 'OUT_OF_STOCK' })
  inventory.reserve('x', [{ sku: 'A', qty: 3 }], 100, 100)
  inventory.reserve('old', [{ sku: 'B', qty: 2 }], 100, 100)
  assert.equal(inventory.available('A', 100), 0)
  assert.equal(inventory.available('B', 100), 1)
  inventory.commit('old', 150)
  assert.equal(inventory.available('A', 150), 0)
  assert.equal(inventory.available('B', 150), 1)
  assert.equal(inventory.available('A', 200), 3)
  assert.equal(inventory.available('B', 200), 1)
})

test('a failed commit of an expired reservation never touches stock, even repeated', () => {
  const inventory = createInventory({ A: 4 })
  inventory.reserve('r', [{ sku: 'A', qty: 3 }], 0, 10)
  for (let i = 0; i < 3; i += 1) {
    assert.throws(() => inventory.commit('r', 10 + i), (e) => e.code === 'RESERVATION_GONE')
    assert.equal(inventory.available('A', 10 + i), 4)
  }
  inventory.reserve('r', [{ sku: 'A', qty: 4 }], 20, 10)
  inventory.commit('r', 29)
  assert.equal(inventory.available('A', 29), 0)
  assert.equal(inventory.available('A', 1e9), 0)
})

test('a committed reservation can no longer be released back into stock', () => {
  const inventory = createInventory({ A: 4 })
  inventory.reserve('r', [{ sku: 'A', qty: 3 }], 0, 100)
  inventory.commit('r', 1)
  inventory.release('r')
  assert.equal(inventory.available('A', 1), 1)
})

test('reserve returns nothing and commit, release and restock return nothing', () => {
  const inventory = createInventory({ A: 4 })
  assert.equal(inventory.reserve('r', [{ sku: 'A', qty: 1 }], 0, 100), undefined)
  assert.equal(inventory.commit('r', 1), undefined)
  assert.equal(inventory.release('r'), undefined)
  assert.equal(inventory.restock('A', 1), undefined)
})

test('quantities and counts up to the largest safe integer are exact', () => {
  const max = Number.MAX_SAFE_INTEGER
  const inventory = createInventory({ A: max })
  assert.equal(inventory.available('A', 0), max)
  assert.throws(
    () => inventory.reserve('r', [{ sku: 'A', qty: max }, { sku: 'A', qty: 1 }], 0),
    (e) => e.code === 'OUT_OF_STOCK' && e.sku === 'A'
  )
  assert.equal(inventory.available('A', 0), max)
  inventory.reserve('r', [{ sku: 'A', qty: max - 1 }], 0, 100)
  assert.equal(inventory.available('A', 0), 1)
  assert.throws(() => inventory.reserve('s', [{ sku: 'A', qty: 2 }], 0), (e) => e.code === 'OUT_OF_STOCK' && e.sku === 'A')
  inventory.reserve('s', [{ sku: 'A', qty: 1 }], 0, 100)
  assert.equal(inventory.available('A', 0), 0)
})
