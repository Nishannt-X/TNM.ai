import { test } from 'node:test'
import assert from 'node:assert/strict'
import { roundHalfUp } from '../shop/money.mjs'

test('roundHalfUp rounds a value just below half a cent down despite float noise', () => {
  assert.equal(roundHalfUp(0.49999999999999994), 0)
  assert.equal(roundHalfUp(1.4999999999999998), 1)
})

test('roundHalfUp still rounds exact halves up and leaves whole cents alone', () => {
  assert.equal(roundHalfUp(0.5), 1)
  assert.equal(roundHalfUp(2.5), 3)
  assert.equal(roundHalfUp(0), 0)
  assert.equal(roundHalfUp(7), 7)
})
