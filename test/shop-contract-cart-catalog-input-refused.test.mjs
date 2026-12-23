import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspect } from 'node:util'
import { ShopError } from '../shop/errors.mjs'
import { createCart, addItem, setQty, removeItem, subtotal } from '../shop/cart.mjs'
import { createCatalog } from '../shop/catalog.mjs'

// RULE: the cart and the catalog never crash with a raw JavaScript error and never
// quietly accept a value they cannot use. A missing, null, text, NaN, infinite,
// negative, empty or otherwise wrong-kind cart, line, sku, quantity, catalog, product
// list, product, name or search argument is refused with a ShopError that has a code.
// A subtotal is the exact sum of cents: it is either that exact sum or a refusal, never
// a rounded, wrong or NaN number.

const show = (value) => {
  try {
    return inspect(value, { depth: 1, breakLength: Infinity })
  } catch {
    return typeof value
  }
}

// How a call ended: 'returned', 'shop-error:<code>' or 'raw:<name>'.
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
    `RULE BROKEN (unusable input must be refused with a ShopError that has a code): ${label} ended as ${result}`
  )
}

function mustNotCrash(label, fn) {
  const result = outcome(fn)
  assert.ok(
    result === 'returned' || result.startsWith('shop-error:'),
    `RULE BROKEN (no raw JavaScript error may escape): ${label} ended as ${result}`
  )
}

const JUNK = [null, undefined, 0, 1, -1, 1.5, NaN, Infinity, -Infinity, '', 'x', '2', true, false, [], [null], {}, () => 1, Symbol('s'), 10n]
const NOT_OBJECTS = [null, undefined, 0, 1, -1, NaN, Infinity, '', 'x', true, false, [], [{}], () => 1, Symbol('s'), 10n]
const BAD_QTYS = [undefined, null, 0, -0, -1, 100, 1000, 1.5, 0.1, NaN, Infinity, -Infinity, 2 ** 53, '1', '2', '', true, false, [], [1], {}, () => 1, 10n, Symbol('q')]
const GOOD_QTYS = [1, 2, 50, 98, 99]
const BAD_SKUS = [undefined, null, 0, 5, NaN, Infinity, '', true, false, [], ['A'], {}, { sku: 'A' }, () => 'A', 10n, Symbol('A')]
const UNKNOWN_NAMES = ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf', 'nope']

const PRODUCTS = [
  { sku: 'A', name: 'Apple', price: 1000, category: 'food', taxable: true },
  { sku: 'B', name: 'Bread', price: 333, category: 'food', taxable: false }
]
const catalog = createCatalog(PRODUCTS)
const goodCart = { lines: [{ sku: 'A', qty: 2 }, { sku: 'B', qty: 3 }] }

test('adding, changing or removing with a bad cart is refused with a ShopError', () => {
  const badCarts = [...NOT_OBJECTS, {}, { lines: undefined }, { lines: null }, { lines: 5 }, { lines: 'AB' }, { lines: {} }, { lines: { length: 0 } }, { lines: new Set() }]
  for (const cart of badCarts) {
    mustBeRefused(`addItem(cart = ${show(cart)}, 'A', 1)`, () => addItem(cart, 'A', 1))
    mustBeRefused(`setQty(cart = ${show(cart)}, 'A', 1)`, () => setQty(cart, 'A', 1))
    mustBeRefused(`setQty(cart = ${show(cart)}, 'A', 0)`, () => setQty(cart, 'A', 0))
    mustBeRefused(`removeItem(cart = ${show(cart)}, 'A')`, () => removeItem(cart, 'A'))
    mustBeRefused(`subtotal(cart = ${show(cart)}, catalog)`, () => subtotal(cart, catalog))
  }
})

