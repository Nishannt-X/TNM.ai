import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transition } from '../shop/orders.mjs'

function badTransition(error) {
  return error.code === 'BAD_TRANSITION'
}

test('transition rejects inherited object property names as events', () => {
  assert.throws(() => transition({ status: 'pending', history: [] }, 'toString', 1), badTransition)
  for (const event of ['constructor', 'hasOwnProperty', '__proto__', 'valueOf']) {
    assert.throws(() => transition({ status: 'pending', history: [] }, event, 1), badTransition)
    assert.throws(() => transition({ status: 'paid', history: [] }, event, 1), badTransition)
  }
})

test('transition rejects inherited property names as the current status', () => {
  for (const status of ['toString', 'constructor', '__proto__']) {
    assert.throws(() => transition({ status, history: [] }, 'call', 1), badTransition)
    assert.throws(() => transition({ status, history: [] }, 'pay', 1), badTransition)
  }
})

test('transition still follows the real transitions', () => {
  const paid = transition({ status: 'pending', history: [] }, 'pay', 5)
  assert.equal(paid.status, 'paid')
  assert.deepEqual(paid.history, [{ from: 'pending', to: 'paid', at: 5 }])
})
