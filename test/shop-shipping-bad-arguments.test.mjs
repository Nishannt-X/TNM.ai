import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quoteShipping } from '../shop/shipping.mjs'
import { ShopError } from '../shop/errors.mjs'

const isShopErrorWithCode = (error) =>
  error instanceof ShopError && typeof error.code === 'string' && error.code.length > 0

test('quoteShipping with a null or undefined argument throws a ShopError with a code', () => {
  assert.throws(() => quoteShipping(null), isShopErrorWithCode)
  assert.throws(() => quoteShipping(), isShopErrorWithCode)
  assert.throws(() => quoteShipping(undefined), isShopErrorWithCode)
  assert.throws(() => quoteShipping('abc'), isShopErrorWithCode)
})

test('quoteShipping rejects a missing or non-numeric subtotal', () => {
  const bad = ['abc', '9999', NaN, null, undefined, -5, Infinity, -Infinity, {}, [], true]
  for (const subtotal of bad) {
    assert.throws(() => quoteShipping({ subtotal, weightGrams: 100 }), isShopErrorWithCode, `subtotal ${String(subtotal)}`)
    assert.throws(
      () => quoteShipping({ subtotal, weightGrams: 100, express: true }),
      isShopErrorWithCode,
      `express subtotal ${String(subtotal)}`
    )
  }
  assert.throws(() => quoteShipping({ weightGrams: 100 }), isShopErrorWithCode)
  assert.throws(() => quoteShipping({ weightGrams: 100, express: true }), isShopErrorWithCode)
})

test('quoteShipping still prices valid subtotals, including zero and the free thresholds', () => {
  assert.equal(quoteShipping({ subtotal: 0, weightGrams: 100 }), 500)
  assert.equal(quoteShipping({ subtotal: 4999, weightGrams: 100 }), 500)
  assert.equal(quoteShipping({ subtotal: 5000, weightGrams: 100 }), 0)
  assert.equal(quoteShipping({ subtotal: 3500, weightGrams: 100, member: true }), 0)
  assert.equal(quoteShipping({ subtotal: 9999, weightGrams: 100, express: true }), 1000)
})
