import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addItem, createCart } from '../shop/cart.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { applyCoupons } from '../shop/coupons.mjs'

const catalog = createCatalog([
  { sku: 'A', name: 'Apple', price: 1000, category: 'food', taxable: false },
  { sku: 'B', name: 'Bread', price: 250, category: 'food', taxable: false },
  { sku: 'T', name: 'Toy', price: 500, category: 'toys', taxable: false },
  { sku: 'D', name: 'Dime', price: 100, category: 'misc', taxable: false },
  { sku: 'E', name: 'Euro', price: 100, category: 'misc', taxable: false },
  { sku: 'H', name: 'Half', price: 250, category: 'misc', taxable: false },
  { sku: 'Q', name: 'Quarter', price: 375, category: 'misc', taxable: false },
  { sku: 'C', name: 'Cent', price: 100, category: 'misc', taxable: false }
])

const cartOf = (...items) => items.reduce((cart, [sku, qty]) => addItem(cart, sku, qty), createCart())
const run = (cart, coupons, opts = { now: 100 }) => applyCoupons(cart, catalog, coupons, opts)

test('bogo: every second unit is free, an odd unit out is not', () => {
  assert.equal(run(cartOf(['A', 2]), [{ code: 'b', type: 'bogo', sku: 'A' }]).discount, 1000)
  assert.equal(run(cartOf(['A', 3]), [{ code: 'b', type: 'bogo', sku: 'A' }]).discount, 1000)
  assert.equal(run(cartOf(['A', 4]), [{ code: 'b', type: 'bogo', sku: 'A' }]).discount, 2000)
  assert.equal(run(cartOf(['A', 5]), [{ code: 'b', type: 'bogo', sku: 'A' }]).discount, 2000)
})

test('bogo: a single unit or a sku not in the cart is NO_MATCH', () => {
  const single = run(cartOf(['A', 1]), [{ code: 'b', type: 'bogo', sku: 'A' }])
  assert.equal(single.discount, 0)
  assert.deepEqual(single.applied, [])
  assert.deepEqual(single.rejected, [{ code: 'b', reason: 'NO_MATCH' }])
  const absent = run(cartOf(['A', 4]), [{ code: 'b', type: 'bogo', sku: 'T' }])
  assert.equal(absent.discount, 0)
  assert.deepEqual(absent.rejected, [{ code: 'b', reason: 'NO_MATCH' }])
})

test('bogo only touches its own sku', () => {
  const result = run(cartOf(['A', 2], ['B', 2], ['T', 2]), [{ code: 'b', type: 'bogo', sku: 'B' }])
  assert.equal(result.discount, 250)
  assert.deepEqual(result.applied, ['b'])
})

test('repeated bogo coupons keep working on what is left and run out', () => {
  const coupons = [
    { code: 'b1', type: 'bogo', sku: 'D' },
    { code: 'b2', type: 'bogo', sku: 'D' },
    { code: 'b3', type: 'bogo', sku: 'D' }
  ]
  const result = run(cartOf(['D', 2]), coupons)
  assert.equal(result.discount, 200)
  assert.deepEqual(result.applied, ['b1', 'b2'])
  assert.deepEqual(result.rejected, [{ code: 'b3', reason: 'NO_MATCH' }])
})

test('percent and fixed: sku and category filters select matching lines', () => {
  const cart = cartOf(['A', 3], ['B', 1], ['T', 2]) // 3000, 250, 1000
  const pct = (extra) => run(cart, [{ code: 'p', type: 'percent', value: 10, ...extra }])
  assert.equal(pct({}).discount, 425)
  assert.equal(pct({ sku: 'T' }).discount, 100)
  assert.equal(pct({ category: 'food' }).discount, 325)
  assert.equal(pct({ sku: 'A', category: 'food' }).discount, 300)
  const mismatched = pct({ sku: 'A', category: 'toys' })
  assert.equal(mismatched.discount, 0)
  assert.deepEqual(mismatched.rejected, [{ code: 'p', reason: 'NO_MATCH' }])
  assert.equal(pct({ sku: 'T', category: 'food' }).discount, 0)
  assert.equal(pct({ sku: 'ZZ' }).discount, 0)

  const fixed = (extra) => run(cart, [{ code: 'f', type: 'fixed', value: 5000, ...extra }])
  assert.equal(fixed({ sku: 'T' }).discount, 1000)
  assert.equal(fixed({ category: 'food' }).discount, 3250)
  assert.equal(fixed({ sku: 'B', category: 'food' }).discount, 250)
  assert.equal(fixed({ sku: 'B', category: 'toys' }).discount, 0)
})

