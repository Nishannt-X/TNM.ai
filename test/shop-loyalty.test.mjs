import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pointsFor, tierFor, redeemPoints } from '../shop/loyalty.mjs'

test('pointsFor: 1 point per whole dollar of subtotal minus discount', () => {
  assert.equal(pointsFor({ subtotal: 0, discount: 0 }), 0)
  assert.equal(pointsFor({ subtotal: 99, discount: 0 }), 0)
  assert.equal(pointsFor({ subtotal: 100, discount: 0 }), 1)
  assert.equal(pointsFor({ subtotal: 199, discount: 0 }), 1)
  assert.equal(pointsFor({ subtotal: 200, discount: 0 }), 2)
  assert.equal(pointsFor({ subtotal: 1050 }), 10)
  assert.equal(pointsFor({ subtotal: 1000, discount: 1 }), 9)
  assert.equal(pointsFor({ subtotal: 1000, discount: 100 }), 9)
  assert.equal(pointsFor({ subtotal: 1000, discount: 99 }), 9)
  assert.equal(pointsFor({ subtotal: 1000, discount: 101 }), 8)
  assert.equal(pointsFor({ subtotal: 1000, discount: 1000 }), 0)
  assert.equal(pointsFor({ subtotal: 12345, discount: 2345 }), 100)
})

test('pointsFor: members earn double points', () => {
  assert.equal(pointsFor({ subtotal: 1000, discount: 0, member: true }), 20)
  assert.equal(pointsFor({ subtotal: 1050, discount: 0, member: true }), 20)
  assert.equal(pointsFor({ subtotal: 1000, discount: 101, member: true }), 16)
  assert.equal(pointsFor({ subtotal: 99, member: true }), 0)
  assert.equal(pointsFor({ subtotal: 100, member: true }), 2)
  assert.equal(pointsFor({ subtotal: 1000, discount: 0, member: false }), 10)
})

test('pointsFor: bad amounts throw BAD_AMOUNT', () => {
  const bad = { code: 'BAD_AMOUNT' }
  assert.throws(() => pointsFor({ subtotal: -1 }), bad)
  assert.throws(() => pointsFor({ subtotal: 1.5 }), bad)
  assert.throws(() => pointsFor({}), bad)
  assert.throws(() => pointsFor(), bad)
  assert.throws(() => pointsFor({ subtotal: 100, discount: -1 }), bad)
  assert.throws(() => pointsFor({ subtotal: 100, discount: 101 }), bad)
  assert.throws(() => pointsFor({ subtotal: 100, discount: 0.5 }), bad)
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

test('tierFor: invalid points throw BAD_POINTS', () => {
  for (const p of [-1, 1.5, NaN, Infinity, '500', null, undefined]) {
    assert.throws(() => tierFor(p), { code: 'BAD_POINTS' }, String(p))
  }
})

test('redeemPoints: blocks of 100 points, each worth 100 cents, returns { points, cents }', () => {
  assert.deepEqual(redeemPoints(100, 100), { points: 0, cents: 100 })
  assert.deepEqual(redeemPoints(250, 100), { points: 150, cents: 100 })
  assert.deepEqual(redeemPoints(1000, 300), { points: 700, cents: 300 })
  assert.deepEqual(redeemPoints(1000, 1000), { points: 0, cents: 1000 })
  assert.deepEqual(redeemPoints(199, 100), { points: 99, cents: 100 })
})

test('redeemPoints: more than the balance throws NOT_ENOUGH_POINTS', () => {
  const err = { code: 'NOT_ENOUGH_POINTS' }
  assert.throws(() => redeemPoints(0, 100), err)
  assert.throws(() => redeemPoints(99, 100), err)
  assert.throws(() => redeemPoints(100, 200), err)
  assert.throws(() => redeemPoints(299, 300), err)
  assert.doesNotThrow(() => redeemPoints(300, 300))
})

test('redeemPoints: wanted that is not a positive multiple of 100 throws BAD_POINTS', () => {
  const err = { code: 'BAD_POINTS' }
  for (const w of [0, -100, 1, 50, 99, 101, 150, 250, 100.5, NaN, Infinity, '100', null, undefined]) {
    assert.throws(() => redeemPoints(1000, w), err, String(w))
  }
  // invalid wanted is reported before the balance check
  assert.throws(() => redeemPoints(50, 150), err)
  assert.throws(() => redeemPoints(-100, 100), err)
  assert.throws(() => redeemPoints(1.5, 100), err)
})
