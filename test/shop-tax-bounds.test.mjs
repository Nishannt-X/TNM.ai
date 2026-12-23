import { test } from 'node:test'
import assert from 'node:assert/strict'
import { taxFor } from '../shop/tax.mjs'
import { ShopError } from '../shop/errors.mjs'

const one = [{ amount: 1000, taxable: true }]

function throwsCode(fn, code) {
  assert.throws(fn, (err) => err instanceof ShopError && err.code === code)
}

test('taxFor rejects a rate that is not a number', () => {
  throwsCode(() => taxFor(one, '0.5'), 'BAD_RATE')
  throwsCode(() => taxFor(one, undefined), 'BAD_RATE')
  throwsCode(() => taxFor(one, null), 'BAD_RATE')
})

test('taxFor rejects non-finite rates', () => {
  throwsCode(() => taxFor(one, NaN), 'BAD_RATE')
  throwsCode(() => taxFor(one, Infinity), 'BAD_RATE')
  throwsCode(() => taxFor(one, -Infinity), 'BAD_RATE')
})

test('taxFor rejects rates below 0 and above 1', () => {
  throwsCode(() => taxFor(one, -0.01), 'BAD_RATE')
  throwsCode(() => taxFor(one, -1), 'BAD_RATE')
  throwsCode(() => taxFor(one, 1.01), 'BAD_RATE')
  throwsCode(() => taxFor(one, 1.5), 'BAD_RATE')
  throwsCode(() => taxFor(one, 2), 'BAD_RATE')
  throwsCode(() => taxFor([], 2), 'BAD_RATE')
})

test('taxFor accepts rates 0 and 1 exactly', () => {
  assert.equal(taxFor(one, 0), 0)
  assert.equal(taxFor(one, 1), 1000)
  assert.equal(taxFor(one, 0.5), 500)
})

test('taxFor of no lines is 0 even at the highest rate', () => {
  assert.equal(taxFor([], 1), 0)
  assert.equal(taxFor([{ amount: 100, taxable: false }], 1), 0)
})

test('taxFor accepts a zero amount line', () => {
  assert.equal(taxFor([{ amount: 0, taxable: true }], 1), 0)
  assert.equal(taxFor([{ amount: 0, taxable: true }, { amount: 7, taxable: true }], 1), 7)
  assert.equal(taxFor([{ amount: 0, taxable: false }], 0.5), 0)
})

test('taxFor rejects negative amounts', () => {
  throwsCode(() => taxFor([{ amount: -1, taxable: true }], 0.1), 'BAD_AMOUNT')
  throwsCode(() => taxFor([{ amount: -1, taxable: false }], 0.1), 'BAD_AMOUNT')
  throwsCode(() => taxFor([{ amount: 100, taxable: true }, { amount: -100, taxable: true }], 0.1), 'BAD_AMOUNT')
})

test('taxFor rejects amounts that are not safe integers', () => {
  throwsCode(() => taxFor([{ amount: 1.5, taxable: true }], 0.1), 'BAD_AMOUNT')
  throwsCode(() => taxFor([{ amount: NaN, taxable: true }], 0.1), 'BAD_AMOUNT')
  throwsCode(() => taxFor([{ amount: Infinity, taxable: true }], 0.1), 'BAD_AMOUNT')
  throwsCode(() => taxFor([{ amount: '100', taxable: true }], 0.1), 'BAD_AMOUNT')
  throwsCode(() => taxFor([{ amount: Number.MAX_SAFE_INTEGER + 1, taxable: true }], 0.1), 'BAD_AMOUNT')
  throwsCode(() => taxFor([{ amount: undefined, taxable: true }], 0.1), 'BAD_AMOUNT')
})

test('taxFor rounds half up once at the end', () => {
  assert.equal(taxFor([{ amount: 10, taxable: true }], 0.05), 1)
  assert.equal(taxFor([{ amount: 9, taxable: true }], 0.05), 0)
  assert.equal(taxFor([{ amount: 30, taxable: true }, { amount: 30, taxable: false }], 0.05), 2)
})