test('fixed: capped at what is left, never above the subtotal', () => {
  const cart = cartOf(['A', 2], ['B', 1]) // 2250
  assert.equal(run(cart, [{ code: 'f', type: 'fixed', value: 2249 }]).discount, 2249)
  assert.equal(run(cart, [{ code: 'f', type: 'fixed', value: 2250 }]).discount, 2250)
  assert.equal(run(cart, [{ code: 'f', type: 'fixed', value: 2251 }]).discount, 2250)
  const twice = run(cart, [
    { code: 'f1', type: 'fixed', value: 2000 },
    { code: 'f2', type: 'fixed', value: 2000 },
    { code: 'f3', type: 'fixed', value: 2000 }
  ])
  assert.equal(twice.discount, 2250)
  assert.deepEqual(twice.applied, ['f1', 'f2'])
  assert.deepEqual(twice.rejected, [{ code: 'f3', reason: 'NO_MATCH' }])
})

test('fixed and percent with a zero value are NO_MATCH', () => {
  const cart = cartOf(['A', 2])
  const result = run(cart, [
    { code: 'f0', type: 'fixed', value: 0 },
    { code: 'p0', type: 'percent', value: 0 }
  ])
  assert.equal(result.discount, 0)
  assert.deepEqual(result.applied, [])
  assert.deepEqual(result.rejected, [
    { code: 'p0', reason: 'NO_MATCH' },
    { code: 'f0', reason: 'NO_MATCH' }
  ])
})

test('fixed value must be a non-negative safe integer', () => {
  const cart = cartOf(['A', 2])
  for (const value of [-1, 1.5, NaN, Infinity, undefined, '100', 2 ** 53]) {
    assert.throws(
      () => run(cart, [{ code: 'f', type: 'fixed', value }]),
      { code: 'BAD_AMOUNT' },
      `value ${String(value)}`
    )
  }
  assert.equal(run(cart, [{ code: 'f', type: 'fixed', value: 1 }]).discount, 1)
})

test('percent value must be from 0 to 100', () => {
  const cart = cartOf(['A', 2])
  assert.throws(() => run(cart, [{ code: 'p', type: 'percent', value: 100.5 }]), { code: 'BAD_AMOUNT' })
  assert.throws(() => run(cart, [{ code: 'p', type: 'percent', value: -1 }]), { code: 'BAD_AMOUNT' })
  assert.throws(() => run(cart, [{ code: 'p', type: 'percent', value: NaN }]), { code: 'BAD_AMOUNT' })
  assert.equal(run(cart, [{ code: 'p', type: 'percent', value: 100 }]).discount, 2000)
})

test('an unknown coupon type throws BAD_COUPON', () => {
  const cart = cartOf(['A', 2])
  assert.throws(() => run(cart, [{ code: 'x', type: 'free' }]), { code: 'BAD_COUPON' })
  assert.throws(() => run(cart, [{ code: 'x', type: 'PERCENT', value: 10 }]), { code: 'BAD_COUPON' })
  assert.throws(
    () => run(cart, [{ code: 'ok', type: 'fixed', value: 10 }, { code: 'x', type: undefined }]),
    { code: 'BAD_COUPON' }
  )
})

test('percent rounds exact half cents up and anything below down', () => {
  const pct = (sku, value) => run(cartOf([sku, 1]), [{ code: 'p', type: 'percent', value }]).discount
  assert.equal(pct('H', 64.6), 162) // 161.5
  assert.equal(pct('Q', 9.2), 35) // 34.5
  assert.equal(pct('C', 0.5), 1) // 0.5
  assert.equal(pct('C', 0.4999999999999999), 0)
  assert.equal(pct('C', 0.49), 0)
  assert.equal(pct('C', 1.5), 2) // 1.5
  assert.equal(pct('C', 2.5), 3) // 2.5
})

test('percent is rounded once on the whole matching amount', () => {
  // 3 lines of 100 at 0.5%: each line alone is 0.5 (rounds to 1), together 1.5 -> 2.
  const result = run(cartOf(['C', 1], ['D', 1], ['E', 1]), [{ code: 'p', type: 'percent', value: 0.5 }])
  assert.equal(result.discount, 2)
})

