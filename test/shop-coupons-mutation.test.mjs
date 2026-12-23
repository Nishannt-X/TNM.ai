import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addItem, createCart } from '../shop/cart.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { applyCoupons } from '../shop/coupons.mjs'

const catalog = createCatalog([
  { sku: 'A', name: 'Apple', price: 300, category: 'food', taxable: false },
  { sku: 'D', name: 'Dime', price: 100, category: 'misc', taxable: false },
  { sku: 'E', name: 'Euro', price: 100, category: 'misc', taxable: false },
  { sku: 'C', name: 'Cent', price: 100, category: 'misc', taxable: false },
  { sku: 'K', name: 'Kilo', price: 1000, category: 'bulk', taxable: false },
  { sku: 'Z', name: 'Zero', price: 0, category: 'free', taxable: false }
])

const cartOf = (...items) => items.reduce((cart, [sku, qty]) => addItem(cart, sku, qty), createCart())
const run = (cart, coupons, opts = { now: 100 }) => applyCoupons(cart, catalog, coupons, opts)

const PROTOTYPE_NAMES = [
  'toString',
  'constructor',
  '__proto__',
  'hasOwnProperty',
  'valueOf',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  '__defineGetter__',
  '__lookupGetter__'
]

test('a duplicate code is detected even when the first coupon was rejected', () => {
  const cart = cartOf(['C', 2])
  const result = run(cart, [
    { code: 'dup', type: 'fixed', value: 5, endsAt: 100 },
    { code: 'DUP', type: 'fixed', value: 5 },
    { code: 'Dup', type: 'fixed', value: 5 }
  ])
  assert.deepEqual(result.rejected, [
    { code: 'dup', reason: 'EXPIRED' },
    { code: 'DUP', reason: 'DUPLICATE' },
    { code: 'Dup', reason: 'DUPLICATE' }
  ])
  assert.deepEqual(result.applied, [])
  assert.equal(result.discount, 0)

  const noMatch = run(cart, [
    { code: 'x', type: 'percent', value: 10, category: 'food' },
    { code: 'X', type: 'percent', value: 10 }
  ])
  assert.deepEqual(noMatch.rejected, [
    { code: 'X', reason: 'DUPLICATE' },
    { code: 'x', reason: 'NO_MATCH' }
  ])
  assert.equal(noMatch.discount, 0)
})

test('a duplicate is rejected even when it has a different type', () => {
  const result = run(cartOf(['C', 2]), [
    { code: 'one', type: 'fixed', value: 5 },
    { code: 'ONE', type: 'percent', value: 50 }
  ])
  assert.deepEqual(result.applied, ['one'])
  assert.deepEqual(result.rejected, [{ code: 'ONE', reason: 'DUPLICATE' }])
  assert.equal(result.discount, 5)
})

test('coupon codes named like built-in object names are ordinary codes', () => {
  const cart = cartOf(['C', 2])
  for (const name of PROTOTYPE_NAMES) {
    const fresh = run(cart, [{ code: name, type: 'fixed', value: 5, maxUses: 1 }], { now: 100 })
    assert.deepEqual(fresh.applied, [name], name)
    assert.deepEqual(fresh.rejected, [], name)
    assert.equal(fresh.discount, 5, name)

    const emptyUses = run(cart, [{ code: name, type: 'fixed', value: 5, maxUses: 1 }], { now: 100, uses: {} })
    assert.deepEqual(emptyUses.applied, [name], name)

    const inherited = run(cart, [{ code: name, type: 'fixed', value: 5, maxUses: 1 }], {
      now: 100,
      uses: Object.create({ [name]: 7 })
    })
    assert.deepEqual(inherited.applied, [name], name)

    const used = run(cart, [{ code: name, type: 'fixed', value: 5, maxUses: 1 }], {
      now: 100,
      uses: JSON.parse(`{${JSON.stringify(name)}: 1}`)
    })
    assert.deepEqual(used.rejected, [{ code: name, reason: 'USED_UP' }], name)
    assert.equal(used.discount, 0, name)
  }
})

test('two different built-in looking codes are not duplicates of each other', () => {
  const result = run(cartOf(['K', 1]), [
    { code: 'constructor', type: 'fixed', value: 1 },
    { code: '__proto__', type: 'fixed', value: 2 },
    { code: 'toString', type: 'fixed', value: 4 },
    { code: 'valueOf', type: 'fixed', value: 8 }
  ])
  assert.deepEqual(result.applied, ['constructor', '__proto__', 'toString', 'valueOf'])
  assert.deepEqual(result.rejected, [])
  assert.equal(result.discount, 15)
})

test('coupon types named like built-in object names are bad coupons', () => {
  const cart = cartOf(['C', 2])
  for (const type of [...PROTOTYPE_NAMES, 'length', 'concat', 'includes', 'Fixed', ' fixed', 'bogo ', '']) {
    assert.throws(
      () => run(cart, [{ code: 'x', type, value: 5, sku: 'C' }]),
      { name: 'ShopError', code: 'BAD_COUPON' },
      `type ${JSON.stringify(type)}`
    )
  }
})

