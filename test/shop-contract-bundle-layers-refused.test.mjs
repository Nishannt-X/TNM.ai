import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspect } from 'node:util'
import { ShopError } from '../shop/errors.mjs'
import { taxFor } from '../shop/tax.mjs'
import { allocate } from '../shop/money.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { createInventory } from '../shop/inventory.mjs'
import { applyCoupons } from '../shop/coupons.mjs'
import { refund } from '../shop/refunds.mjs'

// RULE: when the shop is handed a bundle (a list, or the entries inside a list), every
// layer is checked before it is used. A list that is missing, null or of the wrong kind,
// an entry that is missing, null or of the wrong kind, and a flag inside an entry that is
// not really true or false, are all refused with a ShopError that has a code. They never
// surface as a raw TypeError ("lines is not iterable", "Cannot read properties of null"),
// and a flag such as taxable is never guessed from text or a number, or defaulted when
// it is missing, so the shop never quietly prices with a bad value.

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
    `RULE BROKEN (a null, missing or wrong-kind layer must be refused with a coded ShopError): ${label} ended as ${result}`
  )
}

// Things that are never a usable list.
const NOT_LISTS = [
  undefined,
  null,
  0,
  5,
  -1,
  NaN,
  Infinity,
  '',
  'abc',
  true,
  false,
  10n,
  Symbol('s'),
  () => [],
  {},
  { length: 1, 0: { amount: 1, taxable: true } },
  { lines: [] },
  new Map(),
  new Set([{ amount: 1, taxable: true }]),
  new Uint8Array(2)
]
// Things that are never a usable line entry.
const NOT_ENTRIES = [undefined, null, 0, 1, 100, NaN, Infinity, '', 'x', '100', true, false, 10n, Symbol('e'), () => 1]
// Things that are not a real true or false.
const NOT_BOOLEANS = [
  undefined,
  null,
  'no',
  'yes',
  'true',
  'false',
  '',
  0,
  1,
  -1,
  2,
  NaN,
  Infinity,
  [],
  [true],
  {},
  { valueOf: () => true },
  new Boolean(true),
  new Boolean(false),
  () => true,
  10n,
  Symbol('t')
]
const RATES = [0, 0.1, 0.0825, 0.5, 1]

test('taxFor refuses a missing, null or wrong-kind list of lines, whatever the rate', () => {
  for (const rate of RATES) {
    for (const lines of NOT_LISTS) {
      mustBeRefused(`taxFor(lines = ${show(lines)}, ${rate})`, () => taxFor(lines, rate))
    }
  }
  mustBeRefused('taxFor() with no arguments at all', () => taxFor())
  mustBeRefused('taxFor(undefined, undefined)', () => taxFor(undefined, undefined))
  mustBeRefused('taxFor(null, null)', () => taxFor(null, null))
})

test('taxFor refuses a missing, null or wrong-kind entry at any position in the lines', () => {
  const good = [
    { amount: 1000, taxable: true },
    { amount: 250, taxable: false },
    { amount: 333, taxable: true }
  ]
  for (const rate of RATES) {
    for (const entry of NOT_ENTRIES) {
      mustBeRefused(`taxFor([${show(entry)}], ${rate})`, () => taxFor([entry], rate))
      for (let position = 0; position <= good.length; position += 1) {
        const lines = good.slice()
        lines.splice(position, 0, entry)
        mustBeRefused(`taxFor with the entry ${show(entry)} at position ${position} of ${lines.length} lines (rate ${rate})`, () =>
          taxFor(lines, rate)
        )
      }
    }
  }
  const holes = [{ amount: 1, taxable: true }, , { amount: 2, taxable: true }]
  mustBeRefused('taxFor with a hole (an empty slot) in the middle of the lines', () => taxFor(holes, 0.1))
  mustBeRefused('taxFor with a list that is only holes', () => taxFor(new Array(3), 0.1))
})

test('taxFor refuses a taxable flag that is missing or is not really true or false, on any line', () => {
  for (const rate of RATES) {
    for (const taxable of NOT_BOOLEANS) {
      mustBeRefused(`taxFor([{ amount: 100, taxable: ${show(taxable)} }], ${rate})`, () =>
        taxFor([{ amount: 100, taxable }], rate)
      )
      // Even a zero-amount line, or a line after good ones, must be checked.
      mustBeRefused(`taxFor with a zero-amount line whose taxable is ${show(taxable)} (rate ${rate})`, () =>
        taxFor([{ amount: 0, taxable }], rate)
      )
      mustBeRefused(`taxFor with a last line whose taxable is ${show(taxable)} (rate ${rate})`, () =>
        taxFor([{ amount: 100, taxable: true }, { amount: 50, taxable: false }, { amount: 100, taxable }], rate)
      )
      mustBeRefused(`taxFor with a first line whose taxable is ${show(taxable)} (rate ${rate})`, () =>
        taxFor([{ amount: 100, taxable }, { amount: 100, taxable: true }], rate)
      )
    }
    for (const amount of [0, 1, 100, 99999]) {
      mustBeRefused(`taxFor([{ amount: ${amount} }], ${rate}) with the taxable flag missing`, () => taxFor([{ amount }], rate))
    }
    mustBeRefused(`taxFor([{}], ${rate})`, () => taxFor([{}], rate))
    mustBeRefused(`taxFor([[]], ${rate})`, () => taxFor([[]], rate))
  }
})

