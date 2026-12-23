import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addItem, createCart } from '../shop/cart.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { createInventory } from '../shop/inventory.mjs'
import { checkout, transition } from '../shop/orders.mjs'
import { refund } from '../shop/refunds.mjs'

function order(overrides = {}) {
  return {
    id: 'o',
    status: 'paid',
    lines: [
      { sku: 'A', qty: 3, paid: 101 },
      { sku: 'B', qty: 2, paid: 50 }
    ],
    shipping: 25,
    total: 176,
    refunds: [],
    ...overrides
  }
}

test('each unit is refunded at its own allocated price, in unit order', () => {
  // 101 over 3 units is 34, 34, 33.
  let current = order()
  const amounts = []
  for (let i = 0; i < 3; i += 1) {
    const result = refund(current, [{ sku: 'A', qty: 1 }], 10 + i)
    amounts.push(result.amount)
    current = result.order
  }
  assert.deepEqual(amounts, [34, 34, 33])
  const afterOne = refund(order(), [{ sku: 'A', qty: 1 }], 1).order
  assert.equal(refund(afterOne, [{ sku: 'A', qty: 2 }], 2).amount, 67)
  const afterTwo = refund(afterOne, [{ sku: 'A', qty: 1 }], 2).order
  assert.equal(refund(afterTwo, [{ sku: 'A', qty: 1 }], 3).amount, 33)
  assert.throws(() => refund(afterTwo, [{ sku: 'A', qty: 2 }], 3), { code: 'BAD_QTY' })
})

test('refunded units are summed over several earlier records', () => {
  const prior = order({
    refunds: [
      { at: 1, amount: 34, items: [{ sku: 'A', qty: 1 }], shipping: false },
      { at: 2, amount: 25, items: [{ sku: 'B', qty: 1 }], shipping: false },
      { at: 3, amount: 34, items: [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 0 }], shipping: false }
    ]
  })
  assert.equal(refund(prior, [{ sku: 'A', qty: 1 }], 7).amount, 33)
  assert.throws(() => refund(prior, [{ sku: 'A', qty: 2 }], 7), { code: 'BAD_QTY' })
  assert.equal(refund(prior, [{ sku: 'B', qty: 1 }], 7).amount, 25)
  assert.throws(() => refund(prior, [{ sku: 'B', qty: 2 }], 7), { code: 'BAD_QTY' })
})

test('shipping already refunded in any earlier record is not refunded again', () => {
  const prior = order({
    refunds: [
      { at: 1, amount: 34, items: [{ sku: 'A', qty: 1 }], shipping: false },
      { at: 2, amount: 50, items: [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 2 }], shipping: true },
      { at: 3, amount: 0, items: [], shipping: false }
    ]
  })
  const result = refund(prior, [{ sku: 'A', qty: 1 }], 7)
  assert.equal(result.amount, 33)
  assert.equal(result.order.refunds[3].shipping, false)
})

test('shipping goes out with the final units after earlier partial refunds in several records', () => {
  const prior = order({
    refunds: [
      { at: 1, amount: 34, items: [{ sku: 'A', qty: 1 }], shipping: false },
      { at: 2, amount: 25, items: [{ sku: 'B', qty: 1 }], shipping: false }
    ]
  })
  const result = refund(prior, [{ sku: 'A', qty: 2 }, { sku: 'B', qty: 1 }], 7)
  assert.equal(result.amount, 67 + 25 + 25)
  assert.equal(result.order.refunds[2].shipping, true)
  assert.equal(result.order.refunds.length, 3)
})

test('the cap counts the amounts of all earlier refunds', () => {
  const prior = order({
    total: 100,
    refunds: [
      { at: 1, amount: 30, items: [{ sku: 'A', qty: 1 }], shipping: false },
      { at: 2, amount: 20, items: [{ sku: 'B', qty: 1 }], shipping: false },
      { at: 3, amount: 10, items: [{ sku: 'B', qty: 0 }], shipping: false }
    ]
  })
  // Units are worth 34 + 34 = 68 but only 40 of the total is left.
  const result = refund(prior, [{ sku: 'A', qty: 2 }], 7)
  assert.equal(result.amount, 40)
  assert.equal(result.order.refunds[3].amount, 40)
  // Shipping added on the last units is capped as well.
  const last = refund(order({ total: 80 }), [{ sku: 'A', qty: 3 }, { sku: 'B', qty: 2 }], 7)
  assert.equal(last.amount, 80)
  assert.equal(last.order.refunds[0].shipping, true)
})

test('the record lists repeated skus once, at the position of their first mention', () => {
  const result = refund(order(), [{ sku: 'B', qty: 1 }, { sku: 'A', qty: 1 }, { sku: 'B', qty: 1 }], 5)
  assert.deepEqual(result.order.refunds[0].items, [
    { sku: 'B', qty: 2 },
    { sku: 'A', qty: 1 }
  ])
  assert.equal(result.amount, 50 + 34)
})

test('earlier records are kept unchanged and in order', () => {
  const first = { at: 1, amount: 34, items: [{ sku: 'A', qty: 1 }], shipping: false }
  const prior = order({ refunds: [first] })
  const result = refund(prior, [{ sku: 'B', qty: 1 }], 9)
  assert.equal(result.order.refunds.length, 2)
  assert.deepEqual(result.order.refunds[0], { at: 1, amount: 34, items: [{ sku: 'A', qty: 1 }], shipping: false })
  assert.deepEqual(result.order.refunds[1], { at: 9, amount: 25, items: [{ sku: 'B', qty: 1 }], shipping: false })
  assert.equal(prior.refunds.length, 1)
  assert.equal(result.order.total, 176)
  assert.equal(result.order.shipping, 25)
})

test('a failing request leaves no partial state and reports the offending sku', () => {
  const prior = order()
  assert.throws(
    () => refund(prior, [{ sku: 'A', qty: 1 }, { sku: 'NOPE', qty: 1 }], 7),
    (error) => error.code === 'UNKNOWN_SKU' && error.sku === 'NOPE'
  )
  assert.equal(prior.refunds.length, 0)
  assert.throws(() => refund(prior, [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 3 }], 7), { code: 'BAD_QTY' })
})

test('refunding a real checked-out order unit by unit returns exactly the total', () => {
  const catalog = createCatalog([
    { sku: 'A', name: 'Apple', price: 333, category: 'food', taxable: true },
    { sku: 'B', name: 'Bread', price: 199, category: 'food', taxable: false }
  ])
  const placed = checkout({
    id: 'o9',
    cart: addItem(addItem(createCart(), 'A', 3), 'B', 2),
    catalog,
    inventory: createInventory({ A: 9, B: 9 }),
    coupons: [{ code: 'TEN', type: 'fixed', value: 101 }],
    now: 0,
    taxRate: 0.0725,
    shipping: { weightGrams: 800 }
  })
  let current = transition(placed, 'pay', 1)
  let refunded = 0
  const flags = []
  for (const sku of ['A', 'B', 'A', 'B', 'A']) {
    const result = refund(current, [{ sku, qty: 1 }], 2)
    refunded += result.amount
    flags.push(result.order.refunds.at(-1).shipping)
    current = result.order
  }
  assert.deepEqual(flags, [false, false, false, false, true])
  assert.equal(refunded, placed.total)
  const sumPaid = placed.lines.reduce((total, line) => total + line.paid, 0)
  assert.equal(refunded, sumPaid + placed.shipping)
  assert.throws(() => refund(current, [{ sku: 'A', qty: 1 }], 3), { code: 'BAD_QTY' })
})