test('skus and categories named like built-in object names match nothing', () => {
  const cart = cartOf(['C', 4], ['K', 2])
  for (const name of PROTOTYPE_NAMES) {
    const result = run(cart, [
      { code: 'b', type: 'bogo', sku: name },
      { code: 'p', type: 'percent', value: 10, sku: name },
      { code: 'q', type: 'percent', value: 10, category: name },
      { code: 'f', type: 'fixed', value: 10, sku: name },
      { code: 'g', type: 'fixed', value: 10, category: name }
    ])
    assert.equal(result.discount, 0, name)
    assert.deepEqual(result.applied, [], name)
    assert.deepEqual(
      result.rejected,
      [
        { code: 'b', reason: 'NO_MATCH' },
        { code: 'p', reason: 'NO_MATCH' },
        { code: 'q', reason: 'NO_MATCH' },
        { code: 'f', reason: 'NO_MATCH' },
        { code: 'g', reason: 'NO_MATCH' }
      ],
      name
    )
  }
})

test('a cart sku that is unknown or named like a built-in is UNKNOWN_SKU', () => {
  for (const sku of ['nope', ...PROTOTYPE_NAMES]) {
    assert.throws(
      () => run({ lines: [{ sku, qty: 1 }] }, [{ code: 'f', type: 'fixed', value: 5 }]),
      { name: 'ShopError', code: 'UNKNOWN_SKU' },
      sku
    )
  }
})

test('bogo without a sku matches nothing', () => {
  const result = run(cartOf(['C', 4]), [{ code: 'b', type: 'bogo' }])
  assert.equal(result.discount, 0)
  assert.deepEqual(result.applied, [])
  assert.deepEqual(result.rejected, [{ code: 'b', reason: 'NO_MATCH' }])
})

test('bogo gives away every second unit up to the largest quantity', () => {
  assert.equal(run(cartOf(['C', 99]), [{ code: 'b', type: 'bogo', sku: 'C' }]).discount, 4900)
  assert.equal(run(cartOf(['C', 98]), [{ code: 'b', type: 'bogo', sku: 'C' }]).discount, 4900)
  assert.equal(run(cartOf(['C', 3]), [{ code: 'b', type: 'bogo', sku: 'C' }]).discount, 100)
})

test('bogo on a free product is NO_MATCH', () => {
  const result = run(cartOf(['Z', 4], ['C', 1]), [{ code: 'b', type: 'bogo', sku: 'Z' }])
  assert.equal(result.discount, 0)
  assert.deepEqual(result.rejected, [{ code: 'b', reason: 'NO_MATCH' }])
})

test('a coupon after everything is already free matches nothing, and discount never exceeds the subtotal', () => {
  const cart = cartOf(['A', 1], ['K', 1]) // 1300
  const result = run(cart, [
    { code: 'f', type: 'fixed', value: 50 },
    { code: 'p', type: 'percent', value: 100 },
    { code: 'g', type: 'fixed', value: 5000 }
  ])
  assert.equal(result.discount, 1300)
  assert.deepEqual(result.applied, ['p'])
  assert.deepEqual(result.rejected, [
    { code: 'f', reason: 'NO_MATCH' },
    { code: 'g', reason: 'NO_MATCH' }
  ])
})

test('a percent coupon only sees what is left on its own matching lines', () => {
  const cart = cartOf(['A', 1], ['K', 1]) // 300 and 1000
  const result = run(cart, [
    { code: 'k', type: 'percent', value: 100, sku: 'K' },
    { code: 'a', type: 'percent', value: 50, sku: 'A' },
    { code: 'k2', type: 'percent', value: 50, sku: 'K' }
  ])
  assert.equal(result.discount, 1000 + 150)
  assert.deepEqual(result.applied, ['k', 'a'])
  assert.deepEqual(result.rejected, [{ code: 'k2', reason: 'NO_MATCH' }])
})

test('percent rounding is exact for decimal values that float arithmetic gets wrong', () => {
  const pct = (sku, qty, value) => run(cartOf([sku, qty]), [{ code: 'p', type: 'percent', value }]).discount
  assert.equal(pct('K', 1, 0.15), 2) // 1.5
  assert.equal(pct('K', 1, 0.145), 1) // 1.45
  assert.equal(pct('K', 1, 0.1449999999999999), 1)
  assert.equal(pct('K', 1, 1.15), 12) // 11.5
  assert.equal(pct('K', 1, 1.1499999999999997), 11)
  assert.equal(pct('K', 1, 8.35), 84) // 83.5
  assert.equal(pct('K', 1, 8.349999999999998), 83)
  assert.equal(pct('K', 3, 0.0165), 0) // 0.495
  assert.equal(pct('K', 3, 0.0167), 1) // 0.501
  assert.equal(pct('K', 3, 0.01), 0) // 0.3
  assert.equal(pct('K', 5, 0.01), 1) // 0.5
  assert.equal(pct('K', 5, 0.009999999999999), 0)
  assert.equal(pct('K', 99, 100), 99000)
})

