import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspect } from 'node:util'
import { ShopError } from '../shop/errors.mjs'
import { percentOf, allocate, format } from '../shop/money.mjs'
import { taxFor } from '../shop/tax.mjs'
import { quoteShipping } from '../shop/shipping.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { createInventory } from '../shop/inventory.mjs'
import { createCart, addItem, setQty } from '../shop/cart.mjs'
import { applyCoupons } from '../shop/coupons.mjs'
import { checkout, transition } from '../shop/orders.mjs'
import { refund } from '../shop/refunds.mjs'

// RULE: when the shop is handed something it cannot use (a missing, null, text, NaN,
// infinite, negative or otherwise wrong value where a number, object or list is needed),
// it refuses with a ShopError that has a code. It never crashes with a raw TypeError
// and never quietly prices, pays or reserves with the bad value.

// Values that are never a usable number, count, amount, weight, rate or time.
const NOT_NUMBERS = [
  undefined,
  null,
  NaN,
  Infinity,
  -Infinity,
  '12',
  '',
  'abc',
  true,
  false,
  {},
  [],
  () => 5,
  Symbol('x'),
  10n,
  new Number(5)
]
// Names (sku, event, status, coupon type) are put into error messages, so a Symbol is left out here.
const NAMES = NOT_NUMBERS.filter((value) => typeof value !== 'symbol')
const BUILTIN_NAMES = ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf']
const TOO_BIG = 2 ** 53

const show = (value) => {
  try {
    return inspect(value, { depth: 1, breakLength: Infinity })
  } catch {
    return typeof value
  }
}

function attempt(fn) {
  try {
    return { value: fn() }
  } catch (error) {
    return { error }
  }
}

function mustRefuse(label, fn) {
  const result = attempt(fn)
  assert.ok(
    'error' in result,
    `RULE BROKEN (invalid input must be refused): ${label} returned ${show(result.value)} instead of throwing a ShopError`
  )
  const { error } = result
  assert.ok(
    error instanceof ShopError,
    `RULE BROKEN (invalid input must throw ShopError, not a raw error): ${label} threw ${error?.name}: ${error?.message}`
  )
  assert.ok(
    typeof error.code === 'string' && error.code.length > 0,
    `RULE BROKEN (a ShopError must carry a code): ${label} threw a ShopError with code ${show(error.code)}`
  )
}

function refuseEach(name, values, build) {
  for (const value of values) mustRefuse(`${name} with ${show(value)}`, () => build(value))
}

const PRODUCT = { sku: 'A', name: 'Apple', price: 1000, category: 'fruit', taxable: true }
const freshShop = () => ({ catalog: createCatalog([PRODUCT]), inventory: createInventory({ A: 10 }) })
const cartOf = (qty = 2) => addItem(createCart(), 'A', qty)
const goodCheckout = (shop, over = {}) => ({
  id: 'o1',
  cart: cartOf(2),
  catalog: shop.catalog,
  inventory: shop.inventory,
  coupons: [],
  now: 1000,
  uses: {},
  taxRate: 0.1,
  shipping: { weightGrams: 500 },
  ...over
})

test('quoteShipping refuses a bad argument object, subtotal or weight, for every express and member combination', () => {
  for (const express of [false, true]) {
    for (const member of [false, true]) {
      const base = { subtotal: 1000, weightGrams: 500, express, member }
      const tag = `quoteShipping(express ${express}, member ${member})`
      refuseEach(`${tag} subtotal`, [...NOT_NUMBERS, -1, -0.5], (subtotal) => quoteShipping({ ...base, subtotal }))
      refuseEach(`${tag} weightGrams`, [...NOT_NUMBERS, 0, -0, -1, -1e-9], (weightGrams) =>
        quoteShipping({ ...base, weightGrams })
      )
      refuseEach(`${tag} whole argument`, [...NOT_NUMBERS, 5], (args) => quoteShipping(args))
      const { subtotal, ...noSubtotal } = base
      const { weightGrams, ...noWeight } = base
      assert.ok(subtotal === 1000 && weightGrams === 500)
      mustRefuse(`${tag} without a subtotal key`, () => quoteShipping(noSubtotal))
      mustRefuse(`${tag} without a weightGrams key`, () => quoteShipping(noWeight))
    }
  }
  mustRefuse('quoteShipping()', () => quoteShipping())
  mustRefuse('quoteShipping(null)', () => quoteShipping(null))
  assert.equal(quoteShipping({ subtotal: 1000, weightGrams: 500 }), 500, 'a valid standard quote must still be priced')
  assert.equal(quoteShipping({ subtotal: 0, weightGrams: 1500, express: true }), 1200, 'a valid express quote must still be priced')
  assert.equal(quoteShipping({ subtotal: 5000, weightGrams: 500 }), 0, 'a valid free-shipping quote must still be priced')
})

