import { test } from 'node:test'
import assert from 'node:assert/strict'
import { taxFor } from '../shop/tax.mjs'
import { percentOf, roundHalfUp } from '../shop/money.mjs'

test('taxFor rounds tax just under a half cent down', () => {
  assert.equal(taxFor([{ amount: 1, taxable: true }], 0.4999999999), 0)
  assert.equal(taxFor([{ amount: 3, taxable: true }], 0.1666666666), 0)
})

test('taxFor still rounds an exact half cent up, despite float noise', () => {
  assert.equal(taxFor([{ amount: 1, taxable: true }], 0.5), 1)
  assert.equal(taxFor([{ amount: 50, taxable: true }], 0.29), 15)
  assert.equal(taxFor([{ amount: 3, taxable: true }], 0.1666666667), 1)
})

test('percentOf rounds exact half cents up despite float noise', () => {
  assert.equal(percentOf(250, 64.6), 162)
  assert.equal(percentOf(375, 9.2), 35)
  assert.equal(percentOf(1005, 10), 101)
  assert.equal(percentOf(1000, 12.5), 125)
})

test('roundHalfUp has no tolerance below a half', () => {
  assert.equal(roundHalfUp(0.4999999999), 0)
  assert.equal(roundHalfUp(0.5), 1)
  assert.equal(roundHalfUp(2.5), 3)
})
