import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ShopError } from '../shop/errors.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { createCart, addItem, setQty, removeItem, subtotal } from '../shop/cart.mjs'
import { createInventory } from '../shop/inventory.mjs'
import { applyCoupons } from '../shop/coupons.mjs'
import { checkout, transition } from '../shop/orders.mjs'
import { refund } from '../shop/refunds.mjs'
import { createGiftCard, redeem } from '../shop/giftcards.mjs'
import { quoteShipping } from '../shop/shipping.mjs'
import { taxFor } from '../shop/tax.mjs'
import { pointsFor, tierFor, redeemPoints } from '../shop/loyalty.mjs'
import { percentOf, allocate, format } from '../shop/money.mjs'

// Rule: when the shop refuses a value it does not recognise (an unknown sku, a
// bad coupon type, a bad status or event, a bad id), it only looks at what kind
// of value it is. It never turns the value into text to build its message. So a
// Symbol, an object with no prototype, an object whose toString throws, or any
// other odd value gets the same coded ShopError as a plain wrong string, never a
// raw TypeError or a leaked "boom" from the caller's own toString.

const NOW = 1000
const PRODUCTS = [{ sku: 'A', name: 'Apple', price: 100, category: 'food', taxable: true }]

// Fresh odd values for every use. `log` records every attempt to convert one.
function oddValues(log) {
  const trap = (name) => () => {
    log.push(name)
    throw new Error(`boom from ${name}`)
  }
  const sneaky = (name) => {
    const say = () => {
      log.push(name)
      return 'A'
    }
    return { toString: say, valueOf: say, [Symbol.toPrimitive]: say }
  }
  return [
    ['a Symbol', Symbol('s')],
    ['a registered Symbol', Symbol.for('shop-contract')],
    ['a well-known Symbol', Symbol.iterator],
    ['an object with no prototype', Object.create(null)],
    ['an object whose toString throws', { toString: trap('toString') }],
    ['an object whose valueOf and toString throw', { valueOf: trap('valueOf'), toString: trap('toString') }],
    ['an object whose Symbol.toPrimitive throws', { [Symbol.toPrimitive]: trap('toPrimitive') }],
    ['an object that would print as a real sku', sneaky('sneaky')],
    ['an array whose toString throws', Object.assign([], { toString: trap('arrayToString') })],
    ['a boxed string of a real sku', new String('A')],
    ['a bigint', 10n],
    ['a function', () => 'A'],
    ['an array holding a real sku', ['A']],
    ['null', null],
    ['undefined', undefined],
    ['NaN', NaN],
    ['a number', 42],
    ['a boolean', true]
  ]
}

function describeOutcome(error) {
  if (error === undefined) return 'it returned normally'
  return `got ${error?.name ?? typeof error}${error?.code ? ` ${error.code}` : ' with no code'}`
}

// Runs `build(odd)()` for every odd value; each must throw a coded ShopError
// (the given code when one is given) and must never have converted the value.
// `isValid(odd)` marks the rare odd value that is a genuinely good input there (like 42 as a price).
function everyOddValueIsRefused(position, build, code, isValid = () => false) {
  const log = []
  for (const [label, odd] of oddValues(log)) {
    if (isValid(odd)) continue
    let caught
    try {
      build(odd)()
    } catch (error) {
      caught = error
    }
    const where = `${position} given ${label}`
    assert.ok(
      caught instanceof ShopError && typeof caught.code === 'string' && caught.code !== '',
      `rule broken: ${where} must be refused with a ShopError that has a code, but ${describeOutcome(caught)}`
    )
    if (code !== undefined) {
      assert.equal(caught.code, code, `rule broken: ${where} must be refused with code ${code}, got ${caught.code}`)
    }
    assert.deepEqual(log, [], `rule broken: ${where} was converted to text (${log.join(', ')}) instead of only being checked by type`)
  }
}

const isCents = (value) => Number.isSafeInteger(value) && value >= 0
const catalog = () => createCatalog(PRODUCTS)
const cartOf = (sku) => ({ lines: [{ sku, qty: 1 }] })
const paidOrder = (extra = {}) => ({
  id: 'o',
  status: 'paid',
  lines: [{ sku: 'A', qty: 1, paid: 100 }],
  shipping: 0,
  total: 100,
  refunds: [],
  ...extra
})

test('rule: a sku the catalog does not know is UNKNOWN_SKU whatever its type', () => {
  everyOddValueIsRefused('catalog.get(sku)', (odd) => () => catalog().get(odd), 'UNKNOWN_SKU')
})