test('a cart with a bad line anywhere in it is refused by every cart function', () => {
  const badLines = [null, undefined, 0, 5, NaN, 'A', true, [], [{ sku: 'A', qty: 1 }], () => 1, 10n, { qty: 1 }, { sku: null, qty: 1 }, { sku: '', qty: 1 }, { sku: 5, qty: 1 }]
  for (const bad of badLines) {
    for (const position of [0, 1, 2]) {
      const lines = [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 1 }]
      lines.splice(position, 0, bad)
      const cart = { lines }
      const where = `a cart line ${show(bad)} at position ${position}`
      mustBeRefused(`addItem with ${where}`, () => addItem(cart, 'C', 1))
      mustBeRefused(`setQty with ${where}`, () => setQty(cart, 'A', 2))
      mustBeRefused(`removeItem with ${where}`, () => removeItem(cart, 'A'))
      mustBeRefused(`subtotal with ${where}`, () => subtotal(cart, catalog))
    }
  }
})

test('a sku that is not a non-empty string is refused by every cart function', () => {
  const cart = addItem(createCart(), 'A', 1)
  for (const sku of BAD_SKUS) {
    mustBeRefused(`addItem(cart, sku = ${show(sku)}, 1)`, () => addItem(createCart(), sku, 1))
    mustBeRefused(`addItem(cart with A, sku = ${show(sku)}, 1)`, () => addItem(cart, sku, 1))
    mustBeRefused(`setQty(cart, sku = ${show(sku)}, 1)`, () => setQty(cart, sku, 1))
    mustBeRefused(`setQty(cart, sku = ${show(sku)}, 0)`, () => setQty(cart, sku, 0))
    mustBeRefused(`removeItem(cart, sku = ${show(sku)})`, () => removeItem(cart, sku))
    mustBeRefused(`subtotal of a line with sku ${show(sku)}`, () => subtotal({ lines: [{ sku, qty: 1 }] }, catalog))
  }
  mustBeRefused('addItem(cart) with no sku and no qty', () => addItem(createCart()))
  mustBeRefused('addItem() with nothing at all', () => addItem())
  mustBeRefused('setQty() with nothing at all', () => setQty())
  mustBeRefused('removeItem() with nothing at all', () => removeItem())
  mustBeRefused('subtotal() with nothing at all', () => subtotal())
})

test('a quantity that is not a whole number from 1 to 99 is refused, and a good one is kept as given', () => {
  for (const qty of BAD_QTYS) {
    mustBeRefused(`addItem(empty cart, 'A', qty = ${show(qty)})`, () => addItem(createCart(), 'A', qty))
    mustBeRefused(`addItem(cart with A, 'A', qty = ${show(qty)})`, () => addItem(addItem(createCart(), 'A', 1), 'A', qty))
    if (qty !== 0) {
      mustBeRefused(`setQty(cart with A, 'A', qty = ${show(qty)})`, () => setQty(addItem(createCart(), 'A', 1), 'A', qty))
    }
    mustBeRefused(`subtotal of a line with qty ${show(qty)} (it must not be priced)`, () =>
      subtotal({ lines: [{ sku: 'B', qty }] }, catalog)
    )
    mustBeRefused(`subtotal of a line with qty ${show(qty)} next to a good line`, () =>
      subtotal({ lines: [{ sku: 'A', qty: 1 }, { sku: 'B', qty }] }, catalog)
    )
  }
  for (const qty of GOOD_QTYS) {
    assert.deepEqual(addItem(createCart(), 'A', qty).lines, [{ sku: 'A', qty }], `addItem(empty cart, 'A', ${qty}) must add that exact quantity`)
    assert.equal(subtotal({ lines: [{ sku: 'B', qty }] }, catalog), 333 * qty, `subtotal of ${qty} x 333 must be exactly ${333 * qty}`)
  }
  const full = addItem(createCart(), 'A', 99)
  mustBeRefused('addItem pushing a line above 99', () => addItem(full, 'A', 1))
  mustBeRefused('subtotal of a line whose qty is already above 99', () => subtotal({ lines: [{ sku: 'A', qty: 100 }] }, catalog))
})