test('percent works on what bogo left, and fixed on what percent left', () => {
  const cart = cartOf(['A', 2], ['B', 1]) // 2250
  const result = run(cart, [
    { code: 'f', type: 'fixed', value: 100 },
    { code: 'p', type: 'percent', value: 10 },
    { code: 'b', type: 'bogo', sku: 'A' }
  ])
  // bogo 1000, percent of 1250 = 125, fixed 100
  assert.equal(result.discount, 1225)
  assert.deepEqual(result.applied, ['b', 'p', 'f'])
})

test('a discount is spread over the lines in proportion to what is left', () => {
  const cart = cartOf(['A', 2], ['B', 1]) // 2000, 250
  const base = [
    { code: 'b', type: 'bogo', sku: 'A' }, // A left 1000
    { code: 'p', type: 'percent', value: 10 } // 125 over [1000, 250] -> 100, 25
  ]
  const onA = run(cart, [...base, { code: 'fa', type: 'fixed', value: 5000, sku: 'A' }])
  assert.equal(onA.discount, 1000 + 125 + 900)
  const onB = run(cart, [...base, { code: 'fb', type: 'fixed', value: 5000, sku: 'B' }])
  assert.equal(onB.discount, 1000 + 125 + 225)
  const onAll = run(cart, [...base, { code: 'fc', type: 'fixed', value: 5000, category: 'food' }])
  assert.equal(onAll.discount, 2250)
})

test('a fixed discount is spread by weight, leftover cents to the earliest line', () => {
  const cart = cartOf(['D', 1], ['E', 1])
  const result = run(cart, [
    { code: 'f1', type: 'fixed', value: 1 },
    { code: 'f2', type: 'fixed', value: 1000, sku: 'D' }
  ])
  assert.equal(result.discount, 100) // D lost the cent: 99 left
  const later = run(cart, [
    { code: 'f1', type: 'fixed', value: 1 },
    { code: 'f2', type: 'fixed', value: 1000, sku: 'E' }
  ])
  assert.equal(later.discount, 101) // E kept 100
})

test('a fixed discount goes to the largest remainders', () => {
  // 1 cent over weights [100, 300]: exact shares 0.25 and 0.75 -> the cent goes to the second line.
  const cart = cartOf(['D', 1], ['A', 1])
  const catalog2 = createCatalog([
    { sku: 'D', name: 'Dime', price: 100, category: 'misc', taxable: false },
    { sku: 'A', name: 'Apple', price: 300, category: 'food', taxable: false }
  ])
  const coupons = [
    { code: 'f1', type: 'fixed', value: 1 },
    { code: 'f2', type: 'fixed', value: 1000, sku: 'D' }
  ]
  assert.equal(applyCoupons(cart, catalog2, coupons, { now: 100 }).discount, 101)
})

test('validity is judged on the subtotal before any discount', () => {
  const cart = cartOf(['A', 2], ['B', 1]) // 2250
  const result = run(cart, [
    { code: 'b', type: 'bogo', sku: 'A' },
    { code: 'p', type: 'percent', value: 10, minSubtotal: 2250 }
  ])
  assert.deepEqual(result.applied, ['b', 'p'])
  assert.equal(result.discount, 1125)
})

test('minSubtotal sums every line and counts quantities', () => {
  const cart = cartOf(['A', 2], ['B', 1], ['T', 2]) // 3250
  const ok = run(cart, [{ code: 'm', type: 'fixed', value: 10, minSubtotal: 3250 }])
  assert.deepEqual(ok.applied, ['m'])
  const no = run(cart, [{ code: 'm', type: 'fixed', value: 10, minSubtotal: 3251 }])
  assert.deepEqual(no.rejected, [{ code: 'm', reason: 'MIN_SUBTOTAL' }])
})