test('percentOf, allocate and format refuse values that are not whole cents, percents or weights', () => {
  const badCents = [...NOT_NUMBERS, -1, 0.5, TOO_BIG]
  refuseEach('percentOf cents', badCents, (cents) => percentOf(cents, 10))
  refuseEach('percentOf percent', [...NOT_NUMBERS, -1, -0.001, 100.001, 101], (percent) => percentOf(1000, percent))
  refuseEach('allocate cents', badCents, (cents) => allocate(cents, [1, 1]))
  refuseEach('allocate weights (whole value)', NOT_NUMBERS, (weights) => allocate(100, weights))
  refuseEach('allocate one bad weight after a good one', [...NOT_NUMBERS, -1], (w) => allocate(100, [1, w]))
  refuseEach('allocate one bad weight before a good one', [...NOT_NUMBERS, -1], (w) => allocate(100, [w, 1]))
  refuseEach('allocate all-zero weights', [[0], [0, 0], [0, 0, 0]], (weights) => allocate(100, weights))
  refuseEach('format cents', [...NOT_NUMBERS, 0.5, TOO_BIG, -TOO_BIG], (cents) => format(cents))
  assert.equal(percentOf(1000, 12.5), 125, 'a valid percentOf must still work')
  assert.deepEqual(allocate(100, [1, 1]), [50, 50], 'a valid allocate must still work')
  assert.equal(format(5), '$0.05', 'a valid format must still work')
})

test('taxFor refuses a bad rate and a bad line amount', () => {
  const good = { amount: 1000, taxable: true }
  refuseEach('taxFor rate', [...NOT_NUMBERS, -0.1, -1e-9, 1.0001, 2], (rate) => taxFor([good], rate))
  for (const taxable of [true, false]) {
    refuseEach(`taxFor line amount (taxable ${taxable})`, [...NOT_NUMBERS, -1, 0.5, TOO_BIG], (amount) =>
      taxFor([good, { amount, taxable }], 0.1)
    )
  }
  assert.equal(taxFor([good], 0.1), 100, 'a valid taxFor must still work')
})

test('catalog, inventory and cart refuse bad prices, skus, counts and quantities', () => {
  refuseEach('createCatalog price', [...NOT_NUMBERS, -1, 0.5, TOO_BIG], (price) => createCatalog([{ ...PRODUCT, price }]))
  refuseEach('createCatalog sku', [...NOT_NUMBERS.filter((v) => typeof v !== 'string'), ''], (sku) =>
    createCatalog([{ ...PRODUCT, sku }])
  )
  mustRefuse('createCatalog with a duplicate sku', () => createCatalog([PRODUCT, PRODUCT]))
  refuseEach('catalog.get of an unknown sku', NAMES, (sku) => createCatalog([PRODUCT]).get(sku))

  refuseEach('createInventory count', [...NOT_NUMBERS, -1, 0.5, TOO_BIG], (count) => createInventory({ A: count }))
  refuseEach('inventory.restock count', [...NOT_NUMBERS, -1, 0.5, TOO_BIG], (count) => createInventory().restock('A', count))
  const inventory = createInventory({ A: 10 })
  refuseEach('inventory.reserve qty', [...NOT_NUMBERS, 0, -1, 0.5, TOO_BIG], (qty) =>
    inventory.reserve('r1', [{ sku: 'A', qty }], 0)
  )
  assert.equal(inventory.available('A', 0), 10, 'a refused reservation must not hold any stock')

  refuseEach('addItem qty', [...NOT_NUMBERS, 0, -1, 0.5, 100], (qty) => addItem(createCart(), 'A', qty))
  mustRefuse('addItem merging past 99', () => addItem(addItem(createCart(), 'A', 60), 'A', 60))
  refuseEach('setQty qty', [...NOT_NUMBERS, -1, 0.5, 100], (qty) => setQty(cartOf(1), 'A', qty))
  refuseEach('setQty of a sku not in the cart', NAMES, (sku) => setQty(cartOf(1), sku, 1))
})

