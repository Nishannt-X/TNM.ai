import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ShopError } from '../shop/errors.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { addItem, setQty, removeItem, subtotal } from '../shop/cart.mjs'
import { createInventory } from '../shop/inventory.mjs'
import { applyCoupons } from '../shop/coupons.mjs'
import { taxFor } from '../shop/tax.mjs'
import { quoteShipping } from '../shop/shipping.mjs'
import { percentOf, allocate, format } from '../shop/money.mjs'
import { checkout, transition } from '../shop/orders.mjs'
import { refund } from '../shop/refunds.mjs'

// Rule: a value the shop cannot print or convert (a symbol, an object with no prototype,
// an object whose toString or valueOf throws, a bigint, a function) is handled like any
// other bad value. The shop either refuses it with a coded ShopError or ignores it; it never
// crashes with a raw TypeError or Error, for example while building an error message.

const HOSTILE = [
  ['symbol', () => Symbol('s')],
  ['well-known symbol', () => Symbol.iterator],
  ['object without prototype', () => Object.create(null)],
  [
    'object whose toString throws',
    () => ({
      toString() {
        throw new Error('toString exploded')
      }
    })
  ],
  [
    'object whose valueOf and toString throw',
    () => ({
      valueOf() {
        throw new Error('valueOf exploded')
      },
      toString() {
        throw new Error('toString exploded')
      }
    })
  ],
  [
    'object whose toPrimitive throws',
    () => ({
      [Symbol.toPrimitive]() {
        throw new Error('toPrimitive exploded')
      }
    })
  ],
  ['bigint', () => 10n],
  ['function', () => () => 'A']
]

const product = () => ({ sku: 'A', name: 'n', price: 100, category: 'x', taxable: true })
const catalog = () => createCatalog([product()])
const cart = () => ({ lines: [{ sku: 'A', qty: 1 }] })
const inventory = () => createInventory({ A: 5 })
const coupon = () => ({ code: 'C', type: 'percent', value: 10 })
const order = () => ({
  id: 'o1',
  status: 'paid',
  lines: [{ sku: 'A', qty: 2, paid: 200 }],
  shipping: 0,
  total: 200,
  createdAt: 1000,
  history: [],
  refunds: []
})
const checkoutArgs = () => ({ id: 'r1', cart: cart(), catalog: catalog(), inventory: inventory(), now: 1000 })

// A call that gets a hostile value must return normally or throw a ShopError with a code.
function check(label, run, hostileName) {
  try {
    run()
  } catch (error) {
    assert.ok(
      error instanceof ShopError,
      `${label} given a ${hostileName} crashed with a raw ${error && error.name}: ${error && error.message}; bad input must be refused with a coded ShopError`
    )
    assert.ok(
      typeof error.code === 'string' && error.code !== '',
      `${label} given a ${hostileName} threw a ShopError without a code`
    )
  }
}

