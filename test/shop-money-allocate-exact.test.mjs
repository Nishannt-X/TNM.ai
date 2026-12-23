import test from 'node:test'
import assert from 'node:assert/strict'
import { allocate } from '../shop/money.mjs'

test('allocate gives the leftover cent to the earliest index on an exact tie', () => {
  assert.deepEqual(allocate(100, [0.1, 0.7]), [13, 87])
})

test('allocate handles very large finite weights without overflow', () => {
  const parts = allocate(5, [1e308, 1e308])
  assert.deepEqual(parts, [3, 2])
  assert.equal(parts.reduce((a, b) => a + b, 0), 5)
})

test('allocate parts always add up to cents for mixed magnitudes', () => {
  const parts = allocate(7, [1e-300, 3, 1e300])
  assert.equal(parts.reduce((a, b) => a + b, 0), 7)
  assert.ok(parts.every((p) => Number.isSafeInteger(p) && p >= 0))
})