test('rule: applyCoupons refuses an unknown cart sku with UNKNOWN_SKU whatever its type', () => {
  everyOddValueIsRefused(
    'applyCoupons with a catalog whose get returns undefined and a cart sku',
    (odd) => () => applyCoupons(cartOf(odd), { get: () => undefined }, [], { now: 1 }),
    'UNKNOWN_SKU'
  )
  for (const answer of [null, 0, 'A', true, Symbol('p')]) {
    everyOddValueIsRefused(
      `applyCoupons with a catalog whose get returns ${typeof answer} and a cart sku`,
      (odd) => () => applyCoupons(cartOf(odd), { get: () => answer }, [], { now: 1 }),
      'UNKNOWN_SKU'
    )
  }
  everyOddValueIsRefused(
    'applyCoupons with a real catalog and a cart sku',
    (odd) => () => applyCoupons(cartOf(odd), catalog(), [], { now: 1 }),
    'UNKNOWN_SKU'
  )
})

test('rule: applyCoupons refuses a coupon type that is not bogo, percent or fixed with BAD_COUPON whatever its type', () => {
  everyOddValueIsRefused(
    'applyCoupons with a coupon type',
    (odd) => () => applyCoupons(cartOf('A'), catalog(), [{ code: 'x', type: odd, value: 1 }], { now: 1 }),
    'BAD_COUPON'
  )
  everyOddValueIsRefused(
    'applyCoupons with a coupon code',
    (odd) => () => applyCoupons(cartOf('A'), catalog(), [{ code: odd, type: 'fixed', value: 1 }], { now: 1 }),
    'BAD_COUPON'
  )
  for (const type of ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'BOGO', ' percent']) {
    everyOddValueIsRefused(
      `applyCoupons with the coupon type "${type}" after an odd coupon`,
      (odd) => () =>
        applyCoupons(cartOf('A'), catalog(), [{ code: 'ok', type, value: 1 }, { code: 'y', type: odd, value: 1 }], { now: 1 }),
      'BAD_COUPON'
    )
  }
})

test('rule: an order event or status that does not fit is BAD_TRANSITION, and a refund status that does not fit is NOT_REFUNDABLE', () => {
  everyOddValueIsRefused('transition(order, event)', (odd) => () => transition({ status: 'pending', history: [] }, odd, NOW), 'BAD_TRANSITION')
  everyOddValueIsRefused('transition(order with status)', (odd) => () => transition({ status: odd, history: [] }, 'pay', NOW), 'BAD_TRANSITION')
  everyOddValueIsRefused(
    'transition(order with status and event)',
    (odd) => () => transition({ status: odd, history: [] }, odd, NOW),
    'BAD_TRANSITION'
  )
  everyOddValueIsRefused('refund(order with status)', (odd) => () => refund(paidOrder({ status: odd }), [{ sku: 'A', qty: 1 }], NOW), 'NOT_REFUNDABLE')
})

test('rule: a sku or id of the wrong type is refused with a coded ShopError by the cart and the stock book', () => {
  everyOddValueIsRefused('addItem(cart, sku, 1)', (odd) => () => addItem(createCart(), odd, 1))
  everyOddValueIsRefused('setQty(cart, sku, 1)', (odd) => () => setQty(addItem(createCart(), 'A', 1), odd, 1))
  everyOddValueIsRefused('removeItem(cart, sku)', (odd) => () => removeItem(createCart(), odd))
  everyOddValueIsRefused('subtotal(cart with a line sku)', (odd) => () => subtotal(cartOf(odd), catalog()))
  everyOddValueIsRefused('inventory.available(sku, now)', (odd) => () => createInventory({ A: 1 }).available(odd, NOW))
  everyOddValueIsRefused('inventory.reserve(id, items, now)', (odd) => () => createInventory({ A: 1 }).reserve(odd, [{ sku: 'A', qty: 1 }], NOW))
  everyOddValueIsRefused('inventory.reserve(id, an item sku, now)', (odd) => () => createInventory({ A: 1 }).reserve('r', [{ sku: odd, qty: 1 }], NOW))
  everyOddValueIsRefused('inventory.commit(id, now)', (odd) => () => createInventory({ A: 1 }).commit(odd, NOW))
  everyOddValueIsRefused('inventory.release(id)', (odd) => () => createInventory({ A: 1 }).release(odd))
  everyOddValueIsRefused('inventory.restock(sku, 1)', (odd) => () => createInventory({ A: 1 }).restock(odd, 1))
})