// Each case builds one call with the hostile value h placed somewhere.
const CASES = [
  // catalog
  ['createCatalog(h)', (h) => createCatalog(h)],
  ['createCatalog([h])', (h) => createCatalog([h])],
  ['createCatalog sku', (h) => createCatalog([{ ...product(), sku: h }])],
  ['createCatalog name', (h) => createCatalog([{ ...product(), name: h }])],
  ['createCatalog price', (h) => createCatalog([{ ...product(), price: h }])],
  ['createCatalog category', (h) => createCatalog([{ ...product(), category: h }])],
  ['createCatalog duplicate sku', (h) => createCatalog([{ ...product(), name: h }, product()])],
  ['catalog.search(h)', (h) => catalog().search(h)],
  ['catalog.search text', (h) => catalog().search({ text: h })],
  ['catalog.search category', (h) => catalog().search({ category: h })],
  ['catalog.search maxPrice', (h) => catalog().search({ maxPrice: h })],
  // cart
  ['addItem cart', (h) => addItem(h, 'A', 1)],
  ['addItem cart line', (h) => addItem({ lines: [h] }, 'A', 1)],
  ['addItem cart line sku', (h) => addItem({ lines: [{ sku: h, qty: 1 }] }, 'A', 1)],
  ['addItem cart line qty', (h) => addItem({ lines: [{ sku: 'A', qty: h }] }, 'A', 1)],
  ['addItem sku', (h) => addItem(cart(), h, 1)],
  ['addItem qty', (h) => addItem(cart(), 'A', h)],
  ['setQty cart', (h) => setQty(h, 'A', 1)],
  ['setQty sku', (h) => setQty(cart(), h, 1)],
  ['setQty qty', (h) => setQty(cart(), 'A', h)],
  ['removeItem cart', (h) => removeItem(h, 'A')],
  ['removeItem sku', (h) => removeItem(cart(), h)],
  ['subtotal cart', (h) => subtotal(h, catalog())],
  ['subtotal cart lines', (h) => subtotal({ lines: h }, catalog())],
  ['subtotal cart line', (h) => subtotal({ lines: [h] }, catalog())],
  ['subtotal cart line sku', (h) => subtotal({ lines: [{ sku: h, qty: 1 }] }, catalog())],
  ['subtotal cart line qty', (h) => subtotal({ lines: [{ sku: 'A', qty: h }] }, catalog())],
  ['subtotal catalog', (h) => subtotal(cart(), h)],
  ['subtotal catalog price', (h) => subtotal(cart(), { get: () => ({ price: h }) })],
  ['subtotal catalog product', (h) => subtotal(cart(), { get: () => h })],
  // inventory
  ['createInventory(h)', (h) => createInventory(h)],
  ['createInventory count', (h) => createInventory({ A: h })],
  ['available sku', (h) => inventory().available(h, 1000)],
  ['available now', (h) => inventory().available('A', h)],
  ['reserve id', (h) => inventory().reserve(h, [{ sku: 'A', qty: 1 }], 1000)],
  ['reserve items', (h) => inventory().reserve('r', h, 1000)],
  ['reserve item', (h) => inventory().reserve('r', [h], 1000)],
  ['reserve item sku', (h) => inventory().reserve('r', [{ sku: h, qty: 1 }], 1000)],
  ['reserve item qty', (h) => inventory().reserve('r', [{ sku: 'A', qty: h }], 1000)],
  ['reserve now', (h) => inventory().reserve('r', [{ sku: 'A', qty: 1 }], h)],
  ['reserve ttl', (h) => inventory().reserve('r', [{ sku: 'A', qty: 1 }], 1000, h)],
  ['commit id', (h) => inventory().commit(h, 1000)],
  ['commit now', (h) => inventory().commit('r', h)],
  ['release id', (h) => inventory().release(h)],
  ['restock sku', (h) => inventory().restock(h, 1)],
  ['restock count', (h) => inventory().restock('A', h)],
  // coupons
  ['applyCoupons cart', (h) => applyCoupons(h, catalog(), [], {})],
  ['applyCoupons cart lines', (h) => applyCoupons({ lines: h }, catalog(), [], {})],
  ['applyCoupons cart line', (h) => applyCoupons({ lines: [h] }, catalog(), [], {})],
  ['applyCoupons cart line sku', (h) => applyCoupons({ lines: [{ sku: h, qty: 1 }] }, catalog(), [], {})],
  ['applyCoupons cart line qty', (h) => applyCoupons({ lines: [{ sku: 'A', qty: h }] }, catalog(), [], {})],
  ['applyCoupons catalog', (h) => applyCoupons(cart(), h, [], {})],
  ['applyCoupons coupons', (h) => applyCoupons(cart(), catalog(), h, {})],
  ['applyCoupons coupon', (h) => applyCoupons(cart(), catalog(), [h], {})],
  ['applyCoupons coupon code', (h) => applyCoupons(cart(), catalog(), [{ ...coupon(), code: h }], {})],
  ['applyCoupons coupon value', (h) => applyCoupons(cart(), catalog(), [{ ...coupon(), value: h }], {})],
  ['applyCoupons coupon sku', (h) => applyCoupons(cart(), catalog(), [{ ...coupon(), sku: h }], {})],
  ['applyCoupons coupon category', (h) => applyCoupons(cart(), catalog(), [{ ...coupon(), category: h }], {})],
  ['applyCoupons coupon minSubtotal', (h) => applyCoupons(cart(), catalog(), [{ ...coupon(), minSubtotal: h }], {})],
  ['applyCoupons coupon startsAt', (h) => applyCoupons(cart(), catalog(), [{ ...coupon(), startsAt: h }], { now: 5 })],
  ['applyCoupons coupon endsAt', (h) => applyCoupons(cart(), catalog(), [{ ...coupon(), endsAt: h }], { now: 5 })],
  ['applyCoupons coupon maxUses', (h) => applyCoupons(cart(), catalog(), [{ ...coupon(), maxUses: h }], {})],
  ['applyCoupons options', (h) => applyCoupons(cart(), catalog(), [], h)],
  ['applyCoupons now', (h) => applyCoupons(cart(), catalog(), [coupon()], { now: h })],
  ['applyCoupons uses', (h) => applyCoupons(cart(), catalog(), [coupon()], { uses: h })],
  ['applyCoupons uses count', (h) => applyCoupons(cart(), catalog(), [coupon()], { uses: { C: h } })],
  // tax
  ['taxFor lines', (h) => taxFor(h, 0.1)],
  ['taxFor line', (h) => taxFor([h], 0.1)],
  ['taxFor amount', (h) => taxFor([{ amount: h, taxable: true }], 0.1)],
  ['taxFor taxable', (h) => taxFor([{ amount: 1, taxable: h }], 0.1)],
  ['taxFor rate', (h) => taxFor([{ amount: 1, taxable: true }], h)],
  // shipping
  ['quoteShipping args', (h) => quoteShipping(h)],
  ['quoteShipping subtotal', (h) => quoteShipping({ subtotal: h, weightGrams: 100 })],
  ['quoteShipping weightGrams', (h) => quoteShipping({ subtotal: 100, weightGrams: h })],
  ['quoteShipping express', (h) => quoteShipping({ subtotal: 100, weightGrams: 100, express: h })],
  ['quoteShipping member', (h) => quoteShipping({ subtotal: 100, weightGrams: 100, member: h })],
  // money
  ['percentOf cents', (h) => percentOf(h, 10)],
  ['percentOf percent', (h) => percentOf(100, h)],
  ['allocate cents', (h) => allocate(h, [1, 1])],
  ['allocate weights', (h) => allocate(100, h)],
  ['allocate weight', (h) => allocate(100, [1, h])],
  ['format cents', (h) => format(h)],
  // orders
  ['checkout args', (h) => checkout(h)],
  ['checkout id', (h) => checkout({ ...checkoutArgs(), id: h })],
  ['checkout cart', (h) => checkout({ ...checkoutArgs(), cart: h })],
  ['checkout cart lines', (h) => checkout({ ...checkoutArgs(), cart: { lines: h } })],
  ['checkout cart line', (h) => checkout({ ...checkoutArgs(), cart: { lines: [h] } })],
  ['checkout cart line sku', (h) => checkout({ ...checkoutArgs(), cart: { lines: [{ sku: h, qty: 1 }] } })],
  ['checkout cart line qty', (h) => checkout({ ...checkoutArgs(), cart: { lines: [{ sku: 'A', qty: h }] } })],
  ['checkout catalog', (h) => checkout({ ...checkoutArgs(), catalog: h })],
  ['checkout inventory', (h) => checkout({ ...checkoutArgs(), inventory: h })],
  ['checkout coupons', (h) => checkout({ ...checkoutArgs(), coupons: h })],
  ['checkout coupon', (h) => checkout({ ...checkoutArgs(), coupons: [h] })],
  ['checkout uses', (h) => checkout({ ...checkoutArgs(), uses: h })],
  ['checkout now', (h) => checkout({ ...checkoutArgs(), now: h })],
  ['checkout taxRate', (h) => checkout({ ...checkoutArgs(), taxRate: h })],
  ['checkout shipping', (h) => checkout({ ...checkoutArgs(), shipping: h })],
  ['checkout shipping weightGrams', (h) => checkout({ ...checkoutArgs(), shipping: { weightGrams: h } })],
  ['transition order', (h) => transition(h, 'ship', 1000)],
  ['transition order status', (h) => transition({ ...order(), status: h }, 'ship', 1000)],
  ['transition order history', (h) => transition({ ...order(), history: h }, 'ship', 1000)],
  ['transition event', (h) => transition(order(), h, 1000)],
  ['transition now', (h) => transition(order(), 'ship', h)],
  // refunds
  ['refund order', (h) => refund(h, [{ sku: 'A', qty: 1 }], 2000)],
  ['refund order status', (h) => refund({ ...order(), status: h }, [{ sku: 'A', qty: 1 }], 2000)],
  ['refund order lines', (h) => refund({ ...order(), lines: h }, [{ sku: 'A', qty: 1 }], 2000)],
  ['refund order line', (h) => refund({ ...order(), lines: [h] }, [{ sku: 'A', qty: 1 }], 2000)],
  ['refund order line sku', (h) => refund({ ...order(), lines: [{ sku: h, qty: 2, paid: 200 }] }, [{ sku: 'A', qty: 1 }], 2000)],
  ['refund order line qty', (h) => refund({ ...order(), lines: [{ sku: 'A', qty: h, paid: 200 }] }, [{ sku: 'A', qty: 1 }], 2000)],
  ['refund order line paid', (h) => refund({ ...order(), lines: [{ sku: 'A', qty: 2, paid: h }] }, [{ sku: 'A', qty: 1 }], 2000)],
  ['refund order shipping', (h) => refund({ ...order(), shipping: h }, [{ sku: 'A', qty: 1 }], 2000)],
  ['refund order total', (h) => refund({ ...order(), total: h }, [{ sku: 'A', qty: 1 }], 2000)],
  ['refund order refunds', (h) => refund({ ...order(), refunds: h }, [{ sku: 'A', qty: 1 }], 2000)],
  ['refund order refund record', (h) => refund({ ...order(), refunds: [h] }, [{ sku: 'A', qty: 1 }], 2000)],
  ['refund order refund amount', (h) => refund({ ...order(), refunds: [{ amount: h, items: [] }] }, [{ sku: 'A', qty: 1 }], 2000)],
  ['refund order refund item', (h) => refund({ ...order(), refunds: [{ amount: 1, items: [h] }] }, [{ sku: 'A', qty: 1 }], 2000)],
  ['refund items', (h) => refund(order(), h, 2000)],
  ['refund item', (h) => refund(order(), [h], 2000)],
  ['refund item sku', (h) => refund(order(), [{ sku: h, qty: 1 }], 2000)],
  ['refund item qty', (h) => refund(order(), [{ sku: 'A', qty: h }], 2000)],
  ['refund now', (h) => refund(order(), [{ sku: 'A', qty: 1 }], h)]
]