test('taxFor refuses a missing or wrong-kind amount whether or not the line is taxable', () => {
  const badAmounts = [undefined, null, NaN, Infinity, -Infinity, -1, 0.5, 2 ** 53, '100', '', true, [], {}, 10n, new Number(5)]
  for (const taxable of [true, false]) {
    for (const amount of badAmounts) {
      mustBeRefused(`taxFor([{ amount: ${show(amount)}, taxable: ${taxable} }], 0.1)`, () => taxFor([{ amount, taxable }], 0.1))
    }
    mustBeRefused(`taxFor([{ taxable: ${taxable} }], 0.1) with no amount key`, () => taxFor([{ taxable }], 0.1))
  }
})

test('a refused taxFor call changes nothing, and good lines are still priced exactly', () => {
  const bad = [{ amount: 100, taxable: true }, { amount: 100, taxable: 'no' }]
  const copy = structuredClone(bad)
  mustBeRefused('taxFor with a text taxable flag on the second line', () => taxFor(bad, 0.5))
  assert.deepEqual(bad, copy, 'a refused taxFor call must not change the lines it was given')

  assert.equal(taxFor([], 0.1), 0, 'an empty list of lines is valid and owes no tax')
  assert.equal(taxFor([{ amount: 100, taxable: false }], 0.5), 0, 'a line with taxable false owes no tax')
  assert.equal(taxFor([{ amount: 100, taxable: true }], 0.5), 50, 'a line with taxable true is taxed')
  assert.equal(taxFor([{ amount: 5, taxable: true }], 0.1), 1, 'half a cent of tax (0.5) rounds up to 1')
  assert.equal(taxFor([{ amount: 4, taxable: true }], 0.1), 0, 'below half a cent of tax (0.4) rounds down')
  assert.equal(
    taxFor([{ amount: 1, taxable: true }, { amount: 2, taxable: true }, { amount: 2, taxable: true }], 0.1),
    1,
    'the taxable amounts are added first and rounded once (5 * 0.1 = 0.5 rounds up to 1)'
  )
  assert.equal(
    taxFor([{ amount: 1, taxable: true }, { amount: 99, taxable: false }, { amount: 99, taxable: true }], 1),
    100,
    'only the taxable amounts are summed'
  )
})

test('other functions that take a list refuse a missing, null or wrong-kind list and entries with a ShopError', () => {
  const catalog = createCatalog([{ sku: 'A', name: 'Apple', price: 1000, category: 'food', taxable: true }])
  const cart = { lines: [{ sku: 'A', qty: 1 }] }

  for (const bad of NOT_LISTS) {
    mustBeRefused(`createCatalog(${show(bad)})`, () => createCatalog(bad))
    mustBeRefused(`allocate(100, ${show(bad)})`, () => allocate(100, bad))
    mustBeRefused(`createInventory().reserve('r', ${show(bad)}, 0)`, () => createInventory({ A: 5 }).reserve('r', bad, 0))
    mustBeRefused(`applyCoupons(cart, catalog, ${show(bad)})`, () => applyCoupons(cart, catalog, bad, { now: 0 }))
    mustBeRefused(`applyCoupons({ lines: ${show(bad)} }, catalog, [])`, () => applyCoupons({ lines: bad }, catalog, [], { now: 0 }))
  }
  for (const entry of NOT_ENTRIES) {
    mustBeRefused(`createCatalog([${show(entry)}])`, () => createCatalog([entry]))
    mustBeRefused(`createInventory().reserve('r', [${show(entry)}], 0)`, () => createInventory({ A: 5 }).reserve('r', [entry], 0))
    mustBeRefused(`applyCoupons({ lines: [${show(entry)}] }, catalog, [])`, () =>
      applyCoupons({ lines: [entry] }, catalog, [], { now: 0 })
    )
    mustBeRefused(`applyCoupons(cart, catalog, [${show(entry)}])`, () => applyCoupons(cart, catalog, [entry], { now: 0 }))
  }

  // A refused reservation must not hold stock.
  const inventory = createInventory({ A: 5 })
  for (const bad of [null, undefined, 'x', {}, [null], [undefined], [5]]) {
    outcome(() => inventory.reserve('r', bad, 0))
  }
  assert.equal(inventory.available('A', 0), 5, 'a refused reserve call must not hold any stock')
})

test('refund refuses a missing, null or wrong-kind list of items and wrong-kind entries with a ShopError', () => {
  const paidOrder = {
    id: 'o1',
    status: 'paid',
    lines: [{ sku: 'A', qty: 2, paid: 2000 }],
    subtotal: 2000,
    discount: 0,
    tax: 0,
    shipping: 0,
    total: 2000,
    createdAt: 0,
    history: []
  }
  assert.equal(refund(paidOrder, [{ sku: 'A', qty: 1 }], 1).amount, 1000, 'a good refund of one unit must still work')
  for (const bad of NOT_LISTS) {
    mustBeRefused(`refund(order, ${show(bad)}, 1)`, () => refund(paidOrder, bad, 1))
  }
  for (const entry of NOT_ENTRIES) {
    mustBeRefused(`refund(order, [${show(entry)}], 1)`, () => refund(paidOrder, [entry], 1))
  }
})
