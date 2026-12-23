import { test } from 'node:test'
import assert from 'node:assert/strict'
import { percentOf } from '../shop/money.mjs'

test('percentOf rejects cents that are not non-negative safe integers', () => {
  for (const bad of [-1, -100, 1.5, 0.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, '100', null, undefined]) {
    assert.throws(() => percentOf(bad, 10), { code: 'BAD_AMOUNT' }, `cents ${String(bad)}`)
  }
})

test('percentOf accepts zero cents and the largest safe integer', () => {
  assert.equal(percentOf(0, 10), 0)
  assert.equal(percentOf(0, 100), 0)
  assert.equal(percentOf(Number.MAX_SAFE_INTEGER, 100), Number.MAX_SAFE_INTEGER)
})

test('percentOf rejects percents outside 0..100 and non-numbers', () => {
  for (const bad of [-1, -0.01, 100.01, 101, NaN, Infinity, -Infinity, '10', null, undefined]) {
    assert.throws(() => percentOf(100, bad), { code: 'BAD_AMOUNT' }, `percent ${String(bad)}`)
  }
})

test('percentOf accepts both ends of the percent range', () => {
  assert.equal(percentOf(250, 0), 0)
  assert.equal(percentOf(250, 100), 250)
  assert.equal(percentOf(1, 100), 1)
  assert.equal(percentOf(999, 99.99), 999)
})

test('percentOf rounds exact half cents up and anything below down', () => {
  assert.equal(percentOf(1, 50), 1)
  assert.equal(percentOf(1, 49.99), 0)
  assert.equal(percentOf(1, 49.9999999999), 0)
  assert.equal(percentOf(250, 64.6), 162)
  assert.equal(percentOf(375, 9.2), 35)
  assert.equal(percentOf(3, 50), 2)
  assert.equal(percentOf(3, 49.99), 1)
})
