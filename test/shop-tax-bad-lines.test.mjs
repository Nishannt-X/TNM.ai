import { test } from 'node:test'
import assert from 'node:assert/strict'
import { taxFor } from '../shop/tax.mjs'
import { ShopError } from '../shop/errors.mjs'

const refused = (fn) => assert.throws(fn, (e) => e instanceof ShopError && typeof e.code === 'string' && e.code.length > 0)

test('taxFor refuses null, missing and non-list lines with a coded ShopError', () => {
  refused(() => taxFor(null, 0.1))
  refused(() => taxFor(undefined, 0.1))
  refused(() => taxFor(5, 0.1))
  refused(() => taxFor({}, 0.1))
  refused(() => taxFor('abc', 0.1))
})

test('taxFor refuses null, undefined and non-object line entries with a coded ShopError', () => {
  refused(() => taxFor([null], 0.1))
  refused(() => taxFor([undefined], 0.1))
  refused(() => taxFor([5], 0.1))
  refused(() => taxFor([{ amount: 100, taxable: true }, null], 0.1))
})

test('taxFor refuses a taxable flag that is not a boolean or is missing', () => {
  refused(() => taxFor([{ amount: 100, taxable: 'no' }], 0.5))
  refused(() => taxFor([{ amount: 100, taxable: 1 }], 0.5))
  refused(() => taxFor([{ amount: 100 }], 0.5))
  refused(() => taxFor([{ amount: 100, taxable: null }], 0.5))
  refused(() => taxFor([{ amount: 100, taxable: true }, { amount: 5, taxable: 0 }], 0.5))
})

test('taxFor still prices valid boolean lines and an empty list', () => {
  assert.equal(taxFor([{ amount: 100, taxable: true }, { amount: 100, taxable: false }], 0.5), 50)
  assert.equal(taxFor([], 0.5), 0)
})
