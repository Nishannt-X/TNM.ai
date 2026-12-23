import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transition, checkout } from '../shop/orders.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { createInventory } from '../shop/inventory.mjs'
import { createCart, setQty, addItem } from '../shop/cart.mjs'
import { refund } from '../shop/refunds.mjs'
import { applyCoupons } from '../shop/coupons.mjs'

// Rule: only names the shop really knows count. An event, order status, SKU,
// coupon code or reservation id that merely matches a built-in JavaScript
// object name (toString, constructor, __proto__ ...) is unknown, exactly like
// any other made-up name. It is never accepted by accident.

const BUILTIN_NAMES = [
  'toString',
  'constructor',
  'hasOwnProperty',
  '__proto__',
  'valueOf',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  '__defineGetter__',
  '__lookupGetter__'
]

const STATUSES = ['pending', 'paid', 'shipped', 'delivered', 'cancelled']
const NOW = 1000

function codeOf(fn) {
  try {
    fn()
  } catch (error) {
    return error?.code
  }
  return 'NO_ERROR'
}

function expectCode(fn, code, message) {
  assert.equal(codeOf(fn), code, message)
}

test('rule: an order event that is only a built-in object name is BAD_TRANSITION', () => {
  for (const status of STATUSES) {
    for (const event of BUILTIN_NAMES) {
      const order = { status, history: [] }
      expectCode(
        () => transition(order, event, NOW),
        'BAD_TRANSITION',
        `event "${event}" on a ${status} order must throw BAD_TRANSITION (it is not a real event)`
      )
      assert.deepEqual(order, { status, history: [] }, `a refused "${event}" must not change the ${status} order`)
    }
  }
})

test('rule: an order status that is only a built-in object name allows no transition', () => {
  const events = ['pay', 'ship', 'deliver', 'cancel', ...BUILTIN_NAMES]
  for (const status of BUILTIN_NAMES) {
    for (const event of events) {
      expectCode(
        () => transition({ status, history: [] }, event, NOW),
        'BAD_TRANSITION',
        `event "${event}" on an order whose status is "${status}" must throw BAD_TRANSITION`
      )
    }
  }
})

test('rule: real transitions still work and only produce real statuses', () => {
  const expected = {
    pending: { pay: 'paid', cancel: 'cancelled' },
    paid: { ship: 'shipped', cancel: 'cancelled' },
    shipped: { deliver: 'delivered' },
    delivered: {},
    cancelled: {}
  }
  for (const status of STATUSES) {
    for (const event of ['pay', 'ship', 'deliver', 'cancel']) {
      const to = expected[status][event]
      if (to === undefined) {
        expectCode(() => transition({ status, history: [] }, event, NOW), 'BAD_TRANSITION', `${event} on a ${status} order must throw BAD_TRANSITION`)
      } else {
        const next = transition({ status, history: [] }, event, NOW)
        assert.equal(next.status, to, `${event} on a ${status} order must give ${to}`)
        assert.equal(typeof next.status, 'string', `status after ${event} on ${status} must be a string`)
        assert.deepEqual(next.history, [{ from: status, to, at: NOW }], `history after ${event} on ${status}`)
      }
    }
  }
})

test('rule: a SKU that is only a built-in object name is unknown everywhere', () => {
  const catalog = createCatalog([{ sku: 'A1', name: 'Apple', price: 100, category: 'fruit', taxable: false }])
  const inventory = createInventory({ A1: 5 })
  const cart = addItem(createCart(), 'A1', 1)
  const order = {
    status: 'paid',
    lines: [{ sku: 'A1', qty: 1, paid: 100 }],
    shipping: 0,
    total: 100,
    refunds: []
  }
  for (const sku of BUILTIN_NAMES) {
    expectCode(() => catalog.get(sku), 'UNKNOWN_SKU', `catalog.get("${sku}") must throw UNKNOWN_SKU`)
    assert.equal(inventory.available(sku, NOW), 0, `inventory.available("${sku}") must be 0 (no such stock)`)
    expectCode(
      () => inventory.reserve(`r-${sku}`, [{ sku, qty: 1 }], NOW),
      'OUT_OF_STOCK',
      `reserving unknown sku "${sku}" must throw OUT_OF_STOCK`
    )
    expectCode(() => setQty(cart, sku, 2), 'NOT_IN_CART', `setQty on "${sku}" that is not in the cart must throw NOT_IN_CART`)
    expectCode(
      () => refund(order, [{ sku, qty: 1 }], NOW),
      'UNKNOWN_SKU',
      `refunding "${sku}", which is not in the order, must throw UNKNOWN_SKU`
    )
  }
})