test('rule: checkout refuses an unknown cart sku and a bad id with a coded ShopError and holds no stock', () => {
  const inventory = createInventory({ A: 1 })
  const base = (extra) => ({ id: 'o', cart: cartOf('A'), catalog: catalog(), inventory, now: NOW, shipping: { weightGrams: 100 }, ...extra })
  everyOddValueIsRefused('checkout with a cart sku', (odd) => () => checkout(base({ cart: cartOf(odd) })), 'UNKNOWN_SKU')
  everyOddValueIsRefused('checkout with an id', (odd) => () => checkout(base({ id: odd })), 'BAD_ID')
  assert.equal(inventory.available('A', NOW), 1, 'rule broken: a refused checkout must not hold any stock')
})

test('rule: refunds refuse a sku of the wrong type, in the request or in the order, with a coded ShopError', () => {
  everyOddValueIsRefused('refund(order, [{ sku }])', (odd) => () => refund(paidOrder(), [{ sku: odd, qty: 1 }], NOW))
  everyOddValueIsRefused(
    'refund(order with a line sku)',
    (odd) => () => refund(paidOrder({ lines: [{ sku: odd, qty: 1, paid: 100 }] }), [{ sku: 'A', qty: 1 }], NOW)
  )
  everyOddValueIsRefused(
    'refund(order with an earlier refund item sku)',
    (odd) => () => refund(paidOrder({ refunds: [{ amount: 0, items: [{ sku: odd, qty: 0 }] }] }), [{ sku: 'A', qty: 1 }], NOW)
  )
})

test('rule: catalog products, gift cards, shipping, tax, loyalty and money refuse odd values with a coded ShopError', () => {
  everyOddValueIsRefused('createCatalog([{ sku }])', (odd) => () => createCatalog([{ ...PRODUCTS[0], sku: odd }]))
  everyOddValueIsRefused('createCatalog([{ name }])', (odd) => () => createCatalog([{ ...PRODUCTS[0], name: odd }]))
  everyOddValueIsRefused('createCatalog([{ price }])', (odd) => () => createCatalog([{ ...PRODUCTS[0], price: odd }]), undefined, isCents)
  everyOddValueIsRefused('createGiftCard({ code })', (odd) => () => createGiftCard({ code: odd, balance: 5 }), 'BAD_GIFT_CARD')
  everyOddValueIsRefused('redeem(card with a code)', (odd) => () => redeem({ code: odd, balance: 5, originalBalance: 5 }, 1, NOW), 'BAD_GIFT_CARD')
  everyOddValueIsRefused('quoteShipping({ weightGrams })', (odd) => () => quoteShipping({ subtotal: 100, weightGrams: odd }), undefined, isCents)
  everyOddValueIsRefused('quoteShipping({ subtotal })', (odd) => () => quoteShipping({ subtotal: odd, weightGrams: 100 }), undefined, isCents)
  everyOddValueIsRefused('taxFor(lines, rate)', (odd) => () => taxFor([{ amount: 100, taxable: true }], odd))
  everyOddValueIsRefused('taxFor([{ taxable }], rate)', (odd) => () => taxFor([{ amount: 100, taxable: odd }], 0.1), undefined, (v) => typeof v === 'boolean')
  everyOddValueIsRefused('taxFor([{ amount }], rate)', (odd) => () => taxFor([{ amount: odd, taxable: true }], 0.1), undefined, isCents)
  everyOddValueIsRefused('pointsFor({ subtotal })', (odd) => () => pointsFor({ subtotal: odd }), undefined, isCents)
  everyOddValueIsRefused('tierFor(points)', (odd) => () => tierFor(odd), undefined, isCents)
  everyOddValueIsRefused('redeemPoints(points, wanted)', (odd) => () => redeemPoints(odd, 100), undefined, isCents)
  everyOddValueIsRefused('redeemPoints(points, wanted)', (odd) => () => redeemPoints(500, odd), undefined, isCents)
  everyOddValueIsRefused('percentOf(cents, percent)', (odd) => () => percentOf(odd, 5), undefined, isCents)
  everyOddValueIsRefused('percentOf(cents, percent)', (odd) => () => percentOf(100, odd), undefined, isCents)
  everyOddValueIsRefused('allocate(cents, weights)', (odd) => () => allocate(odd, [1, 2]), undefined, isCents)
  everyOddValueIsRefused('allocate(cents, [weight])', (odd) => () => allocate(10, [1, odd]), undefined, isCents)
  everyOddValueIsRefused('format(cents)', (odd) => () => format(odd), undefined, isCents)
})
