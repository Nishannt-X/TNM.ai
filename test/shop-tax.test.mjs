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

const taxable = [{ amount: 1000, taxable: true }]

function codeOf(code) {
  return (err) => err.name === 'ShopError' && err.code === code
}

test('taxFor accepts the rate bounds 0 and 1 exactly', () => {
  assert.equal(taxFor(taxable, 0), 0)
  assert.equal(taxFor(taxable, 1), 1000)
  assert.equal(taxFor(taxable, 0.5), 500)
})

test('taxFor rejects rates above 1', () => {
  assert.throws(() => taxFor(taxable, 1.0001), codeOf('BAD_RATE'))
  assert.throws(() => taxFor(taxable, 1.5), codeOf('BAD_RATE'))
  assert.throws(() => taxFor(taxable, 2), codeOf('BAD_RATE'))
  assert.throws(() => taxFor(taxable, 100), codeOf('BAD_RATE'))
})

test('taxFor rejects negative rates', () => {
  assert.throws(() => taxFor(taxable, -0.01), codeOf('BAD_RATE'))
  assert.throws(() => taxFor(taxable, -1), codeOf('BAD_RATE'))
})

test('taxFor rejects non-finite and non-number rates', () => {
  for (const bad of [NaN, Infinity, -Infinity, '0.1', '', null, undefined, true, {}, [], 0n]) {
    assert.throws(() => taxFor(taxable, bad), codeOf('BAD_RATE'), String(typeof bad))
  }
  assert.throws(() => taxFor([], '0.1'), codeOf('BAD_RATE'))
  assert.throws(() => taxFor([], NaN), codeOf('BAD_RATE'))
})

test('taxFor returns 0 for no taxable amount', () => {
  assert.equal(taxFor([], 0.5), 0)
  assert.equal(taxFor([], 1), 0)
  assert.equal(taxFor([{ amount: 1000, taxable: false }], 0.5), 0)
  assert.equal(taxFor([{ amount: 0, taxable: true }], 0.5), 0)
})

test('taxFor accepts a zero amount line', () => {
  assert.equal(taxFor([{ amount: 0, taxable: true }, { amount: 100, taxable: true }], 0.1), 10)
  assert.equal(taxFor([{ amount: 0, taxable: false }], 0.1), 0)
})

test('taxFor rejects negative, fractional and unsafe amounts', () => {
  const bad = [-1, -100, 1.5, 0.5, NaN, Infinity, -Infinity, '100', null, undefined, Number.MAX_SAFE_INTEGER + 1]
  for (const amount of bad) {
    assert.throws(() => taxFor([{ amount, taxable: true }], 0.1), codeOf('BAD_AMOUNT'), String(amount))
    assert.throws(() => taxFor([{ amount, taxable: false }], 0.1), codeOf('BAD_AMOUNT'), String(amount))
  }
  assert.throws(() => taxFor([{ amount: 100, taxable: true }, { amount: -1, taxable: true }], 0.1), codeOf('BAD_AMOUNT'))
  assert.equal(taxFor([{ amount: Number.MAX_SAFE_INTEGER, taxable: false }], 0.1), 0)
})
