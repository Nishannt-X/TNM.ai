import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCatalog } from '../shop/catalog.mjs'
import { createInventory } from '../shop/inventory.mjs'
import { ShopError } from '../shop/errors.mjs'
import { checkout, transition } from '../shop/orders.mjs'

const catalog = createCatalog([{ sku: 'A', name: 'Apple', price: 1000, category: 'food', taxable: true }])

const isCoded = (error) => error instanceof ShopError && typeof error.code === 'string' && error.code !== ''

test('checkout refuses a BigInt line qty with BAD_QTY and reserves nothing', () => {
  const inventory = createInventory({ A: 100 })
  assert.throws(
    () =>
      checkout({
        id: 'o',
        cart: { lines: [{ sku: 'A', qty: 10n }] },
        catalog,
        inventory,
        now: 0,
        shipping: { weightGrams: 1000 }
      }),
    { code: 'BAD_QTY' }
  )
  assert.equal(inventory.available('A', 0), 100)
})

test('transition refuses a null, missing or wrong-type order with a coded ShopError', () => {
  for (const order of [null, undefined, 5, 'x', true, [], 10n, Symbol('s')]) {
    assert.throws(() => transition(order, 'pay', 0), isCoded, String(typeof order))
  }
})

test('transition refuses a non-array history with a coded ShopError', () => {
  for (const history of [5, null, 'x', {}, true, 10n]) {
    assert.throws(() => transition({ status: 'pending', history }, 'pay', 0), isCoded, String(typeof history))
  }
})

test('transition refuses a non-string event, status or a bad time without a raw error', () => {
  for (const event of [Symbol('e'), 5, null, undefined, {}]) {
    assert.throws(() => transition({ status: 'pending', history: [] }, event, 0), { code: 'BAD_TRANSITION' })
  }
  assert.throws(() => transition({ status: Symbol('s'), history: [] }, 'pay', 0), { code: 'BAD_TRANSITION' })
  for (const now of [undefined, null, NaN, Infinity, '1', 1n]) {
    assert.throws(() => transition({ status: 'pending', history: [] }, 'pay', now), isCoded)
  }
})

test('transition still works with a missing history', () => {
  assert.deepEqual(transition({ status: 'pending' }, 'pay', 3).history, [{ from: 'pending', to: 'paid', at: 3 }])
})
