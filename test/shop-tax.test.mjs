import { test } from 'node:test'
import assert from 'node:assert/strict'
import { taxFor } from '../shop/tax.mjs'

test('taxFor sums taxable lines then rounds once', () => {
  const lines = [
    { amount: 1000, taxable: true },
    { amount: 500, taxable: false }
  ]
  assert.equal(taxFor(lines, 0.0825), 83)
  assert.equal(taxFor([{ amount: 5, taxable: true }, { amount: 5, taxable: true }], 0.05), 1)
  assert.equal(taxFor([], 0.1), 0)
})
