import { test } from 'node:test'
import assert from 'node:assert/strict'
import { allocate, format, percentOf } from '../shop/money.mjs'

test('percentOf rounds half up', () => {
  assert.equal(percentOf(1005, 10), 101)
  assert.equal(percentOf(1000, 12.5), 125)
  assert.throws(() => percentOf(100, 101), { code: 'BAD_AMOUNT' })
})

test('allocate keeps the total and favours the largest remainders', () => {
  assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33])
  assert.deepEqual(allocate(10, [1, 3]), [3, 7])
  assert.throws(() => allocate(10, [0, 0]), { code: 'BAD_WEIGHTS' })
  assert.throws(() => allocate(10, []), { code: 'BAD_WEIGHTS' })
})

test('format writes dollars', () => {
  assert.equal(format(123405), '$1,234.05')
  assert.equal(format(-50), '-$0.50')
})
