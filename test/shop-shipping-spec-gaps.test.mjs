import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quoteShipping } from '../shop/shipping.mjs'

test('non-member free shipping starts exactly at 5000', () => {
  const price = (subtotal, weightGrams = 500) => quoteShipping({ subtotal, weightGrams })
  assert.equal(price(4999), 500)
  assert.equal(price(5000), 0)
  assert.equal(price(5001), 0)
  assert.equal(price(4999, 2500), 700)
  assert.equal(price(5000, 2500), 0)
  assert.equal(price(3500), 500)
  assert.equal(price(0), 500)
})

test('member free shipping starts exactly at 3500', () => {
  const price = (subtotal, weightGrams = 500) => quoteShipping({ subtotal, weightGrams, member: true })
  assert.equal(price(0), 500)
  assert.equal(price(3499), 500)
  assert.equal(price(3500), 0)
  assert.equal(price(3501), 0)
  assert.equal(price(4999), 0)
  assert.equal(price(5000), 0)
  assert.equal(price(3499, 2500), 700)
  assert.equal(price(3500, 2500), 0)
})

test('explicit false flags behave like the defaults', () => {
  assert.equal(quoteShipping({ subtotal: 4999, weightGrams: 500, express: false, member: false }), 500)
  assert.equal(quoteShipping({ subtotal: 5000, weightGrams: 500, express: false, member: false }), 0)
  assert.equal(quoteShipping({ subtotal: 3500, weightGrams: 500, express: false, member: false }), 500)
})

test('express is never free and is double the standard price at every subtotal', () => {
  for (const member of [false, true]) {
    for (const subtotal of [0, 3499, 3500, 4999, 5000, 5001, 100000]) {
      assert.equal(quoteShipping({ subtotal, weightGrams: 500, express: true, member }), 1000)
      assert.equal(quoteShipping({ subtotal, weightGrams: 1001, express: true, member }), 1200)
      assert.equal(quoteShipping({ subtotal, weightGrams: 5000, express: true, member }), 1800)
    }
  }
})

test('member and express flags do not change the price below the thresholds', () => {
  assert.equal(quoteShipping({ subtotal: 100, weightGrams: 3001, member: true }), 800)
  assert.equal(quoteShipping({ subtotal: 100, weightGrams: 3001, member: false }), 800)
  assert.equal(quoteShipping({ subtotal: 100, weightGrams: 3001, member: true, express: true }), 1600)
})

test('weight validation applies before free shipping', () => {
  assert.throws(() => quoteShipping({ subtotal: 100000, weightGrams: 0 }), { code: 'BAD_WEIGHT' })
  assert.throws(() => quoteShipping({ subtotal: 100000, weightGrams: -1, member: true }), { code: 'BAD_WEIGHT' })
  assert.throws(() => quoteShipping({ subtotal: 100000, weightGrams: 0, express: true }), { code: 'BAD_WEIGHT' })
})
