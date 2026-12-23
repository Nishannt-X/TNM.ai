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

function refused(call, label) {
  assert.throws(
    call,
    (error) => error.name === 'ShopError' && typeof error.code === 'string' && error.code !== '',
    label
  )
}

test('null, missing or malformed orders and items are refused with a coded ShopError', () => {
  refused(() => refund(null, ITEMS, 1), 'null order')
  refused(() => refund(undefined, ITEMS, 1), 'missing order')
  refused(() => refund(order(), null, 1), 'null items')
  refused(() => refund(order(), undefined, 1), 'missing items')
  refused(() => refund(order(), 5, 1), 'non-iterable items')
  refused(() => refund(order(), [null], 1), 'null item')
  refused(() => refund({ ...order(), lines: [null] }, ITEMS, 1), 'null line')
  refused(() => refund({ ...order(), lines: null }, ITEMS, 1), 'null lines')
  refused(() => refund({ ...order(), refunds: [null] }, ITEMS, 1), 'null refund record')
  refused(() => refund({ ...order(), refunds: [{ amount: 0 }] }, ITEMS, 1), 'record without items')
  refused(() => refund({ ...order(), refunds: [{ amount: 0, items: [null] }] }, ITEMS, 1), 'null record item')
})

test('a missing, NaN or text now is refused and never stored', () => {
  for (const now of [undefined, null, NaN, 'x', Infinity, -1]) {
    refused(() => refund(order(), ITEMS, now), String(now))
  }
  assert.equal(refund(order(), ITEMS, 0).order.refunds[0].at, 0)
})

test('bad order money or line quantities are refused', () => {
  const { shipping, ...noShipping } = order()
  const { total, ...noTotal } = order()
  refused(() => refund(noShipping, [{ sku: 'A', qty: 2 }], 1), 'missing shipping')
  refused(() => refund(noTotal, [{ sku: 'A', qty: 2 }], 1), 'missing total')
  refused(() => refund(order({ shipping: 1.5 }), ITEMS, 1), 'fractional shipping')
  refused(() => refund(order({ total: 'x' }), ITEMS, 1), 'text total')
  refused(() => refund(order({ lines: [{ sku: 'A', qty: 2.5, paid: 5 }] }), ITEMS, 1), 'fractional qty')
  refused(() => refund(order({ lines: [{ sku: 'A', qty: 2 ** 40, paid: 5 }] }), ITEMS, 1), 'oversized qty')
  refused(() => refund(order({ lines: [{ sku: 'A', qty: '2', paid: 5 }] }), ITEMS, 1), 'text qty')
  refused(() => refund(order({ lines: [{ sku: 'A', qty: 2, paid: null }] }), ITEMS, 1), 'null paid')
})

test('valid orders still refund as before', () => {
  const result = refund(order(), [{ sku: 'A', qty: 2 }], 5)
  assert.equal(result.amount, 108)
  assert.equal(result.order.refunds[0].shipping, true)
})
