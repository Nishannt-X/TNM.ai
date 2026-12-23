import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quoteShipping } from '../shop/shipping.mjs'

const standard = (weightGrams) => quoteShipping({ subtotal: 0, weightGrams })
const express = (weightGrams) => quoteShipping({ subtotal: 0, weightGrams, express: true })

test('a weight a hair past a kilo starts a new kilo', () => {
  assert.equal(standard(1000.0000000000002), 600)
  assert.equal(standard(2000.0000000000005), 700)
  assert.equal(standard(3000.0000000000005), 800)
  assert.equal(standard(1000.001), 600)
  assert.equal(standard(2000.5), 700)
  assert.equal(express(1000.0000000000002), 1200)
  assert.equal(express(2000.0000000000005), 1400)
})

test('a weight a hair below a kilo does not start the next kilo', () => {
  assert.equal(standard(999.9999999999999), 500)
  assert.equal(standard(1999.9999999999998), 600)
  assert.equal(standard(2999.9999999999995), 700)
  assert.equal(express(1999.9999999999998), 1200)
})

test('fractional grams below one gram are priced as one started gram', () => {
  assert.equal(standard(0.1), 500)
  assert.equal(standard(0.9999999999999999), 500)
  assert.equal(standard(1.5), 500)
  assert.equal(standard(1000.9), 600)
})

test('large weights with a half gram are rounded up to the next gram before counting kilos', () => {
  // Below 2^52 doubles still carry a half gram, so 2251799813685248.5 is representable.
  assert.equal(standard(2251799813685248.5), Number(500n + 100n * ((2251799813685249n + 999n) / 1000n - 1n)))
  assert.equal(standard(2251799813685000), 500 + 100 * (2251799813685 - 1))
  assert.equal(standard(2251799813685000.5), 500 + 100 * (2251799813686 - 1))
})

test('express on large weights is exactly double the standard price', () => {
  for (const weightGrams of [208034470, 23272025748289, 1000.5, 2000]) {
    assert.equal(express(weightGrams), standard(weightGrams) * 2, `weight ${weightGrams}`)
  }
})

test('free shipping does not apply to express at the thresholds, for large weights too', () => {
  for (const member of [false, true]) {
    assert.equal(quoteShipping({ subtotal: 5000, weightGrams: 208034470, express: true, member }), 41607800)
    assert.equal(quoteShipping({ subtotal: 5000, weightGrams: 208034470, member }), 0)
  }
  assert.equal(quoteShipping({ subtotal: 3500, weightGrams: 208034470, member: true }), 0)
  assert.equal(quoteShipping({ subtotal: 3499, weightGrams: 208034470, member: true }), 20803900)
})