test('rejection reasons are checked in order', () => {
  const cart = cartOf(['A', 2])
  const reasons = (coupons, opts) => run(cart, coupons, opts).rejected.map((r) => r.reason)
  assert.deepEqual(
    reasons([{ code: 'a', type: 'fixed', value: 5 }, { code: 'A', type: 'fixed', value: 5, endsAt: 0 }]),
    ['DUPLICATE']
  )
  assert.deepEqual(reasons([{ code: 'a', type: 'fixed', value: 5, startsAt: 200, endsAt: 50 }]), ['NOT_STARTED'])
  assert.deepEqual(reasons([{ code: 'a', type: 'fixed', value: 5, endsAt: 100, minSubtotal: 99999 }]), ['EXPIRED'])
  assert.deepEqual(
    reasons([{ code: 'a', type: 'fixed', value: 5, minSubtotal: 99999, maxUses: 1 }], { now: 100, uses: { a: 1 } }),
    ['MIN_SUBTOTAL']
  )
  assert.deepEqual(reasons([{ code: 'a', type: 'percent', value: 5, category: 'toys', maxUses: 0 }]), ['USED_UP'])
})

test('missing bounds are open', () => {
  const cart = cartOf(['A', 2])
  const result = run(cart, [
    { code: 'a', type: 'fixed', value: 5, startsAt: 0 },
    { code: 'b', type: 'fixed', value: 5, endsAt: 1e15 },
    { code: 'c', type: 'fixed', value: 5, minSubtotal: 2000, maxUses: 1 }
  ])
  assert.deepEqual(result.applied, ['a', 'b', 'c'])
  assert.deepEqual(result.rejected, [])
  assert.equal(result.discount, 15)
})

test('validity rejections come before NO_MATCH rejections, each in input order', () => {
  const result = run(cartOf(['A', 2]), [
    { code: 'n1', type: 'percent', value: 10, category: 'toys' },
    { code: 'e1', type: 'fixed', value: 10, endsAt: 1 },
    { code: 'n2', type: 'bogo', sku: 'T' },
    { code: 'e2', type: 'fixed', value: 10, startsAt: 500 }
  ])
  assert.deepEqual(result.rejected, [
    { code: 'e1', reason: 'EXPIRED' },
    { code: 'e2', reason: 'NOT_STARTED' },
    { code: 'n2', reason: 'NO_MATCH' },
    { code: 'n1', reason: 'NO_MATCH' }
  ])
})

test('applied keeps the original code spelling and groups by type in order', () => {
  const result = run(cartOf(['A', 2]), [
    { code: 'f-1', type: 'fixed', value: 10 },
    { code: 'P-2', type: 'percent', value: 10 },
    { code: 'f-3', type: 'fixed', value: 10 },
    { code: 'p-4', type: 'percent', value: 10 },
    { code: 'B-5', type: 'bogo', sku: 'A' }
  ])
  assert.deepEqual(result.applied, ['B-5', 'P-2', 'p-4', 'f-1', 'f-3'])
})

test('codes are case-insensitive for duplicates and uses', () => {
  const result = run(
    cartOf(['A', 2]),
    [
      { code: 'Save', type: 'fixed', value: 10, maxUses: 2 },
      { code: 'SAVE', type: 'fixed', value: 10 },
      { code: 'other', type: 'fixed', value: 10, maxUses: 2 }
    ],
    { now: 100, uses: { SAVE: 2, Other: 1 } }
  )
  assert.deepEqual(result.rejected, [
    { code: 'Save', reason: 'USED_UP' },
    { code: 'SAVE', reason: 'DUPLICATE' }
  ])
  assert.deepEqual(result.applied, ['other'])
  assert.equal(result.discount, 10)
})

test('an empty cart matches nothing', () => {
  const result = run(createCart(), [{ code: 'f', type: 'fixed', value: 10 }])
  assert.equal(result.discount, 0)
  assert.deepEqual(result.rejected, [{ code: 'f', reason: 'NO_MATCH' }])
})

test('no coupons: nothing applied', () => {
  assert.deepEqual(run(cartOf(['A', 2]), []), { discount: 0, applied: [], rejected: [] })
})

test('applyCoupons does not mutate its arguments', () => {
  const cart = cartOf(['A', 2], ['B', 1])
  const coupons = [
    { code: 'b', type: 'bogo', sku: 'A' },
    { code: 'p', type: 'percent', value: 10 },
    { code: 'f', type: 'fixed', value: 100 }
  ]
  const uses = { b: 0 }
  const snapshot = JSON.stringify([cart, coupons, uses])
  const first = run(cart, coupons, { now: 100, uses })
  assert.equal(JSON.stringify([cart, coupons, uses]), snapshot)
  assert.deepEqual(run(cart, coupons, { now: 100, uses }), first)
})
