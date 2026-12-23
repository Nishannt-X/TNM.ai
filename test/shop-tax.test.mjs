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

test('taxFor starts from zero', () => {
  assert.equal(taxFor([], 1), 0)
  assert.equal(taxFor([{ amount: 0, taxable: true }], 1), 0)
  assert.equal(taxFor([{ amount: 500, taxable: false }], 1), 0)
})

test('taxFor accepts rates from 0 to 1 inclusive', () => {
  assert.equal(taxFor([{ amount: 250, taxable: true }], 0), 0)
  assert.equal(taxFor([{ amount: 250, taxable: true }], 1), 250)
})

test('taxFor rejects bad rates with BAD_RATE', () => {
  const lines = [{ amount: 100, taxable: true }]
  for (const rate of [-0.01, 1.01, 1.5, 2, 5, -Infinity, Infinity, NaN, '0.1', null, undefined, {}]) {
    assert.throws(() => taxFor(lines, rate), { code: 'BAD_RATE' }, String(rate))
  }
})

test('taxFor rejects bad amounts with BAD_AMOUNT', () => {
  for (const amount of [-1, 1.5, NaN, Infinity, '100', null, undefined, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => taxFor([{ amount, taxable: true }], 0.1), { code: 'BAD_AMOUNT' }, String(amount))
    assert.throws(() => taxFor([{ amount, taxable: false }], 0.1), { code: 'BAD_AMOUNT' }, String(amount))
  }
  assert.throws(() => taxFor([{ amount: 100, taxable: true }, { amount: -1, taxable: true }], 0.1), { code: 'BAD_AMOUNT' })
})

test('taxFor accepts a zero amount', () => {
  assert.equal(taxFor([{ amount: 0, taxable: true }, { amount: 100, taxable: true }], 0.5), 50)
})
