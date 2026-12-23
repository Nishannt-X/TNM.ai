import { test } from 'node:test'
import assert from 'node:assert/strict'
import { taxFor } from '../shop/tax.mjs'
import { ShopError } from '../shop/errors.mjs'

const t = (amount) => ({ amount, taxable: true })
const n = (amount) => ({ amount, taxable: false })

test('taxFor ignores non-taxable lines in the sum', () => {
  assert.equal(taxFor([n(1000), t(100), n(1000)], 0.5), 50)
  assert.equal(taxFor([n(1000), n(2000)], 0.5), 0)
  assert.equal(taxFor([t(100), n(100), t(100)], 0.5), 100)
})

test('taxFor sums taxable lines first and rounds only once', () => {
  // each line alone is 0.4 cents (rounds to 0); together 1.2 cents
  assert.equal(taxFor([t(4), t(4), t(4)], 0.1), 1)
  // each line alone is exactly a half (rounds to 1); together 1.5 -> 2, not 3
  assert.equal(taxFor([t(5), t(5), t(5)], 0.1), 2)
})

test('taxFor rounds exact half cents up and just below down at the boundary', () => {
  assert.equal(taxFor([t(1)], 0.5), 1)
  assert.equal(taxFor([t(1)], 0.49), 0)
  assert.equal(taxFor([t(1)], 0.51), 1)
  assert.equal(taxFor([t(10)], 0.05), 1)
  assert.equal(taxFor([t(10)], 0.049), 0)
  assert.equal(taxFor([t(10)], 0.0499999999999), 0)
  assert.equal(taxFor([t(1000)], 0.0005), 1)
  assert.equal(taxFor([t(1000)], 0.00049999), 0)
  assert.equal(taxFor([t(1000)], 0.0015), 2)
  assert.equal(taxFor([t(1000)], 0.0014999999), 1)
})

test('taxFor handles rates written in exponent form', () => {
  assert.equal(taxFor([t(1e6)], 5e-7), 1)
  assert.equal(taxFor([t(1e6)], 4.9e-7), 0)
  assert.equal(taxFor([t(1e6)], 1.5e-6), 2)
  assert.equal(taxFor([t(1e6)], 1e-7), 0)
  assert.equal(taxFor([t(1e9)], 1e-7), 100)
  assert.equal(taxFor([t(5e6)], 1e-7), 1)
  assert.equal(taxFor([t(4999999)], 1e-7), 0)
})

test('taxFor is exact for typical shop rates', () => {
  assert.equal(taxFor([t(1000)], 0.0825), 83)
  assert.equal(taxFor([t(1006)], 0.0825), 83)
  assert.equal(taxFor([t(1212)], 0.0825), 100)
  assert.equal(taxFor([t(2)], 0.25), 1)
  assert.equal(taxFor([t(1)], 0.25), 0)
  assert.equal(taxFor([t(3)], 0.25), 1)
  assert.equal(taxFor([t(12345)], 1), 12345)
  assert.equal(taxFor([t(12345)], 0), 0)
})

test('taxFor sums huge taxable amounts that stay representable', () => {
  const big = Number.MAX_SAFE_INTEGER
  const lines = [t(big), t(big), t(big)]
  const expected = Number((BigInt(big) * 3n * 1n) / 1n)
  assert.equal(taxFor(lines, 1), expected)
  assert.equal(taxFor([t(big), t(big), t(1)], 1), Number(BigInt(big) * 2n + 1n))
  assert.equal(taxFor([t(big), t(big), t(1)], 0.5), Number((BigInt(big) * 2n + 1n + 1n) / 2n))
})

test('taxFor validates every line, even after the sum has started', () => {
  const bad = (lines) => assert.throws(() => taxFor(lines, 0.1), (e) => e instanceof ShopError && e.code === 'BAD_AMOUNT')
  bad([t(100), t(100), t(-1)])
  bad([n(100), t(1.5)])
  bad([t(100), n(NaN)])
  bad([t(Number.MAX_SAFE_INTEGER), t(Number.MAX_SAFE_INTEGER + 1)])
  assert.equal(taxFor([t(Number.MAX_SAFE_INTEGER)], 0), 0)
})

test('taxFor checks the rate before looking at the lines', () => {
  assert.throws(() => taxFor([t(-1)], 2), (e) => e instanceof ShopError && e.code === 'BAD_RATE')
})

test('taxFor does not mutate its lines', () => {
  const lines = [t(1000), n(500)]
  const copy = JSON.parse(JSON.stringify(lines))
  taxFor(lines, 0.0825)
  assert.deepEqual(lines, copy)
})
