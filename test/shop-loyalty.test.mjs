import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ShopError } from '../shop/errors.mjs'
import { pointsFor, tierFor, redeemPoints } from '../shop/loyalty.mjs'

function codeOf(fn) {
  try {
    fn()
  } catch (error) {
    assert.ok(error instanceof ShopError, `not a ShopError: ${error}`)
    return error.code
  }
  return undefined
}

test('pointsFor gives 1 point per whole dollar of subtotal', () => {
  assert.equal(pointsFor({ subtotal: 10000, discount: 0 }), 100)
  assert.equal(pointsFor({ subtotal: 100, discount: 0 }), 1)
  assert.equal(pointsFor({ subtotal: 12345 }), 123)
})

test('pointsFor drops the part of a dollar: 99 cents is 0, 100 is 1, 199 is 1, 200 is 2', () => {
  assert.equal(pointsFor({ subtotal: 0, discount: 0 }), 0)
  assert.equal(pointsFor({ subtotal: 99, discount: 0 }), 0)
  assert.equal(pointsFor({ subtotal: 100, discount: 0 }), 1)
  assert.equal(pointsFor({ subtotal: 199, discount: 0 }), 1)
  assert.equal(pointsFor({ subtotal: 200, discount: 0 }), 2)
})

test('pointsFor counts subtotal minus discount, not the subtotal alone', () => {
  assert.equal(pointsFor({ subtotal: 5000, discount: 1000 }), 40)
  assert.equal(pointsFor({ subtotal: 5000, discount: 4901 }), 0)
  assert.equal(pointsFor({ subtotal: 5000, discount: 4900 }), 1)
  assert.equal(pointsFor({ subtotal: 5000, discount: 5000 }), 0)
  assert.equal(pointsFor({ subtotal: 5099, discount: 99 }), 50)
  assert.equal(pointsFor({ subtotal: 5099, discount: 100 }), 49)
})

test('pointsFor doubles for members and not for non-members', () => {
  assert.equal(pointsFor({ subtotal: 10000, discount: 0, member: true }), 200)
  assert.equal(pointsFor({ subtotal: 10000, discount: 0, member: false }), 100)
  assert.equal(pointsFor({ subtotal: 10000, discount: 0 }), 100)
  assert.equal(pointsFor({ subtotal: 5099, discount: 100, member: true }), 98)
  assert.equal(pointsFor({ subtotal: 199, member: true }), 2)
  assert.equal(pointsFor({ subtotal: 99, member: true }), 0)
})

test('pointsFor is exact for large amounts and does not mutate the order', () => {
  assert.equal(pointsFor({ subtotal: Number.MAX_SAFE_INTEGER, discount: 0 }), 90071992547409)
  const order = Object.freeze({ subtotal: 1000, discount: 100, member: true })
  assert.equal(pointsFor(order), 18)
})

test('pointsFor refuses bad orders with a ShopError code', () => {
  for (const order of [null, undefined, 5, 'x']) {
    assert.equal(codeOf(() => pointsFor(order)), 'BAD_ORDER', String(order))
  }
  for (const subtotal of [undefined, null, '100', -1, 1.5, NaN, Infinity, 2 ** 53]) {
    assert.equal(codeOf(() => pointsFor({ subtotal, discount: 0 })), 'BAD_AMOUNT', String(subtotal))
  }
  for (const discount of [null, '1', -1, 1.5, NaN, Infinity, 1001]) {
    assert.equal(codeOf(() => pointsFor({ subtotal: 1000, discount })), 'BAD_AMOUNT', String(discount))
  }
  for (const member of [null, 1, 'yes']) {
    assert.equal(codeOf(() => pointsFor({ subtotal: 1000, member })), 'BAD_ORDER', String(member))
  }
})

test('tierFor is bronze from 0 up to 499', () => {
  assert.equal(tierFor(0), 'bronze')
  assert.equal(tierFor(1), 'bronze')
  assert.equal(tierFor(499), 'bronze')
})

test('tierFor is silver from 500 up to 1999', () => {
  assert.equal(tierFor(500), 'silver')
  assert.equal(tierFor(501), 'silver')
  assert.equal(tierFor(1999), 'silver')
})

test('tierFor is gold from 2000', () => {
  assert.equal(tierFor(2000), 'gold')
  assert.equal(tierFor(2001), 'gold')
  assert.equal(tierFor(1e9), 'gold')
})

test('tierFor refuses bad points with BAD_POINTS', () => {
  for (const points of [-1, 1.5, NaN, Infinity, '500', null, undefined, {}, 2 ** 53]) {
    assert.equal(codeOf(() => tierFor(points)), 'BAD_POINTS', String(points))
  }
})

test('redeemPoints works in blocks of 100, each worth 100 cents, and returns { points, cents }', () => {
  assert.deepEqual(redeemPoints(100, 100), { points: 0, cents: 100 })
  assert.deepEqual(redeemPoints(1000, 300), { points: 700, cents: 300 })
  assert.deepEqual(redeemPoints(250, 200), { points: 50, cents: 200 })
  assert.deepEqual(redeemPoints(199, 100), { points: 99, cents: 100 })
  assert.deepEqual(redeemPoints(1000, 1000), { points: 0, cents: 1000 })
  assert.deepEqual(redeemPoints(100000, 99900), { points: 100, cents: 99900 })
})

test('redeemPoints with exactly the balance succeeds and one block above throws NOT_ENOUGH_POINTS', () => {
  assert.deepEqual(redeemPoints(300, 300), { points: 0, cents: 300 })
  assert.equal(codeOf(() => redeemPoints(300, 400)), 'NOT_ENOUGH_POINTS')
  assert.equal(codeOf(() => redeemPoints(399, 400)), 'NOT_ENOUGH_POINTS')
  assert.equal(codeOf(() => redeemPoints(99, 100)), 'NOT_ENOUGH_POINTS')
  assert.equal(codeOf(() => redeemPoints(0, 100)), 'NOT_ENOUGH_POINTS')
  assert.equal(codeOf(() => redeemPoints(1000, 100000)), 'NOT_ENOUGH_POINTS')
})

test('redeemPoints throws BAD_POINTS when wanted is not a positive multiple of 100', () => {
  for (const wanted of [0, -100, 50, 99, 101, 150, 1.5, 100.5, NaN, Infinity, '100', null, undefined, {}, [100]]) {
    assert.equal(codeOf(() => redeemPoints(1000, wanted)), 'BAD_POINTS', String(wanted))
  }
})

test('redeemPoints reports BAD_POINTS, not NOT_ENOUGH_POINTS, for a bad wanted above the balance', () => {
  assert.equal(codeOf(() => redeemPoints(100, 150)), 'BAD_POINTS')
  assert.equal(codeOf(() => redeemPoints(0, 0)), 'BAD_POINTS')
  assert.equal(codeOf(() => redeemPoints(0, 50)), 'BAD_POINTS')
})

test('redeemPoints refuses a bad balance with BAD_POINTS', () => {
  for (const points of [-1, -100, 1.5, NaN, Infinity, '1000', null, undefined, {}, 2 ** 53]) {
    assert.equal(codeOf(() => redeemPoints(points, 100)), 'BAD_POINTS', String(points))
  }
})
