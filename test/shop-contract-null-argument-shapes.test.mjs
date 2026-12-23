import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspect } from 'node:util'
import { ShopError } from '../shop/errors.mjs'
import { applyCoupons } from '../shop/coupons.mjs'
import { checkout } from '../shop/orders.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { createInventory } from '../shop/inventory.mjs'
import { quoteShipping } from '../shop/shipping.mjs'
import { allocate, percentOf } from '../shop/money.mjs'

// RULE: when a shop function is handed a bundle (an argument object, a list, or a
// list of entries), every layer of it is checked before it is used. A null, a missing
// layer, or a layer of the wrong kind (a number, text, a function ...) is refused with a
// ShopError that has a code. It is never allowed to surface as a raw TypeError such as
// "Cannot read properties of null" or "x is not iterable". A default like `= {}` only
// covers undefined, so null needs its own check, and so does every entry inside a list.

const show = (value) => {
  try {
    return inspect(value, { depth: 1, breakLength: Infinity })
  } catch {
    return typeof value
  }
}

// How a call ended: 'returned', 'shop-error:<code>' or 'raw:<error name>'.
function outcome(fn) {
  try {
    fn()
  } catch (error) {
    if (error instanceof ShopError && typeof error.code === 'string' && error.code !== '') {
      return `shop-error:${error.code}`
    }
    return `raw:${error?.name ?? typeof error}`
  }
  return 'returned'
}

function mustBeRefused(label, fn) {
  const result = outcome(fn)
  assert.ok(
    result.startsWith('shop-error:'),
    `RULE BROKEN (null or wrong-shape input must be refused with a ShopError that has a code): ${label} ended as ${result}`
  )
}

// Things that are never a usable object or list.
const NOT_OBJECTS = [null, 0, 1, -1, NaN, Infinity, '', 'x', true, false, 10n, Symbol('s'), () => 1]
// Things that are never a usable list (objects that are not arrays are included).
const NOT_LISTS = [...NOT_OBJECTS, {}, { length: 1, 0: {} }, new Map(), new Set()]
// Things that are never a usable list entry (object or function-less).
const NOT_ENTRIES = [null, undefined, 0, 1, NaN, '', 'x', 'A', true, false, 10n, () => 1]

const PRODUCTS = [
  { sku: 'A', name: 'Apple', price: 1000, category: 'food', taxable: true },
  { sku: 'B', name: 'Bread', price: 333, category: 'food', taxable: false }
]
const catalog = createCatalog(PRODUCTS)
const goodCart = { lines: [{ sku: 'A', qty: 2 }, { sku: 'B', qty: 3 }] }
const goodCoupon = { code: 'ten', type: 'percent', value: 10 }
const goodOptions = { now: 1000, uses: {} }

test('applyCoupons refuses a missing, null or wrong-kind cart, in every layer of it', () => {
  for (const cart of [undefined, ...NOT_OBJECTS, {}, { lines: undefined }, ...NOT_LISTS.map((lines) => ({ lines }))]) {
    mustBeRefused(`applyCoupons(cart = ${show(cart)}, catalog, [])`, () => applyCoupons(cart, catalog, [], goodOptions))
    mustBeRefused(`applyCoupons(cart = ${show(cart)}, catalog, [coupon])`, () =>
      applyCoupons(cart, catalog, [goodCoupon], goodOptions)
    )
  }
  for (const entry of NOT_ENTRIES) {
    for (const position of [0, 1, 2]) {
      const lines = [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 1 }]
      lines.splice(position, 0, entry)
      mustBeRefused(`applyCoupons with a cart line ${show(entry)} at position ${position} of the lines`, () =>
        applyCoupons({ lines }, catalog, [goodCoupon], goodOptions)
      )
    }
  }
})

test('applyCoupons refuses a missing, null or wrong-kind catalog', () => {
  const badCatalogs = [undefined, ...NOT_OBJECTS, {}, [], { get: null }, { get: 5 }, { get: 'get' }]
  for (const bad of badCatalogs) {
    mustBeRefused(`applyCoupons(cart, catalog = ${show(bad)}, [])`, () => applyCoupons(goodCart, bad, [], goodOptions))
    mustBeRefused(`applyCoupons(empty cart, catalog = ${show(bad)}, [])`, () => applyCoupons({ lines: [] }, bad, [], goodOptions))
  }
})

test('applyCoupons refuses a missing, null or wrong-kind list of coupons, and every bad entry in it', () => {
  for (const bad of [undefined, ...NOT_LISTS]) {
    mustBeRefused(`applyCoupons(cart, catalog, coupons = ${show(bad)})`, () => applyCoupons(goodCart, catalog, bad, goodOptions))
  }
  for (const entry of NOT_ENTRIES) {
    for (const position of [0, 1, 2]) {
      const coupons = [goodCoupon, { code: 'fix', type: 'fixed', value: 5 }]
      coupons.splice(position, 0, entry)
      mustBeRefused(`applyCoupons with a coupon entry ${show(entry)} at position ${position} of the coupons`, () =>
        applyCoupons(goodCart, catalog, coupons, goodOptions)
      )
    }
  }
  for (const entry of NOT_ENTRIES) {
    mustBeRefused(`applyCoupons with the only coupon entry ${show(entry)} on an empty cart`, () =>
      applyCoupons({ lines: [] }, catalog, [entry], goodOptions)
    )
  }
})

