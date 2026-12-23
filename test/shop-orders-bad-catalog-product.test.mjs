import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ShopError } from '../shop/errors.mjs'
import { createInventory } from '../shop/inventory.mjs'
import { checkout } from '../shop/orders.mjs'

function attempt(get) {
  const reserved = []
  const inventory = {
    reserve(...args) {
      reserved.push(args)
    },
    release() {}
  }
  const run = () =>
    checkout({
      id: 'o',
      cart: { lines: [{ sku: 'A', qty: 1 }] },
      catalog: { get },
      inventory,
      now: 0,
      shipping: { weightGrams: 1000 }
    })
  return { reserved, run }
}

const isCoded = (error) => error instanceof ShopError && typeof error.code === 'string' && error.code !== ''

test('checkout refuses a catalog that returns undefined or null with a coded error and reserves nothing', () => {
  for (const product of [undefined, null, 5, 'x', []]) {
    const { reserved, run } = attempt(() => product)
    assert.throws(run, isCoded, String(product))
    assert.equal(reserved.length, 0, String(product))
  }
})

test('checkout refuses a product whose price is a string or otherwise unusable and reserves nothing', () => {
  for (const price of ['5', NaN, Infinity, -1, 1.5, null, undefined, {}, 5n, true]) {
    const { reserved, run } = attempt(() => ({ price }))
    assert.throws(run, isCoded, String(price))
    assert.equal(reserved.length, 0, String(price))
  }
})

test('checkout refuses line amounts that are each safe but whose sum is beyond the safe integer range', () => {
  const prices = { A: Number.MAX_SAFE_INTEGER, B: Number.MAX_SAFE_INTEGER - 1, C: Number.MAX_SAFE_INTEGER - 2 }
  const reserved = []
  const run = () =>
    checkout({
      id: 'o',
      cart: { lines: [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 1 }, { sku: 'C', qty: 1 }] },
      catalog: { get: (sku) => ({ price: prices[sku] }) },
      inventory: {
        reserve(...args) {
          reserved.push(args)
        },
        release() {}
      },
      now: 0,
      shipping: { weightGrams: 1000 }
    })
  assert.throws(run, (error) => isCoded(error) && error.code === 'BAD_AMOUNT')
  assert.equal(reserved.length, 0)
})

test('checkout refuses a line amount beyond the safe integer range', () => {
  const inventory = createInventory({ A: 5 })
  const huge = () =>
    checkout({
      id: 'o',
      cart: { lines: [{ sku: 'A', qty: 2 }] },
      catalog: { get: () => ({ price: Number.MAX_SAFE_INTEGER }) },
      inventory,
      now: 0,
      shipping: { weightGrams: 1000 }
    })
  assert.throws(huge, isCoded)
  assert.equal(inventory.available('A', 0), 5)
})
