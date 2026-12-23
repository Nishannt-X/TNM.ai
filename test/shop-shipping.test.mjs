import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quoteShipping } from '../shop/shipping.mjs'

test('standard and express prices', () => {
  assert.equal(quoteShipping({ subtotal: 1000, weightGrams: 1000 }), 500)
  assert.equal(quoteShipping({ subtotal: 1000, weightGrams: 2500 }), 700)
  assert.equal(quoteShipping({ subtotal: 1000, weightGrams: 2500, express: true }), 1400)
})

test('free shipping thresholds', () => {
  assert.equal(quoteShipping({ subtotal: 5000, weightGrams: 500 }), 0)
  assert.equal(quoteShipping({ subtotal: 3500, weightGrams: 500 }), 500)
  assert.equal(quoteShipping({ subtotal: 3500, weightGrams: 500, member: true }), 0)
  assert.equal(quoteShipping({ subtotal: 9000, weightGrams: 500, express: true }), 1000)
})

test('bad weight', () => {
  assert.throws(() => quoteShipping({ subtotal: 1000, weightGrams: 0 }), { code: 'BAD_WEIGHT' })
})