test('applyCoupons refuses a bad coupon type or value', () => {
  const { catalog } = freshShop()
  const apply = (coupon) => applyCoupons(cartOf(2), catalog, [{ code: 'C', ...coupon }], { now: 1000 })
  refuseEach('coupon type', [...NAMES, ...BUILTIN_NAMES], (type) => apply({ type, value: 10 }))
  refuseEach('percent coupon value', [...NOT_NUMBERS, -1, 101], (value) => apply({ type: 'percent', value }))
  refuseEach('fixed coupon value', [...NOT_NUMBERS, -1, 0.5, TOO_BIG], (value) => apply({ type: 'fixed', value }))
  assert.equal(apply({ type: 'percent', value: 10 }).discount, 200, 'a valid percent coupon must still work')
})

test('checkout refuses every unusable argument, and releases anything it reserved', () => {
  const run = (name, values, field) => {
    for (const value of values) {
      const shop = freshShop()
      mustRefuse(`checkout ${name} ${show(value)}`, () => checkout(goodCheckout(shop, { [field]: value })))
      assert.equal(shop.inventory.available('A', 0), 10, `checkout ${name} ${show(value)} left stock reserved after refusing`)
    }
  }
  for (const value of [...NOT_NUMBERS, 5]) {
    mustRefuse(`checkout whole argument ${show(value)}`, () => checkout(value))
  }
  mustRefuse('checkout()', () => checkout())
  run('now', NOT_NUMBERS, 'now')
  run('catalog', [...NOT_NUMBERS, { get: 5 }], 'catalog')
  run('inventory', [...NOT_NUMBERS, { reserve() {} }, { release() {} }], 'inventory')
  run(
    'cart',
    [...NOT_NUMBERS, { lines: [] }, { lines: null }, { lines: 'abc' }, { lines: [null] }, { lines: [5] }, { lines: ['A'] }],
    'cart'
  )
  run(
    'coupons',
    [...NOT_NUMBERS.filter((v) => v !== undefined && !Array.isArray(v)), [null], [5], ['x']],
    'coupons'
  )
  run('uses', [...NOT_NUMBERS.filter((v) => v !== undefined && typeof v !== 'object'), null, 5], 'uses')
  run('taxRate', [...NOT_NUMBERS.filter((v) => v !== undefined), -0.1, 1.5], 'taxRate')
  run('shipping', [...NOT_NUMBERS, 5, { weightGrams: 0 }, { weightGrams: -1 }, ...NOT_NUMBERS.map((weightGrams) => ({ weightGrams }))], 'shipping')
  run(
    'line qty',
    [...NOT_NUMBERS.filter((v) => typeof v !== 'symbol' && typeof v !== 'bigint'), 0, -1, 0.5, TOO_BIG].map((qty) => ({
      lines: [{ sku: 'A', qty }]
    })),
    'cart'
  )
  run('line sku', NAMES.map((sku) => ({ lines: [{ sku, qty: 1 }] })), 'cart')
  const shop = freshShop()
  const order = checkout(goodCheckout(shop))
  assert.equal(order.status, 'pending', 'a valid checkout must still work')
  assert.equal(shop.inventory.available('A', 0), 8, 'a valid checkout must still reserve its stock')
})

test('transition and refund refuse an unknown event, status, quantity or sku', () => {
  const shop = freshShop()
  const pending = checkout(goodCheckout(shop))
  const paid = transition(pending, 'pay', 2000)
  assert.equal(paid.status, 'paid', 'a valid transition must still work')

  refuseEach('transition event', [...NAMES, ...BUILTIN_NAMES, 'refund', 'PAY'], (event) =>
    transition(pending, event, 2000)
  )
  refuseEach('transition from an unknown status', [...NAMES, ...BUILTIN_NAMES], (status) =>
    transition({ ...pending, status }, 'pay', 2000)
  )
  for (const status of ['delivered', 'cancelled']) {
    refuseEach(`transition out of ${status}`, ['pay', 'ship', 'deliver', 'cancel'], (event) =>
      transition({ ...pending, status }, event, 2000)
    )
  }

  const items = [{ sku: 'A', qty: 1 }]
  refuseEach('refund order status', [...NAMES, ...BUILTIN_NAMES, 'pending', 'cancelled'], (status) =>
    refund({ ...paid, status }, items, 3000)
  )
  refuseEach('refund qty', [...NOT_NUMBERS, 0, -1, 0.5, 3, TOO_BIG], (qty) => refund(paid, [{ sku: 'A', qty }], 3000))
  refuseEach('refund sku', [...NAMES, ...BUILTIN_NAMES], (sku) => refund(paid, [{ sku, qty: 1 }], 3000))
  mustRefuse('refund of no items', () => refund(paid, [], 3000))
  assert.ok(refund(paid, items, 3000).amount > 0, 'a valid refund must still work')
})
