import { test } from 'node:test'
import assert from 'node:assert/strict'
import { allocate, format, percentOf, roundHalfUp } from '../shop/money.mjs'
import { ShopError } from '../shop/errors.mjs'

const sum = (parts) => parts.reduce((a, b) => a + b, 0)

test('format writes cents with two digits and no grouping below a thousand', () => {
  assert.equal(format(0), '$0.00')
  assert.equal(format(1), '$0.01')
  assert.equal(format(5), '$0.05')
  assert.equal(format(10), '$0.10')
  assert.equal(format(99), '$0.99')
  assert.equal(format(100), '$1.00')
  assert.equal(format(101), '$1.01')
  assert.equal(format(999), '$9.99')
  assert.equal(format(99999), '$999.99')
})

test('format groups dollars in thousands', () => {
  assert.equal(format(100000), '$1,000.00')
  assert.equal(format(123456), '$1,234.56')
  assert.equal(format(99999900), '$999,999.00')
  assert.equal(format(100000000), '$1,000,000.00')
  assert.equal(format(12345678901), '$123,456,789.01')
  assert.equal(format(100000000000), '$1,000,000,000.00')
  assert.equal(format(Number.MAX_SAFE_INTEGER), '$90,071,992,547,409.91')
})

test('format puts the minus sign before the dollar sign for negatives', () => {
  assert.equal(format(-1), '-$0.01')
  assert.equal(format(-50), '-$0.50')
  assert.equal(format(-100), '-$1.00')
  assert.equal(format(-100000), '-$1,000.00')
  assert.equal(format(-123405), '-$1,234.05')
  assert.equal(format(-Number.MAX_SAFE_INTEGER), '-$90,071,992,547,409.91')
  assert.equal(format(-0), '$0.00')
})

test('format rejects anything that is not a safe integer', () => {
  for (const bad of [1.5, -0.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, -(2 ** 53), '100', null, undefined, 10n, {}]) {
    assert.throws(
      () => format(bad),
      (err) => err instanceof ShopError && err.code === 'BAD_AMOUNT',
      `format ${String(bad)}`,
    )
  }
})