test('an existing line with a bad quantity is refused when more is added to it', () => {
  for (const qty of BAD_QTYS) {
    mustBeRefused(`addItem onto an existing line whose qty is ${show(qty)}`, () => addItem({ lines: [{ sku: 'A', qty }] }, 'A', 1))
  }
})

test('subtotal refuses a missing, null or wrong-kind catalog', () => {
  const badCatalogs = [...NOT_OBJECTS, {}, { get: null }, { get: 5 }, { get: 'get' }, { get: {} }]
  for (const bad of badCatalogs) {
    mustBeRefused(`subtotal(cart, catalog = ${show(bad)})`, () => subtotal(goodCart, bad))
    mustBeRefused(`subtotal(empty cart, catalog = ${show(bad)})`, () => subtotal({ lines: [] }, bad))
  }
})

test('subtotal refuses a sku the catalog does not know, including names of built-in objects', () => {
  for (const name of UNKNOWN_NAMES) {
    mustBeRefused(`subtotal of a line for the unknown sku ${name}`, () => subtotal({ lines: [{ sku: name, qty: 1 }] }, catalog))
    mustBeRefused(`catalog.get(${name})`, () => catalog.get(name))
    mustBeRefused(`addItem then subtotal for the unknown sku ${name}`, () => subtotal(addItem(createCart(), name, 1), catalog))
  }
  for (const junk of JUNK.filter((value) => typeof value !== 'symbol')) {
    mustNotCrash(`catalog.get(${show(junk)})`, () => catalog.get(junk))
  }
})

test('subtotal refuses a catalog whose product has no usable price', () => {
  const badPrices = [undefined, null, -1, 1.5, NaN, Infinity, 2 ** 53, '100', true, [], {}, 10n]
  for (const price of badPrices) {
    const fake = { get: () => ({ sku: 'A', name: 'Apple', price }) }
    mustBeRefused(`subtotal with a catalog answering price ${show(price)}`, () => subtotal({ lines: [{ sku: 'A', qty: 1 }] }, fake))
  }
  for (const product of [null, undefined, 5, 'A', [], () => 1]) {
    const fake = { get: () => product }
    mustBeRefused(`subtotal with a catalog answering ${show(product)} instead of a product`, () =>
      subtotal({ lines: [{ sku: 'A', qty: 1 }] }, fake)
    )
  }
})

test('createCatalog refuses a missing, null or wrong-kind product list', () => {
  for (const bad of [...NOT_OBJECTS.filter((value) => !Array.isArray(value) || value.length > 0), {}, { length: 1, 0: PRODUCTS[0] }, new Set(PRODUCTS), new Map()]) {
    mustBeRefused(`createCatalog(${show(bad)})`, () => createCatalog(bad))
  }
  mustBeRefused('createCatalog() with no argument', () => createCatalog())
})

test('createCatalog refuses every bad product, wherever it sits in the list', () => {
  const badProducts = [null, undefined, 0, 5, NaN, 'A', true, [], [PRODUCTS[0]], () => 1, 10n, Symbol('p'), {}]
  for (const bad of badProducts) {
    for (const position of [0, 1, 2]) {
      const list = [{ ...PRODUCTS[0] }, { ...PRODUCTS[1] }]
      list.splice(position, 0, bad)
      mustBeRefused(`createCatalog with the entry ${show(bad)} at position ${position}`, () => createCatalog(list))
    }
  }
})

