import { test } from 'node:test'
import assert from 'node:assert/strict'
import { allocate, decimalFraction } from '../shop/money.mjs'
import { ShopError } from '../shop/errors.mjs'

test('allocate rejects weights that are not an array with a ShopError', () => {
  for (const bad of [null, undefined, 5, 'abc', '12', { length: 0 }, { length: 2, 0: 1, 1: 1 }, true]) {
    assert.throws(
      () => allocate(100, bad),
      (err) => err instanceof ShopError && err.code === 'BAD_WEIGHTS',
      `weights ${String(bad)}`,
    )
  }
})

test('allocate rejects an empty weights array', () => {
  assert.throws(() => allocate(100, []), { code: 'BAD_WEIGHTS' })
  assert.throws(() => allocate(0, []), { code: 'BAD_WEIGHTS' })
})

test('allocate rejects every kind of invalid weight even beside valid ones', () => {
  for (const bad of [NaN, Infinity, -Infinity, -1, -0.5, '1', null, undefined, true, 1n, {}]) {
    for (const weights of [[bad], [3, bad], [bad, 3], [3, bad, 2]]) {
      assert.throws(
        () => allocate(100, weights),
        (err) => err instanceof ShopError && err.code === 'BAD_WEIGHTS',
        `weights ${weights.map(String).join(',')}`,
      )
    }
  }
})

test('allocate rejects all-zero weights', () => {
  assert.throws(() => allocate(100, [0]), { code: 'BAD_WEIGHTS' })
  assert.throws(() => allocate(100, [0, 0, 0]), { code: 'BAD_WEIGHTS' })
})

test('allocate still accepts valid weights, including zero beside positive', () => {
  assert.deepEqual(allocate(100, [1]), [100])
  assert.deepEqual(allocate(100, [0, 1]), [0, 100])
  assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33])
  assert.deepEqual(allocate(10, [0.5, 0.5]), [5, 5])
  assert.deepEqual(allocate(0, [1, 2]), [0, 0])
})

test('decimalFraction gives exact fractions on both sides of exponent zero', () => {
  assert.deepEqual(decimalFraction(0), { num: 0n, den: 1n })
  assert.deepEqual(decimalFraction(5), { num: 5n, den: 1n })
  assert.deepEqual(decimalFraction(100), { num: 100n, den: 1n })
  assert.deepEqual(decimalFraction(0.5), { num: 5n, den: 10n })
  assert.deepEqual(decimalFraction(12.25), { num: 1225n, den: 100n })
  assert.deepEqual(decimalFraction(1e21), { num: 10n ** 21n, den: 1n })
  assert.deepEqual(decimalFraction(1e-7), { num: 1n, den: 10n ** 7n })
})
