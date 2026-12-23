import { test } from 'node:test'
import assert from 'node:assert/strict'
import { refund } from '../shop/refunds.mjs'

function order(overrides = {}) {
  return {
    id: 'o',
    status: 'paid',
    lines: [{ sku: 'A', qty: 2, paid: 101 }],
    shipping: 7,
    total: 108,
    refunds: [],
    ...overrides
  }
}

const ITEMS = [{ sku: 'A', qty: 1 }]

function code(call) {
  try {
    call()
  } catch (error) {
    assert.equal(error.name, 'ShopError')
    assert.equal(typeof error.code, 'string')
    return error.code
  }
  assert.fail('expected a ShopError')
}

test('a Symbol or null-prototype sku in items is a coded ShopError', () => {
  assert.ok(['BAD_SKU', 'UNKNOWN_SKU'].includes(code(() => refund(order(), [{ sku: Symbol('x'), qty: 1 }], 1))))
  assert.ok(['BAD_SKU', 'UNKNOWN_SKU'].includes(code(() => refund(order(), [{ sku: Object.create(null), qty: 1 }], 1))))
})

test('a Symbol or null-prototype order.status is NOT_REFUNDABLE', () => {
  assert.equal(code(() => refund(order({ status: Symbol('s') }), ITEMS, 1)), 'NOT_REFUNDABLE')
  assert.equal(code(() => refund(order({ status: Object.create(null) }), ITEMS, 1)), 'NOT_REFUNDABLE')
})