test('createCatalog refuses a product with a bad sku, price or name, so search can never crash later', () => {
  const base = { sku: 'Z', name: 'Zebra', price: 100, category: 'toys', taxable: false }
  for (const sku of BAD_SKUS) {
    mustBeRefused(`createCatalog with sku ${show(sku)}`, () => createCatalog([{ ...base, sku }]))
  }
  for (const price of [undefined, null, -1, 1.5, NaN, Infinity, -Infinity, 2 ** 53, '100', '', true, [], {}, 10n]) {
    mustBeRefused(`createCatalog with price ${show(price)}`, () => createCatalog([{ ...base, price }]))
  }
  for (const name of [undefined, null, 0, 5, NaN, true, false, [], ['Zebra'], {}, () => 'x', 10n, Symbol('n')]) {
    mustBeRefused(`createCatalog with name ${show(name)}`, () => createCatalog([{ ...base, name }]))
  }
  const withoutName = { sku: 'Z', price: 100, category: 'toys', taxable: false }
  mustBeRefused('createCatalog with a product that has no name at all', () => createCatalog([withoutName]))
  mustBeRefused('createCatalog with a nameless product after a good one', () => createCatalog([PRODUCTS[0], withoutName]))
  mustBeRefused('createCatalog with the same sku twice', () => createCatalog([base, { ...base }]))
  assert.equal(createCatalog([{ ...base, name: '' }]).search({ text: '' }).length, 1, 'a product with an empty name is a real string and stays searchable')
})

test('search refuses a null or wrong-kind argument and never crashes on any value', () => {
  for (const bad of [null, 0, 1, -1, NaN, Infinity, '', 'x', true, false, [], [{ text: 'a' }], () => 1, Symbol('s'), 10n]) {
    mustBeRefused(`catalog.search(${show(bad)})`, () => catalog.search(bad))
  }
  for (const text of [null, 0, 1, NaN, true, false, [], ['a'], {}, () => 'a', 10n, Symbol('t')]) {
    mustBeRefused(`catalog.search({ text: ${show(text)} })`, () => catalog.search({ text }))
  }
  for (const maxPrice of [null, NaN, '100', '', true, false, [], [100], {}, () => 1, 10n, Symbol('m')]) {
    mustBeRefused(`catalog.search({ maxPrice: ${show(maxPrice)} })`, () => catalog.search({ maxPrice }))
  }
  for (const category of JUNK) {
    mustNotCrash(`catalog.search({ category: ${show(category)} })`, () => catalog.search({ category }))
  }
  assert.deepEqual(catalog.search().map((p) => p.sku), ['B', 'A'], 'search() with no argument lists every product, cheapest first')
  assert.deepEqual(catalog.search({}).map((p) => p.sku), ['B', 'A'], 'search({}) lists every product, cheapest first')
  assert.deepEqual(catalog.search({ text: 'APP' }).map((p) => p.sku), ['A'], 'search text matches names without regard to case')
  assert.deepEqual(catalog.search({ maxPrice: 333 }).map((p) => p.sku), ['B'], 'search maxPrice is inclusive')
})

test('subtotal is the exact sum of cents or a refusal, never a rounded or wrong number', () => {
  // A small deterministic generator (no Math.random) so every run checks the same cases.
  let seed = 123456789
  const next = (limit) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
    return seed % limit
  }
  const prices = [0, 1, 2, 3, 49, 50, 333, 999, 1000, 123456789, 2 ** 31, 2 ** 40 + 1, 2 ** 52 + 1, 2 ** 53 - 1, 2 ** 53 - 2, 3002399751580331]
  const limit = BigInt(Number.MAX_SAFE_INTEGER)
  let exactCases = 0
  let refusedCases = 0
  for (let round = 0; round < 400; round += 1) {
    const count = 1 + next(5)
    const products = []
    const lines = []
    let expected = 0n
    for (let i = 0; i < count; i += 1) {
      const sku = `S${i}`
      const price = prices[next(prices.length)]
      const qty = 1 + next(99)
      products.push({ sku, name: sku, price, category: 'x', taxable: false })
      lines.push({ sku, qty })
      expected += BigInt(price) * BigInt(qty)
    }
    const shop = createCatalog(products)
    const label = `lines ${JSON.stringify(lines)} priced ${JSON.stringify(products.map((p) => p.price))}`
    for (const ordered of [lines, [...lines].reverse()]) {
      const cart = { lines: ordered }
      if (expected > limit) {
        refusedCases += 1
        mustBeRefused(`subtotal of ${label} (exact total ${expected} is not a safe number of cents)`, () => subtotal(cart, shop))
      } else {
        exactCases += 1
        assert.equal(subtotal(cart, shop), Number(expected), `subtotal of ${label} must be exactly ${expected}, in any line order`)
      }
    }
  }
  assert.ok(exactCases > 50 && refusedCases > 50, `the generated cases must cover both exact sums (${exactCases}) and refused sums (${refusedCases})`)
})

