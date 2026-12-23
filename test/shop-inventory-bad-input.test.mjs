import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createInventory } from '../shop/inventory.mjs'
import { ShopError } from '../shop/errors.mjs'

const isShopError = (error) => error instanceof ShopError && typeof error.code === 'string' && error.code !== ''

test('reserve refuses a missing or non-finite now and holds no stock', () => {
  const inventory = createInventory({ A: 5 })
  for (const now of [undefined, null, NaN, Infinity, -Infinity, '5', {}, []]) {
    assert.throws(() => inventory.reserve('u', [{ sku: 'A', qty: 1 }], now), isShopError, String(now))
    assert.equal(inventory.available('A', 0), 5)
  }
  assert.throws(() => inventory.reserve('u', [{ sku: 'A', qty: 1 }], undefined), isShopError)
  inventory.reserve('u', [{ sku: 'A', qty: 1 }], 0)
  assert.equal(inventory.available('A', 0), 4)
})

test('reserve refuses a bad ttlMs and holds no stock', () => {
  const inventory = createInventory({ A: 5 })
  for (const ttl of [NaN, 'abc', -5, 0, null, Infinity, -Infinity, '100', {}]) {
    assert.throws(() => inventory.reserve('u', [{ sku: 'A', qty: 1 }], 0, ttl), isShopError, String(ttl))
    assert.equal(inventory.available('A', 0), 5)
  }
  inventory.reserve('u', [{ sku: 'A', qty: 1 }], 0, undefined)
  assert.equal(inventory.available('A', 0), 4)
  assert.equal(inventory.available('A', 900000), 5)
})

test('commit and available refuse a missing or non-finite now', () => {
  const inventory = createInventory({ A: 5 })
  inventory.reserve('u', [{ sku: 'A', qty: 2 }], 0, 100)
  for (const now of [undefined, null, NaN, Infinity, '5']) {
    assert.throws(() => inventory.commit('u', now), isShopError, String(now))
    assert.throws(() => inventory.available('A', now), isShopError, String(now))
  }
  assert.equal(inventory.available('A', 0), 3)
  inventory.commit('u', 50)
  assert.equal(inventory.available('A', 50), 3)
})

test('reserve refuses null, undefined or non-array items and null lines with a ShopError', () => {
  const inventory = createInventory({ A: 5 })
  assert.throws(() => inventory.reserve('r', null, 0), isShopError)
  for (const items of [null, undefined, {}, 'A', 5, [null], [undefined], [{ sku: 'A', qty: 1 }, null], ['A'], [5]]) {
    assert.throws(() => inventory.reserve('r', items, 0), isShopError)
    assert.equal(inventory.available('A', 0), 5)
  }
})

test('restock refuses a missing or non-string sku', () => {
  const inventory = createInventory({})
  assert.throws(() => inventory.restock(undefined, 2), isShopError)
  for (const sku of [undefined, null, 5, NaN, {}, [], true, Symbol('s')]) {
    assert.throws(() => inventory.restock(sku, 2), isShopError)
  }
  assert.throws(() => inventory.available(undefined, 0), isShopError)
  inventory.restock('A', 2)
  assert.equal(inventory.available('A', 0), 2)
})

test('reserve refuses a missing or non-string sku and holds nothing', () => {
  const inventory = createInventory({ A: 5 })
  assert.throws(() => inventory.reserve('p', [{ qty: 1 }], 0, 100), isShopError)
  for (const sku of [undefined, null, 1, {}, ['A']]) {
    assert.throws(() => inventory.reserve('p', [{ sku: 'A', qty: 1 }, { sku, qty: 1 }], 0, 100), isShopError)
    assert.equal(inventory.available('A', 0), 5)
  }
  inventory.reserve('p', [{ sku: 'A', qty: 1 }], 0, 100)
  assert.equal(inventory.available('A', 0), 4)
})

test('reservation ids and the initial stock must be usable', () => {
  const inventory = createInventory({ A: 5 })
  for (const id of [undefined, null, 1, {}]) {
    assert.throws(() => inventory.reserve(id, [{ sku: 'A', qty: 1 }], 0), isShopError)
    assert.throws(() => inventory.commit(id, 0), isShopError)
    assert.throws(() => inventory.release(id), isShopError)
  }
  for (const initial of [null, 5, 'A', []]) {
    assert.throws(() => createInventory(initial), isShopError)
  }
  assert.equal(inventory.available('A', 0), 5)
})

test('restock cannot push stock past the largest safe integer', () => {
  const inventory = createInventory({ A: Number.MAX_SAFE_INTEGER })
  assert.throws(() => inventory.restock('A', 1), isShopError)
  assert.equal(inventory.available('A', 0), Number.MAX_SAFE_INTEGER)
})