test('every case is checked with every kind of unprintable value (sanity: the lists are not empty)', () => {
  assert.ok(HOSTILE.length >= 8, 'the list of unprintable values must not be shrunk')
  assert.ok(CASES.length >= 100, 'the list of calls must cover every shop module')
})

test('catalog.get refuses any unprintable sku with UNKNOWN_SKU, never a raw error', () => {
  for (const [name, make] of HOSTILE) {
    assert.throws(
      () => catalog().get(make()),
      (error) => {
        assert.ok(
          error instanceof ShopError,
          `catalog.get(${name}) crashed with a raw ${error && error.name}: ${error && error.message}; expected a ShopError`
        )
        assert.equal(error.code, 'UNKNOWN_SKU', `catalog.get(${name}) must be refused with UNKNOWN_SKU, got ${error.code}`)
        return true
      },
      `catalog.get(${name}) must throw`
    )
  }
})

test('catalog.get still returns the product for a real sku and refuses made-up strings', () => {
  assert.equal(catalog().get('A').price, 100, 'catalog.get("A") must return the product')
  for (const sku of ['', 'a', 'B', 'toString', '__proto__', 'constructor']) {
    assert.throws(
      () => catalog().get(sku),
      (error) => error instanceof ShopError && error.code === 'UNKNOWN_SKU',
      `catalog.get(${JSON.stringify(sku)}) must be refused with UNKNOWN_SKU`
    )
  }
})

test('a refused unprintable sku is never converted to text by the catalog', () => {
  let touched = false
  const spy = {
    toString() {
      touched = true
      return 'A'
    },
    valueOf() {
      touched = true
      return 'A'
    },
    [Symbol.toPrimitive]() {
      touched = true
      return 'A'
    }
  }
  assert.throws(() => catalog().get(spy), ShopError, 'catalog.get(object) must be refused with a ShopError')
  assert.equal(touched, false, 'catalog.get must not convert a non-string sku to text, and must not accept it as "A"')
})

test('no shop function crashes with a raw error on a symbol, a prototype-less object, a throwing object, a bigint or a function', () => {
  for (const [label, run] of CASES) {
    for (const [name, make] of HOSTILE) check(label, () => run(make()), name)
  }
})

test('error messages for a missing sku in a custom catalog never crash on an unprintable sku', () => {
  const empty = { get: () => undefined }
  for (const [name, make] of HOSTILE) {
    check('subtotal with a catalog that finds nothing', () => subtotal({ lines: [{ sku: 'A', qty: 1 }] }, empty), name)
  }
})
