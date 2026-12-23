import { test } from 'node:test'
import assert from 'node:assert/strict'
import { refund } from '../shop/refunds.mjs'

// Hand-built orders keep the expected cents obvious.
function order(overrides = {}) {
  return {
    id: 'o',
    status: 'paid',
    lines: [
      { sku: 'A', qty: 3, paid: 100 },
      { sku: 'B', qty: 1, paid: 50 }
    ],
    shipping: 25,
    total: 175,
    refunds: [],
    ...overrides
  }
}

test('only paid, shipped and delivered orders are refundable', () => {
  for (const status of ['paid', 'shipped', 'delivered']) {
    const result = refund(order({ status }), [{ sku: 'B', qty: 1 }], 7)
    assert.equal(result.amount, 50)
  }
  for (const status of ['pending', 'cancelled', 'refunded', undefined]) {
    assert.throws(() => refund(order({ status }), [{ sku: 'B', qty: 1 }], 7), { code: 'NOT_REFUNDABLE' })
  }
})

test('not refundable is reported before item validation', () => {
  assert.throws(() => refund(order({ status: 'pending' }), [], 7), { code: 'NOT_REFUNDABLE' })
  assert.throws(() => refund(order({ status: 'cancelled' }), [{ sku: 'ZZ', qty: 0 }], 7), {
    code: 'NOT_REFUNDABLE'
  })
})

test('quantities must be positive safe integers', () => {
  const bad = [0, -1, 1.5, NaN, Infinity, '1', null, undefined, Number.MAX_SAFE_INTEGER + 1]
  for (const qty of bad) {
    assert.throws(() => refund(order(), [{ sku: 'A', qty }], 7), { code: 'BAD_QTY' }, String(qty))
  }
  assert.equal(refund(order(), [{ sku: 'A', qty: 1 }], 7).amount, 34)
})

test('an empty item list is BAD_QTY', () => {
  assert.throws(() => refund(order(), [], 7), { code: 'BAD_QTY' })
})

test('all items are validated before the sku lookup', () => {
  assert.throws(() => refund(order(), [{ sku: 'ZZ', qty: 1 }, { sku: 'A', qty: 0 }], 7), { code: 'BAD_QTY' })
})

test('an unknown sku throws UNKNOWN_SKU carrying the sku', () => {
  assert.throws(
    () => refund(order(), [{ sku: 'ZZ', qty: 1 }], 7),
    (error) => error.code === 'UNKNOWN_SKU' && error.sku === 'ZZ'
  )
})

test('refunding exactly the bought quantity works, one more is BAD_QTY', () => {
  assert.equal(refund(order(), [{ sku: 'A', qty: 3 }], 7).amount, 100)
  assert.throws(() => refund(order(), [{ sku: 'A', qty: 4 }], 7), { code: 'BAD_QTY' })
  assert.throws(() => refund(order(), [{ sku: 'B', qty: 2 }], 7), { code: 'BAD_QTY' })
})

test('earlier refunds count against the bought quantity, exactly at the limit', () => {
  const prior = order({
    refunds: [
      { at: 1, amount: 34, items: [{ sku: 'A', qty: 1 }], shipping: false },
      { at: 2, amount: 33, items: [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 0 }], shipping: false }
    ]
  })
  assert.equal(refund(prior, [{ sku: 'A', qty: 1 }], 7).amount, 33)
  assert.throws(() => refund(prior, [{ sku: 'A', qty: 2 }], 7), { code: 'BAD_QTY' })
  // Other skus are not affected by refunds of A.
  assert.equal(refund(prior, [{ sku: 'B', qty: 1 }], 7).amount, 50)
})

test('repeated skus in one request are added together', () => {
  const result = refund(order(), [{ sku: 'A', qty: 1 }, { sku: 'A', qty: 1 }], 7)
  assert.equal(result.amount, 67)
  assert.deepEqual(result.order.refunds[0].items, [{ sku: 'A', qty: 2 }])
  assert.throws(() => refund(order(), [{ sku: 'A', qty: 2 }, { sku: 'A', qty: 2 }], 7), { code: 'BAD_QTY' })
})

test('rounding leftovers stay with the same units, earliest units first', () => {
  // 100 over 3 units is 34, 33, 33.
  let current = order()
  const amounts = []
  for (let i = 0; i < 3; i += 1) {
    const result = refund(current, [{ sku: 'A', qty: 1 }], 10 + i)
    amounts.push(result.amount)
    current = result.order
  }
  assert.deepEqual(amounts, [34, 33, 33])
  assert.equal(refund(order(), [{ sku: 'A', qty: 2 }], 7).amount, 67)

  const afterFirst = refund(order(), [{ sku: 'A', qty: 1 }], 7).order
  assert.equal(refund(afterFirst, [{ sku: 'A', qty: 2 }], 8).amount, 66)
})

test('the refund record holds time, amount, items and the shipping flag', () => {
  const result = refund(order(), [{ sku: 'B', qty: 1 }, { sku: 'A', qty: 2 }], 1234)
  assert.equal(result.amount, 117)
  assert.deepEqual(result.order.refunds, [
    {
      at: 1234,
      amount: 117,
      items: [
        { sku: 'B', qty: 1 },
        { sku: 'A', qty: 2 }
      ],
      shipping: false
    }
  ])
})

