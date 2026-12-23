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

const BUILT_INS = ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf']

test('built-in object names are never accepted as an order status', () => {
  for (const status of BUILT_INS) {
    assert.throws(() => refund(order({ status }), [{ sku: 'A', qty: 1 }], 7), { code: 'NOT_REFUNDABLE' }, status)
  }
})

test('built-in object names are unknown skus unless the order really has that sku', () => {
  for (const sku of BUILT_INS) {
    assert.throws(
      () => refund(order(), [{ sku, qty: 1 }], 7),
      (error) => error.code === 'UNKNOWN_SKU' && error.sku === sku,
      sku
    )
  }
  // An unknown name is refused even when an earlier refund record mentions it.
  const prior = order({ refunds: [{ at: 1, amount: 0, items: [{ sku: 'constructor', qty: 1 }], shipping: false }] })
  assert.throws(() => refund(prior, [{ sku: 'constructor', qty: 1 }], 7), { code: 'UNKNOWN_SKU' })
  assert.equal(refund(prior, [{ sku: 'A', qty: 1 }], 7).amount, 51)
})

test('a sku that happens to be named like a built-in refunds normally and independently', () => {
  const odd = order({
    lines: [
      { sku: 'toString', qty: 2, paid: 101 },
      { sku: 'constructor', qty: 1, paid: 10 }
    ],
    shipping: 5,
    total: 116
  })
  const first = refund(odd, [{ sku: 'toString', qty: 1 }], 1)
  assert.equal(first.amount, 51)
  assert.deepEqual(first.order.refunds[0].items, [{ sku: 'toString', qty: 1 }])
  const second = refund(first.order, [{ sku: 'toString', qty: 1 }, { sku: 'constructor', qty: 1 }], 2)
  assert.equal(second.amount, 50 + 10 + 5)
  assert.equal(second.order.refunds[1].shipping, true)
  assert.throws(() => refund(second.order, [{ sku: 'toString', qty: 1 }], 3), { code: 'BAD_QTY' })
})

test('refunded amounts are exact sums of cents beyond 2^53', () => {
  const paid = Number.MAX_SAFE_INTEGER
  const big = order({ lines: [{ sku: 'A', qty: 3, paid }], shipping: 0, total: paid })
  // 9007199254740991 over three units is ...331, ...330, ...330.
  const share = BigInt(paid) / 3n
  const first = BigInt(paid) - 2n * share
  assert.equal(first, share + 1n)
  const one = refund(big, [{ sku: 'A', qty: 1 }], 1)
  assert.equal(BigInt(one.amount), first)
  const two = refund(one.order, [{ sku: 'A', qty: 2 }], 2)
  assert.equal(BigInt(two.amount), 2n * share)
  assert.equal(BigInt(one.amount) + BigInt(two.amount), BigInt(paid))
  assert.equal(two.order.refunds[1].shipping, true)
})

test('the cap leaves exactly the unrefunded cents when earlier refunds are huge', () => {
  const total = Number.MAX_SAFE_INTEGER
  const prior = order({
    lines: [{ sku: 'A', qty: 2, paid: total }],
    shipping: 0,
    total,
    refunds: [{ at: 1, amount: total - 5, items: [{ sku: 'A', qty: 1 }], shipping: false }]
  })
  assert.equal(refund(prior, [{ sku: 'A', qty: 1 }], 2).amount, 5)
})