test('subtotal never returns the inexact total of amounts beyond 2^53', () => {
  const big = createCatalog([
    { sku: 'A', name: 'Big', price: 9007199254740991, category: 'x', taxable: false },
    { sku: 'B', name: 'One', price: 1, category: 'x', taxable: false }
  ])
  const cases = [
    [{ sku: 'A', qty: 3 }, { sku: 'B', qty: 1 }],
    [{ sku: 'B', qty: 1 }, { sku: 'A', qty: 3 }],
    [{ sku: 'A', qty: 2 }],
    [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 1 }],
    [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 99 }]
  ]
  for (const lines of cases) {
    let exact = 0n
    for (const line of lines) exact += BigInt(line.sku === 'A' ? 9007199254740991 : 1) * BigInt(line.qty)
    if (exact > BigInt(Number.MAX_SAFE_INTEGER)) {
      mustBeRefused(`subtotal of ${JSON.stringify(lines)} (exact ${exact}) must be refused, not rounded`, () => subtotal({ lines }, big))
    } else {
      assert.equal(subtotal({ lines }, big), Number(exact), `subtotal of ${JSON.stringify(lines)} must be exactly ${exact}`)
    }
  }
  assert.equal(subtotal({ lines: [{ sku: 'A', qty: 1 }] }, big), 9007199254740991, 'the largest safe amount is still priced exactly')
})

test('good cart operations still work, return new carts and never change their arguments', () => {
  const frozen = Object.freeze({ lines: Object.freeze([Object.freeze({ sku: 'A', qty: 2 })]) })
  const added = addItem(frozen, 'A', 3)
  assert.deepEqual(added.lines, [{ sku: 'A', qty: 5 }], 'adding an existing sku merges the quantity')
  assert.deepEqual(addItem(frozen, 'B', 1).lines, [{ sku: 'A', qty: 2 }, { sku: 'B', qty: 1 }], 'adding a new sku appends a line')
  assert.deepEqual(setQty(frozen, 'A', 7).lines, [{ sku: 'A', qty: 7 }], 'setQty replaces the quantity')
  assert.deepEqual(setQty(frozen, 'A', 0).lines, [], 'setQty to 0 removes the line')
  assert.deepEqual(removeItem(frozen, 'A').lines, [], 'removeItem removes the line')
  assert.deepEqual(removeItem(frozen, 'B').lines, [{ sku: 'A', qty: 2 }], 'removing a sku that is not there changes nothing')
  assert.equal(subtotal(frozen, catalog), 2000, 'subtotal of 2 x 1000 is 2000')
  assert.equal(subtotal(createCart(), catalog), 0, 'subtotal of an empty cart is 0')
  assert.deepEqual(frozen, { lines: [{ sku: 'A', qty: 2 }] }, 'the cart passed in must not be changed')
  mustBeRefused('setQty for a sku that is not in the cart', () => setQty(frozen, 'B', 1))
  for (const name of UNKNOWN_NAMES) {
    assert.equal(
      subtotal(addItem(createCart(), name, 1), createCatalog([{ sku: name, name: 'odd', price: 7, category: 'x', taxable: false }])),
      7,
      `a product whose real sku is ${name} is still priced once it is in the catalog`
    )
  }
})