test('a fixed discount over equal lines gives leftover cents to the earliest lines', () => {
  const cart = cartOf(['D', 1], ['E', 1], ['C', 1])
  const after = (sku) =>
    run(cart, [
      { code: 'f1', type: 'fixed', value: 2 },
      { code: 'f2', type: 'fixed', value: 1000, sku }
    ]).discount
  assert.equal(after('D'), 2 + 99)
  assert.equal(after('E'), 2 + 99)
  assert.equal(after('C'), 2 + 100)
})

test('a fixed discount gives the leftover cent to the largest remainder, earliest on a tie', () => {
  // 2 cents over weights [100, 100, 300]: exact 0.4, 0.4, 1.2 -> floors 0, 0, 1; the last cent goes to the first line.
  const cart = cartOf(['D', 1], ['E', 1], ['A', 1])
  const after = (sku) =>
    run(cart, [
      { code: 'f1', type: 'fixed', value: 2 },
      { code: 'f2', type: 'fixed', value: 1000, sku }
    ]).discount
  assert.equal(after('D'), 2 + 99)
  assert.equal(after('E'), 2 + 100)
  assert.equal(after('A'), 2 + 299)
})

test('a percent discount is spread by exact weights over the matching lines only', () => {
  // 10% of 700 = 70 over [100, 100, 300, 200 (not matching)] is not used: only the misc lines match.
  const cart = cartOf(['D', 1], ['E', 1], ['K', 1])
  const result = run(cart, [
    { code: 'p', type: 'percent', value: 15, category: 'misc' }, // 30 over [100, 100] -> 15, 15
    { code: 'f', type: 'fixed', value: 1000, sku: 'K' }
  ])
  assert.equal(result.discount, 30 + 1000)
  const left = run(cart, [
    { code: 'p', type: 'percent', value: 15, category: 'misc' },
    { code: 'f', type: 'fixed', value: 1000, sku: 'D' }
  ])
  assert.equal(left.discount, 30 + 85)
})

test('the discount is exact for a subtotal over many lines', () => {
  const cart = cartOf(['A', 99], ['K', 99], ['D', 99], ['E', 99], ['C', 99]) // 99 * 1600
  const subtotal = 99 * 1600
  const result = run(cart, [
    { code: 'f', type: 'fixed', value: subtotal + 1 },
    { code: 'g', type: 'fixed', value: 1 }
  ])
  assert.equal(result.discount, subtotal)
  assert.deepEqual(result.applied, ['f'])
  assert.deepEqual(result.rejected, [{ code: 'g', reason: 'NO_MATCH' }])
  const min = run(cart, [{ code: 'm', type: 'fixed', value: 1, minSubtotal: subtotal }])
  assert.deepEqual(min.applied, ['m'])
  const over = run(cart, [{ code: 'm', type: 'fixed', value: 1, minSubtotal: subtotal + 1 }])
  assert.deepEqual(over.rejected, [{ code: 'm', reason: 'MIN_SUBTOTAL' }])
})

test('uses are matched to coupon codes case-insensitively, whichever side is upper case', () => {
  const coupons = [{ code: 'mixedCase', type: 'fixed', value: 5, maxUses: 2 }]
  for (const key of ['mixedCase', 'MIXEDCASE', 'mixedcase']) {
    const result = run(cartOf(['C', 2]), coupons, { now: 100, uses: { [key]: 2 } })
    assert.deepEqual(result.rejected, [{ code: 'mixedCase', reason: 'USED_UP' }], key)
  }
  const below = run(cartOf(['C', 2]), coupons, { now: 100, uses: { MIXEDCASE: 1 } })
  assert.deepEqual(below.applied, ['mixedCase'])
})

test('a coupon that is not valid never reaches the discount', () => {
  const cart = cartOf(['K', 2])
  const result = run(
    cart,
    [
      { code: 'b', type: 'bogo', sku: 'K', endsAt: 100 },
      { code: 'p', type: 'percent', value: 50, startsAt: 101 },
      { code: 'f', type: 'fixed', value: 500, minSubtotal: 2001 },
      { code: 'g', type: 'fixed', value: 500, maxUses: 1 }
    ],
    { now: 100, uses: { g: 1 } }
  )
  assert.equal(result.discount, 0)
  assert.deepEqual(result.applied, [])
  assert.deepEqual(result.rejected, [
    { code: 'b', reason: 'EXPIRED' },
    { code: 'p', reason: 'NOT_STARTED' },
    { code: 'f', reason: 'MIN_SUBTOTAL' },
    { code: 'g', reason: 'USED_UP' }
  ])
})