test('rule: checkout of a built-in-looking SKU fails and leaves no stock reserved', () => {
  const catalog = createCatalog([{ sku: 'A1', name: 'Apple', price: 100, category: 'fruit', taxable: false }])
  for (const sku of BUILTIN_NAMES) {
    const inventory = createInventory({ A1: 5 })
    const cart = { lines: [{ sku, qty: 1 }] }
    const code = codeOf(() =>
      checkout({ id: 'o1', cart, catalog, inventory, now: NOW, shipping: { weightGrams: 100 } })
    )
    assert.ok(
      code === 'UNKNOWN_SKU' || code === 'OUT_OF_STOCK',
      `checkout with unknown sku "${sku}" must be refused with UNKNOWN_SKU or OUT_OF_STOCK, got ${code}`
    )
    assert.equal(inventory.available('A1', NOW), 5, `a refused checkout of "${sku}" must leave A1 stock untouched`)
  }
})

test('rule: a reservation id that is only a built-in object name is gone, not found', () => {
  for (const id of BUILTIN_NAMES) {
    const inventory = createInventory({ A1: 5 })
    expectCode(() => inventory.commit(id, NOW), 'RESERVATION_GONE', `commit("${id}") with no such reservation must throw RESERVATION_GONE`)
    inventory.reserve(id, [{ sku: 'A1', qty: 2 }], NOW)
    assert.equal(inventory.available('A1', NOW), 3, `a reservation named "${id}" is a normal reservation holding 2 units`)
    expectCode(
      () => inventory.reserve(id, [{ sku: 'A1', qty: 1 }], NOW),
      'DUPLICATE_RESERVATION',
      `reusing the active reservation id "${id}" must throw DUPLICATE_RESERVATION`
    )
  }
})

test('rule: a SKU named like a built-in can still be a real product', () => {
  const sku = '__proto__'
  const catalog = createCatalog([{ sku, name: 'Odd', price: 250, category: 'odd', taxable: false }])
  assert.equal(catalog.get(sku).price, 250, 'a real product with sku "__proto__" must be found with its own price')
  expectCode(() => catalog.get('toString'), 'UNKNOWN_SKU', 'sku "toString" is still unknown next to a real "__proto__" product')
})

test('rule: a coupon code that is only a built-in object name has no hidden uses or matches', () => {
  const catalog = createCatalog([{ sku: 'A1', name: 'Apple', price: 1000, category: 'fruit', taxable: false }])
  const cart = addItem(createCart(), 'A1', 2)
  for (const code of BUILTIN_NAMES) {
    const coupon = { code, type: 'fixed', value: 100, maxUses: 1 }
    const result = applyCoupons(cart, catalog, [coupon], { now: NOW, uses: {} })
    assert.equal(result.discount, 100, `coupon "${code}" with no recorded uses and maxUses 1 must still apply`)
    assert.deepEqual(result.rejected, [], `coupon "${code}" with no recorded uses must not be rejected`)

    const skuCoupon = { code: 'X', type: 'percent', value: 50, sku: code }
    const noMatch = applyCoupons(cart, catalog, [skuCoupon], { now: NOW, uses: {} })
    assert.equal(noMatch.discount, 0, `coupon limited to unknown sku "${code}" must give no discount`)
    assert.deepEqual(noMatch.rejected, [{ code: 'X', reason: 'NO_MATCH' }], `coupon limited to unknown sku "${code}" must be NO_MATCH`)
  }
})
