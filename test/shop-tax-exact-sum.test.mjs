import { test } from 'node:test'
import assert from 'node:assert/strict'
import { taxFor } from '../shop/tax.mjs'

test('taxFor sums taxable amounts exactly beyond 2^53 before rounding once', () => {
  const lines = [
    { amount: 9007199254740991, taxable: true },
    { amount: 9007199254740991, taxable: false },
    { amount: 2, taxable: true },
  ]
  assert.equal(taxFor(lines, 0.5), 4503599627370497)
})

test('taxFor does not lose single cents added one at a time past 2^53', () => {
  const lines = [
    { amount: 9007199254740991, taxable: true },
    { amount: 1, taxable: true },
    { amount: 1, taxable: true },
  ]
  assert.equal(taxFor(lines, 0.5), 4503599627370497)
})
