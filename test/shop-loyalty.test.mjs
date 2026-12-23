import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pointsFor, tierFor, redeemPoints } from '../shop/loyalty.mjs'
import { ShopError } from '../shop/errors.mjs'

test('pointsFor gives 1 point per whole dollar of subtotal minus discount', () => {
  assert.equal(pointsFor({ subtotal: 10000, discount: 0 }), 100)
  assert.equal(pointsFor({ subtotal: 10000, discount: 2500 }), 75)
  assert.equal(pointsFor({ subtotal: 5000 }), 50)
  assert.equal(pointsFor({ subtotal: 100, discount: 0 }), 1)
})

test('pointsFor counts whole dollars only: one below, equal, one above', () => {
  assert.equal(pointsFor({ subtotal: 99, discount: 0 }), 0)
  assert.equal(pointsFor({ subtotal: 100, discount: 0 }), 1)
  assert.equal(pointsFor({ subtotal: 101, discount: 0 }), 1)
  assert.equal(pointsFor({ subtotal: 199, discount: 0 }), 1)
  assert.equal(pointsFor({ subtotal: 200, discount: 0 }), 2)
  assert.equal(pointsFor({ subtotal: 1000, discount: 1 }), 9)
  assert.equal(pointsFor({ subtotal: 1000, discount: 100 }), 9)
  assert.equal(pointsFor({ subtotal: 1000, discount: 99 }), 9)
  assert.equal(pointsFor({ subtotal: 1000, discount: 101 }), 8)
})

test('pointsFor is zero for an empty or fully discounted order', () => {
  assert.equal(pointsFor({ subtotal: 0, discount: 0 }), 0)
  assert.equal(pointsFor({ subtotal: 0 }), 0)
  assert.equal(pointsFor({ subtotal: 2500, discount: 2500 }), 0)
  assert.equal(pointsFor({ subtotal: 2500, discount: 2501 }), 0)
  assert.equal(pointsFor({ subtotal: 2500, discount: 3000, member: true }), 0)
})

test('pointsFor doubles the points for members', () => {
  assert.equal(pointsFor({ subtotal: 10000, discount: 0, member: true }), 200)
  assert.equal(pointsFor({ subtotal: 10000, discount: 2500, member: true }), 150)
  assert.equal(pointsFor({ subtotal: 199, discount: 0, member: true }), 2)
  assert.equal(pointsFor({ subtotal: 99, discount: 0, member: true }), 0)
  assert.equal(pointsFor({ subtotal: 10000, discount: 0, member: false }), 100)
  assert.equal(pointsFor({ subtotal: 10000, member: true }), 200)
})

test('pointsFor does not mutate the order and rejects non-integer cents', () => {
  const order = Object.freeze({ subtotal: 1000, discount: 100, member: true })
  assert.equal(pointsFor(order), 18)
  assert.throws(() => pointsFor({ subtotal: 10.5, discount: 0 }), { code: 'BAD_AMOUNT' })
  assert.throws(() => pointsFor({ discount: 0 }), { code: 'BAD_AMOUNT' })
  assert.throws(() => pointsFor({ subtotal: 100, discount: 0.5 }), { code: 'BAD_AMOUNT' })
})

test('tierFor: bronze from 0, silver from 500, gold from 2000', () => {
  assert.equal(tierFor(0), 'bronze')
  assert.equal(tierFor(1), 'bronze')
  assert.equal(tierFor(499), 'bronze')
  assert.equal(tierFor(500), 'silver')
  assert.equal(tierFor(501), 'silver')
  assert.equal(tierFor(1999), 'silver')
  assert.equal(tierFor(2000), 'gold')
  assert.equal(tierFor(2001), 'gold')
  assert.equal(tierFor(1000000), 'gold')
})

test('tierFor rejects negative or non-integer points (BAD_POINTS)', () => {
  assert.throws(() => tierFor(-1), { code: 'BAD_POINTS' })
  assert.throws(() => tierFor(1.5), { code: 'BAD_POINTS' })
  assert.throws(() => tierFor('500'), { code: 'BAD_POINTS' })
  assert.throws(() => tierFor(NaN), { code: 'BAD_POINTS' })
  assert.throws(() => tierFor(), { code: 'BAD_POINTS' })
})

test('redeemPoints works in blocks of 100, each worth 100 cents, returns { points, cents }', () => {
  assert.deepEqual(redeemPoints(500, 100), { points: 400, cents: 100 })
  assert.deepEqual(redeemPoints(500, 200), { points: 300, cents: 200 })
  assert.deepEqual(redeemPoints(1250, 1200), { points: 50, cents: 1200 })
  assert.deepEqual(redeemPoints(100, 100), { points: 0, cents: 100 })
  assert.deepEqual(redeemPoints(0 + 100000, 100000), { points: 0, cents: 100000 })
})

test('redeemPoints: wanted equal to the balance works, one above throws NOT_ENOUGH_POINTS', () => {
  assert.deepEqual(redeemPoints(300, 300), { points: 0, cents: 300 })
  assert.deepEqual(redeemPoints(399, 300), { points: 99, cents: 300 })
  assert.throws(() => redeemPoints(300, 400), { code: 'NOT_ENOUGH_POINTS' })
  assert.throws(() => redeemPoints(399, 400), { code: 'NOT_ENOUGH_POINTS' })
  assert.throws(() => redeemPoints(0, 100), { code: 'NOT_ENOUGH_POINTS' })
  assert.throws(() => redeemPoints(99, 100), { code: 'NOT_ENOUGH_POINTS' })
  assert.throws(() => redeemPoints(50, 10000), { code: 'NOT_ENOUGH_POINTS' })
})

test('redeemPoints: wanted not a positive multiple of 100 throws BAD_POINTS', () => {
  assert.throws(() => redeemPoints(1000, 0), { code: 'BAD_POINTS' })
  assert.throws(() => redeemPoints(1000, -100), { code: 'BAD_POINTS' })
  assert.throws(() => redeemPoints(1000, 99), { code: 'BAD_POINTS' })
  assert.throws(() => redeemPoints(1000, 101), { code: 'BAD_POINTS' })
  assert.throws(() => redeemPoints(1000, 150), { code: 'BAD_POINTS' })
  assert.throws(() => redeemPoints(1000, 100.5), { code: 'BAD_POINTS' })
  assert.throws(() => redeemPoints(1000, '100'), { code: 'BAD_POINTS' })
  assert.throws(() => redeemPoints(1000, NaN), { code: 'BAD_POINTS' })
  assert.throws(() => redeemPoints(1000, Infinity), { code: 'BAD_POINTS' })
  assert.throws(() => redeemPoints(1000), { code: 'BAD_POINTS' })
})

test('redeemPoints reports BAD_POINTS before NOT_ENOUGH_POINTS and rejects a bad balance', () => {
  assert.throws(() => redeemPoints(100, 150), { code: 'BAD_POINTS' })
  assert.throws(() => redeemPoints(0, 0), { code: 'BAD_POINTS' })
  assert.throws(() => redeemPoints(-100, 100), { code: 'BAD_POINTS' })
  assert.throws(() => redeemPoints(100.5, 100), { code: 'BAD_POINTS' })
  try {
    redeemPoints(100, 200)
    assert.fail('should throw')
  } catch (err) {
    assert.ok(err instanceof ShopError)
    assert.equal(err.code, 'NOT_ENOUGH_POINTS')
  }
})