test('shipping is refunded only once every unit of every line is refunded', () => {
  const partial = refund(order(), [{ sku: 'A', qty: 3 }], 7)
  assert.equal(partial.amount, 100)
  assert.equal(partial.order.refunds[0].shipping, false)

  const everything = refund(order(), [{ sku: 'A', qty: 3 }, { sku: 'B', qty: 1 }], 7)
  assert.equal(everything.amount, 175)
  assert.equal(everything.order.refunds[0].shipping, true)

  // One unit short on the first line.
  const short = refund(order(), [{ sku: 'A', qty: 2 }, { sku: 'B', qty: 1 }], 7)
  assert.equal(short.amount, 117)
  assert.equal(short.order.refunds[0].shipping, false)

  // One unit short on the last line.
  const other = order({ lines: [{ sku: 'A', qty: 3, paid: 100 }, { sku: 'B', qty: 2, paid: 50 }], total: 175 })
  const shortB = refund(other, [{ sku: 'A', qty: 3 }, { sku: 'B', qty: 1 }], 7)
  assert.equal(shortB.amount, 125)
  assert.equal(shortB.order.refunds[0].shipping, false)
})

test('earlier refunds complete the order and shipping goes with the last unit', () => {
  const first = refund(order(), [{ sku: 'A', qty: 3 }], 7)
  const second = refund(first.order, [{ sku: 'B', qty: 1 }], 8)
  assert.equal(second.amount, 75)
  assert.equal(second.order.refunds[1].shipping, true)
  assert.equal(second.order.refunds.length, 2)
})

test('shipping is never refunded twice', () => {
  const prior = order({
    refunds: [{ at: 1, amount: 25, items: [{ sku: 'A', qty: 2 }], shipping: true }]
  })
  const result = refund(prior, [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 1 }], 7)
  assert.equal(result.amount, 83)
  assert.equal(result.order.refunds[1].shipping, false)
})

test('a refund with shipping works when the shipping is zero', () => {
  const free = order({ shipping: 0, total: 150 })
  const result = refund(free, [{ sku: 'A', qty: 3 }, { sku: 'B', qty: 1 }], 7)
  assert.equal(result.amount, 150)
  assert.equal(result.order.refunds[0].shipping, true)
})

test('all refunds together never exceed the order total', () => {
  const capped = order({ total: 120 })
  const result = refund(capped, [{ sku: 'A', qty: 3 }, { sku: 'B', qty: 1 }], 7)
  assert.equal(result.amount, 120)
  assert.equal(result.order.refunds[0].amount, 120)

  const exact = order({ total: 175 })
  assert.equal(refund(exact, [{ sku: 'A', qty: 3 }, { sku: 'B', qty: 1 }], 7).amount, 175)

  const prior = order({
    total: 175,
    refunds: [{ at: 1, amount: 100, items: [{ sku: 'A', qty: 1 }], shipping: false }]
  })
  assert.equal(refund(prior, [{ sku: 'A', qty: 2 }], 7).amount, 66)
  const tight = order({
    total: 150,
    refunds: [{ at: 1, amount: 100, items: [{ sku: 'A', qty: 1 }], shipping: false }]
  })
  assert.equal(refund(tight, [{ sku: 'A', qty: 2 }], 7).amount, 50)
  const none = order({
    total: 100,
    refunds: [{ at: 1, amount: 100, items: [{ sku: 'A', qty: 1 }], shipping: false }]
  })
  assert.equal(refund(none, [{ sku: 'A', qty: 1 }], 7).amount, 0)
})

test('orders without a refunds list work and inputs are not mutated', () => {
  const plain = order()
  delete plain.refunds
  const snapshot = JSON.stringify(plain)
  const items = [{ sku: 'A', qty: 1 }]
  const itemsSnapshot = JSON.stringify(items)
  const result = refund(plain, items, 9)
  assert.equal(result.amount, 34)
  assert.equal(JSON.stringify(plain), snapshot)
  assert.equal(JSON.stringify(items), itemsSnapshot)
  assert.equal(result.order.refunds.length, 1)
  assert.equal(result.order.status, 'paid')
  assert.notEqual(result.order, plain)

  const withRefunds = order()
  const again = refund(withRefunds, items, 9)
  assert.equal(withRefunds.refunds.length, 0)
  assert.equal(again.order.refunds.length, 1)
})

test('a line with a single unit refunds exactly what was paid', () => {
  const single = order({ lines: [{ sku: 'A', qty: 1, paid: 101 }], shipping: 0, total: 101 })
  assert.equal(refund(single, [{ sku: 'A', qty: 1 }], 7).amount, 101)
  const zero = order({ lines: [{ sku: 'A', qty: 2, paid: 1 }, { sku: 'B', qty: 1, paid: 50 }], total: 76 })
  const first = refund(zero, [{ sku: 'A', qty: 1 }], 7)
  assert.equal(first.amount, 1)
  assert.equal(refund(first.order, [{ sku: 'A', qty: 1 }], 8).amount, 0)
})
