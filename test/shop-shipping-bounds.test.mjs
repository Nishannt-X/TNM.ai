import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quoteShipping } from '../shop/shipping.mjs'

test('a tiny positive weight is valid and costs the base price', () => {
  assert.equal(quoteShipping({ subtotal: 100, weightGrams: 1 }), 500)
  assert.equal(quoteShipping({ subtotal: 100, weightGrams: 0.5 }), 500)
  assert.equal(quoteShipping({ subtotal: 100, weightGrams: 1, express: true }), 1000)
})

test('the smallest positive weights underflow weight/1000 but still cost the base price', () => {
  for (const weightGrams of [5e-324, 1e-322, 2e-321]) {
    assert.equal(quoteShipping({ subtotal: 0, weightGrams }), 500, `weight ${weightGrams}`)
    assert.equal(quoteShipping({ subtotal: 0, weightGrams, express: true }), 1000, `express ${weightGrams}`)
  }
})

test('zero, negative, non-finite and non-number weights are BAD_WEIGHT', () => {
  const bad = [0, -0, -1, -1000, NaN, Infinity, -Infinity, '500', '', null, undefined, true, [], {}]
  for (const weightGrams of bad) {
    assert.throws(
      () => quoteShipping({ subtotal: 100, weightGrams }),
      { code: 'BAD_WEIGHT' },
      `weight ${String(weightGrams)}`,
    )
    assert.throws(
      () => quoteShipping({ subtotal: 100, weightGrams, express: true, member: true }),
      { code: 'BAD_WEIGHT' },
      `express weight ${String(weightGrams)}`,
    )
  }
  assert.throws(() => quoteShipping({ subtotal: 100 }), { code: 'BAD_WEIGHT' })
})

test('each started kilogram above the first adds 100', () => {
  const price = (weightGrams) => quoteShipping({ subtotal: 100, weightGrams })
  assert.equal(price(999), 500)
  assert.equal(price(1000), 500)
  assert.equal(price(1001), 600)
  assert.equal(price(1500), 600)
  assert.equal(price(2000), 600)
  assert.equal(price(2001), 700)
  assert.equal(price(3000), 700)
  assert.equal(price(3001), 800)
  assert.equal(price(10000), 1400)
  assert.equal(price(10001), 1500)
})

test('express doubles the per-kilogram price at the kilogram boundaries', () => {
  const price = (weightGrams) => quoteShipping({ subtotal: 100, weightGrams, express: true })
  assert.equal(price(1000), 1000)
  assert.equal(price(1001), 1200)
  assert.equal(price(2000), 1200)
  assert.equal(price(2001), 1400)
})