test('applyCoupons refuses null or wrong-kind options and uses, but still accepts them being left out', () => {
  for (const bad of NOT_OBJECTS) {
    mustBeRefused(`applyCoupons(cart, catalog, coupons, options = ${show(bad)})`, () =>
      applyCoupons(goodCart, catalog, [goodCoupon], bad)
    )
    mustBeRefused(`applyCoupons(cart, catalog, coupons, { now, uses: ${show(bad)} })`, () =>
      applyCoupons(goodCart, catalog, [goodCoupon], { now: 1000, uses: bad })
    )
  }
  const omitted = applyCoupons(goodCart, catalog, [goodCoupon], { now: 1000 })
  assert.equal(omitted.discount, 300, 'a percent coupon with options.uses left out must still apply (10% of 2000 + 999 = 300)')
  assert.deepEqual(omitted.applied, ['ten'], 'a coupon with options.uses left out must still be applied')
  const noOptions = applyCoupons({ lines: [] }, catalog, [])
  assert.equal(noOptions.discount, 0, 'applyCoupons with options left out must still work')
})

test('applyCoupons with every argument good still works, and a refusal does not change the arguments', () => {
  const cart = structuredClone(goodCart)
  const coupons = [goodCoupon, { code: 'fix', type: 'fixed', value: 50 }]
  const copy = structuredClone(coupons)
  const result = applyCoupons(cart, catalog, coupons, { now: 1000, uses: { TEN: 0 } })
  assert.deepEqual(result.applied, ['ten', 'fix'], 'both coupons are valid and must be applied in order percent then fixed')
  assert.equal(result.discount, 350, 'percent takes 300 of 2999 (rounded half up), then the fixed coupon takes 50')
  assert.deepEqual(cart, goodCart, 'applyCoupons must not change the cart')
  assert.deepEqual(coupons, copy, 'applyCoupons must not change the coupons')
  for (const bad of [null, undefined, 'x']) {
    const lines = structuredClone(goodCart.lines)
    outcome(() => applyCoupons({ lines }, catalog, [bad], goodOptions))
    assert.deepEqual(lines, goodCart.lines, `a refused applyCoupons call with coupon ${show(bad)} must not change the cart lines`)
  }
})

test('checkout, which hands its arguments on to applyCoupons, refuses the same bad layers and reserves nothing', () => {
  const build = (over) => ({
    id: 'o1',
    cart: goodCart,
    catalog,
    inventory: null,
    coupons: [goodCoupon],
    now: 1000,
    uses: {},
    taxRate: 0.1,
    shipping: { weightGrams: 500 },
    ...over
  })
  const run = (field, value) => {
    const inventory = createInventory({ A: 10, B: 10 })
    mustBeRefused(`checkout with ${field} = ${show(value)}`, () => checkout(build({ inventory, [field]: value })))
    assert.equal(inventory.available('A', 1000), 10, `checkout with ${field} = ${show(value)} left sku A reserved after refusing`)
    assert.equal(inventory.available('B', 1000), 10, `checkout with ${field} = ${show(value)} left sku B reserved after refusing`)
  }
  for (const value of [null, ...NOT_OBJECTS, {}, { lines: null }, { lines: 'x' }, { lines: [null] }, { lines: [5] }]) run('cart', value)
  for (const value of [null, ...NOT_OBJECTS, {}, { get: 5 }]) run('catalog', value)
  for (const value of [null, ...NOT_LISTS, [null], [undefined], [5], ['x']]) run('coupons', value)
  for (const value of [null, ...NOT_OBJECTS]) run('uses', value)
  for (const value of [undefined, null, ...NOT_OBJECTS, {}]) {
    mustBeRefused(`checkout(${show(value)}) as the whole argument`, () => checkout(value))
  }
  const inventory = createInventory({ A: 10, B: 10 })
  const order = checkout(build({ inventory }))
  assert.equal(order.status, 'pending', 'a checkout with every argument good must still work')
})

test('other functions that take an argument bundle refuse null and wrong-kind bundles with a ShopError', () => {
  for (const bad of [undefined, ...NOT_OBJECTS]) {
    mustBeRefused(`quoteShipping(${show(bad)})`, () => quoteShipping(bad))
  }
  for (const bad of [undefined, ...NOT_LISTS]) {
    mustBeRefused(`allocate(100, weights = ${show(bad)})`, () => allocate(100, bad))
  }
  for (const entry of NOT_ENTRIES.filter((value) => typeof value !== 'number' || !Number.isFinite(value))) {
    mustBeRefused(`allocate(100, [1, ${show(entry)}])`, () => allocate(100, [1, entry]))
    mustBeRefused(`allocate(100, [${show(entry)}, 1])`, () => allocate(100, [entry, 1]))
  }
  mustBeRefused('percentOf(null, 10)', () => percentOf(null, 10))
  mustBeRefused('percentOf(100, null)', () => percentOf(100, null))
  assert.equal(quoteShipping({ subtotal: 0, weightGrams: 1 }), 500, 'a good quoteShipping call must still be priced')
  assert.deepEqual(allocate(100, [1, 1]), [50, 50], 'a good allocate call must still work')
})