test('roundHalfUp rounds around every half exactly', () => {
  assert.equal(roundHalfUp(0.4), 0)
  assert.equal(roundHalfUp(0.5), 1)
  assert.equal(roundHalfUp(0.5000000000000001), 1)
  assert.equal(roundHalfUp(1.5), 2)
  assert.equal(roundHalfUp(2.4999999999999996), 2)
  assert.equal(roundHalfUp(2.6), 3)
  assert.equal(roundHalfUp(1e15 + 0.5), 1e15 + 1)
  assert.equal(roundHalfUp(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER)
})

test('roundHalfUp sends negative halves up towards zero', () => {
  assert.equal(roundHalfUp(-0.5), 0)
  assert.equal(roundHalfUp(-1.5), -1)
  assert.equal(roundHalfUp(-2.5), -2)
  assert.equal(roundHalfUp(-2.6), -3)
  assert.equal(roundHalfUp(-2.4), -2)
})

test('percentOf rounds exact half cents up for small and tiny percents', () => {
  assert.equal(percentOf(5, 10), 1)
  assert.equal(percentOf(4, 10), 0)
  assert.equal(percentOf(4, 12.5), 1)
  assert.equal(percentOf(3, 12.5), 0)
  assert.equal(percentOf(200, 0.25), 1)
  assert.equal(percentOf(199, 0.25), 0)
  assert.equal(percentOf(500000000, 1e-7), 1)
  assert.equal(percentOf(499999999, 1e-7), 0)
  assert.equal(percentOf(1000, 0.1), 1)
  assert.equal(percentOf(1, 0), 0)
})

test('percentOf rounds once at the end and handles the largest amounts exactly', () => {
  assert.equal(percentOf(Number.MAX_SAFE_INTEGER, 50), 4503599627370496)
  assert.equal(percentOf(Number.MAX_SAFE_INTEGER, 0.5), 45035996273705)
  assert.equal(percentOf(333, 33.3), 111)
  assert.equal(percentOf(1005, 10), 101)
  assert.equal(percentOf(1015, 10), 102)
})

test('allocate gives leftover cents to the largest remainders', () => {
  assert.deepEqual(allocate(10, [1, 2, 3]), [2, 3, 5])
  assert.deepEqual(allocate(10, [3, 2, 1]), [5, 3, 2])
  assert.deepEqual(allocate(7, [0.3, 0.3, 0.4]), [2, 2, 3])
  assert.deepEqual(allocate(10, [0.25, 0.5, 0.125]), [3, 6, 1])
  assert.deepEqual(allocate(10, [1, 1, 3]), [2, 2, 6])
  assert.deepEqual(allocate(11, [1, 1, 3]), [2, 2, 7])
  assert.deepEqual(allocate(8, [1, 3, 1]), [2, 5, 1])
})

test('allocate breaks remainder ties by earliest index, several leftovers included', () => {
  assert.deepEqual(allocate(1, [1, 1, 1]), [1, 0, 0])
  assert.deepEqual(allocate(2, [1, 1, 1]), [1, 1, 0])
  assert.deepEqual(allocate(5, [1, 1, 1]), [2, 2, 1])
  assert.deepEqual(allocate(5, [0, 1, 1]), [0, 3, 2])
  assert.deepEqual(allocate(3, [2, 2, 2, 2]), [1, 1, 1, 0])
  assert.deepEqual(allocate(1, [0.5, 0.5]), [1, 0])
})

test('allocate never gives a cent to a zero weight', () => {
  assert.deepEqual(allocate(1, [0, 1, 1]), [0, 1, 0])
  assert.deepEqual(allocate(1, [1, 1, 0, 0]), [1, 0, 0, 0])
  assert.deepEqual(allocate(2, [0, 1, 0, 1, 0]), [0, 1, 0, 1, 0])
  assert.deepEqual(allocate(3, [0, 0, 5]), [0, 0, 3])
  assert.deepEqual(allocate(100, [0, 0, 0, 1]), [0, 0, 0, 100])
})

test('allocate is not moved by float noise in decimal weights', () => {
  assert.deepEqual(allocate(3, [0.1, 0.2]), [1, 2])
  assert.deepEqual(allocate(1, [0.1, 0.1, 0.1]), [1, 0, 0])
  assert.deepEqual(allocate(10, [0.1, 0.2, 0.3, 0.4]), [1, 2, 3, 4])
  assert.deepEqual(allocate(100, [0.7, 0.1]), [88, 12])
  assert.deepEqual(allocate(1, [0.3, 0.1, 0.2]), [1, 0, 0])
  assert.deepEqual(allocate(9, [1.1, 2.2, 3.3]), [2, 3, 4])
})

test('allocate is not moved by huge or tiny weights', () => {
  assert.deepEqual(allocate(1, [1e-300, 1e-300]), [1, 0])
  assert.deepEqual(allocate(3, [1e-300, 1e-300, 1e-300]), [1, 1, 1])
  assert.deepEqual(allocate(100, [1e300, 1]), [100, 0])
  assert.deepEqual(allocate(100, [1, 1e300]), [0, 100])
  assert.deepEqual(allocate(10, [1e-7, 3e-7]), [3, 7])
  assert.deepEqual(allocate(10, [1e21, 3e21]), [3, 7])
  assert.deepEqual(allocate(3, [1e308, 1e308, 1e308]), [1, 1, 1])
})

test('allocate parts add up to cents for large totals', () => {
  assert.deepEqual(allocate(Number.MAX_SAFE_INTEGER, [1, 1]), [4503599627370496, 4503599627370495])
  const parts = allocate(Number.MAX_SAFE_INTEGER, [1, 2, 3, 4, 5, 6, 7])
  assert.equal(sum(parts), Number.MAX_SAFE_INTEGER)
  assert.ok(parts.every((p) => Number.isSafeInteger(p) && p >= 0))
  assert.deepEqual(allocate(0, [1]), [0])
})

test('allocate does not mutate its weights and returns a fresh array', () => {
  const weights = [3, 1, 2]
  const parts = allocate(10, weights)
  assert.deepEqual(weights, [3, 1, 2])
  assert.deepEqual(parts, [5, 2, 3])
  assert.notEqual(parts, weights)
})

test('allocate rejects cents that are not non-negative safe integers', () => {
  for (const bad of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '10', null, undefined]) {
    assert.throws(
      () => allocate(bad, [1, 1]),
      (err) => err instanceof ShopError && err.code === 'BAD_AMOUNT',
      `cents ${String(bad)}`,
    )
  }
})
