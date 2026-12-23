import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCatalog } from '../shop/catalog.mjs'
import { ShopError } from '../shop/errors.mjs'
import { applyCoupons } from '../shop/coupons.mjs'

const catalog = createCatalog([{ sku: 'A', name: 'Apple', price: 1000, category: 'food', taxable: false }])
const cart = { lines: [{ sku: 'A', qty: 4 }] }

const isShopError = (error) => error instanceof ShopError && typeof error.code === 'string' && error.code.length > 0

test('applyCoupons refuses a sparse coupons array with a ShopError', () => {
  assert.throws(() => applyCoupons({ lines: [{ sku: 'A', qty: 4 }] }, catalog, new Array(1), { now: 1 }), isShopError)
})

test('applyCoupons refuses a sparse cart.lines array with a ShopError, with or without bogo', () => {
  const bogo = [{ code: 'b', type: 'bogo', sku: 'A' }]
  assert.throws(() => applyCoupons({ lines: new Array(1) }, catalog, bogo, { now: 1 }), isShopError)
  assert.throws(() => applyCoupons({ lines: new Array(1) }, catalog, [], { now: 1 }), isShopError)
})

test('applyCoupons refuses a coupon whose code is missing or not a string', () => {
  const fixed = { type: 'fixed', value: 10 }
  for (const code of [undefined, null, 5, {}, []]) {
    assert.throws(() => applyCoupons(cart, catalog, [{ ...fixed, code }], { now: 1 }), isShopError)
  }
  assert.throws(() => applyCoupons(cart, catalog, [fixed], { now: 1 }), isShopError)
  assert.throws(() => applyCoupons(cart, catalog, [fixed, { ...fixed }], { now: 1 }), isShopError)
})

test('applyCoupons refuses a missing, NaN or text now when a coupon has a time window', () => {
  const windows = [{ startsAt: 50 }, { endsAt: 50 }, { startsAt: 50, endsAt: 60 }]
  for (const window of windows) {
    const coupon = { code: 'f', type: 'fixed', value: 10, ...window }
    for (const options of [{}, { now: undefined }, { now: NaN }, { now: 'abc' }, { now: null }, { now: Infinity }]) {
      assert.throws(() => applyCoupons(cart, catalog, [coupon], options), isShopError)
    }
    assert.throws(() => applyCoupons(cart, catalog, [coupon]), isShopError)
  }
})

test('applyCoupons still works without now when no coupon has a time window', () => {
  const coupon = { code: 'f', type: 'fixed', value: 10 }
  assert.equal(applyCoupons(cart, catalog, [coupon], {}).discount, 10)
})

test('applyCoupons refuses NaN, text or null coupon limits', () => {
  const base = { code: 'f', type: 'fixed', value: 10 }
  const bad = [
    { minSubtotal: NaN },
    { minSubtotal: 'abc' },
    { minSubtotal: null },
    { maxUses: 'x' },
    { maxUses: null },
    { maxUses: NaN },
    { startsAt: 'x' },
    { startsAt: null },
    { endsAt: 'x' },
    { endsAt: null },
    { endsAt: NaN }
  ]
  for (const limit of bad) {
    assert.throws(() => applyCoupons(cart, catalog, [{ ...base, ...limit }], { now: 100 }), isShopError, JSON.stringify(limit))
  }
})

test('applyCoupons refuses non-numeric uses counts', () => {
  const coupon = { code: 'f', type: 'fixed', value: 10, maxUses: 3 }
  for (const uses of [{ f: 'abc' }, [1], { f: null }, { f: NaN }, { f: -1 }, { f: 1.5 }]) {
    assert.throws(() => applyCoupons(cart, catalog, [coupon], { now: 100, uses }), isShopError)
  }
  assert.equal(applyCoupons(cart, catalog, [coupon], { now: 100, uses: { f: 2 } }).discount, 10)
  assert.equal(applyCoupons(cart, catalog, [coupon], { now: 100, uses: { f: 3 } }).rejected[0].reason, 'USED_UP')
})

test('applyCoupons refuses a cart line whose qty is not an integer from 1 to 99', () => {
  const fixed = [{ code: 'f', type: 'fixed', value: 10 }]
  for (const qty of ['4', NaN, -2, 0, 1.5, undefined, null, 100, Infinity]) {
    assert.throws(
      () => applyCoupons({ lines: [{ sku: 'A', qty }] }, catalog, fixed, {}),
      (error) => isShopError(error) && error.code === 'BAD_QTY',
      String(qty)
    )
  }
  assert.throws(() => applyCoupons({ lines: [{ sku: 'A' }] }, catalog, fixed, {}), isShopError)
  assert.equal(applyCoupons({ lines: [{ sku: 'A', qty: 99 }] }, catalog, fixed, {}).discount, 10)
})

test('valid limits and time windows still behave as before', () => {
  const base = { code: 'f', type: 'fixed', value: 10 }
  const run = (extra, now = 100) => applyCoupons(cart, catalog, [{ ...base, ...extra }], { now })
  assert.equal(run({ startsAt: 100 }).discount, 10)
  assert.equal(run({ startsAt: 101 }).rejected[0].reason, 'NOT_STARTED')
  assert.equal(run({ endsAt: 100 }).rejected[0].reason, 'EXPIRED')
  assert.equal(run({ minSubtotal: 4000 }).discount, 10)
  assert.equal(run({ minSubtotal: 4001 }).rejected[0].reason, 'MIN_SUBTOTAL')
  assert.equal(run({ maxUses: 0 }).rejected[0].reason, 'USED_UP')
})
