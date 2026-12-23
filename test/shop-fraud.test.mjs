import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ShopError } from '../shop/errors.mjs'
import { scoreOrder } from '../shop/fraud.mjs'

const NOW = 10000000
const HOUR = 3600000
const OLD = NOW - 24 * HOUR

function codeOf(fn) {
  try {
    fn()
  } catch (error) {
    assert.ok(error instanceof ShopError, `not a ShopError: ${error}`)
    assert.equal(typeof error.code, 'string')
    return error.code
  }
  return undefined
}

const paidOrders = (...totals) => totals.map((total, i) => ({ id: `h${i}`, status: 'paid', total, createdAt: OLD - i }))
const recentOrders = (count, status = 'paid') =>
  Array.from({ length: count }, (_, i) => ({ id: `r${i}`, status, total: 1000, createdAt: NOW - 1000 * (i + 1) }))

test('scoreOrder returns { score, reasons, action } and a calm order approves with score 0', () => {
  const result = scoreOrder({ total: 1000 }, paidOrders(1000, 1000, 1000), NOW)
  assert.deepEqual(result, { score: 0, reasons: [], action: 'approve' })
})

test('scoreOrder does not mutate its arguments', () => {
  const order = Object.freeze({ id: 'o', total: 100000 })
  const history = Object.freeze(paidOrders(1000, 1000, 1000).map((entry) => Object.freeze(entry)))
  assert.equal(scoreOrder(order, history, NOW).score, 40)
})

test('HIGH_TOTAL adds 40 only when the total is above 5 times the average paid order', () => {
  const history = paidOrders(1000, 1000, 1000)
  assert.deepEqual(scoreOrder({ total: 5001 }, history, NOW), { score: 40, reasons: ['HIGH_TOTAL'], action: 'review' })
  assert.deepEqual(scoreOrder({ total: 5000 }, history, NOW), { score: 0, reasons: [], action: 'approve' })
  assert.deepEqual(scoreOrder({ total: 4999 }, history, NOW), { score: 0, reasons: [], action: 'approve' })
})

test('HIGH_TOTAL uses the exact average, not a rounded one', () => {
  // average 1000/3 = 333.33..., five times is 1666.66...
  const history = paidOrders(333, 333, 334)
  const third = paidOrders(0, 0, 1000)
  assert.deepEqual(scoreOrder({ total: 1667 }, third, NOW).reasons, ['HIGH_TOTAL'])
  assert.deepEqual(scoreOrder({ total: 1666 }, third, NOW).reasons, [])
  assert.deepEqual(scoreOrder({ total: 1667 }, history, NOW).reasons, ['HIGH_TOTAL'])
  assert.deepEqual(scoreOrder({ total: 1666 }, history, NOW).reasons, [])
})

test('HIGH_TOTAL needs at least 3 past orders: 2 never trigger, 3 do', () => {
  assert.deepEqual(scoreOrder({ total: 1000000 }, paidOrders(1000, 1000), NOW).reasons, [])
  assert.deepEqual(scoreOrder({ total: 1000000 }, paidOrders(1000), NOW).reasons, [])
  assert.deepEqual(scoreOrder({ total: 1000000 }, paidOrders(1000, 1000, 1000), NOW).reasons, ['HIGH_TOTAL'])
  assert.deepEqual(scoreOrder({ total: 1000000 }, paidOrders(1000, 1000, 1000, 1000), NOW).reasons, ['HIGH_TOTAL'])
})

test('HIGH_TOTAL averages only paid orders (paid, shipped, delivered), not pending or cancelled', () => {
  const make = (status, total) => ({ status, total, createdAt: OLD })
  const history = [make('paid', 1000), make('shipped', 1000), make('delivered', 1000), make('cancelled', 900000), make('pending', 900000)]
  assert.deepEqual(scoreOrder({ total: 5001 }, history, NOW).reasons, ['HIGH_TOTAL'])
  assert.deepEqual(scoreOrder({ total: 5000 }, history, NOW).reasons, [])
  const short = [make('paid', 1000), make('paid', 1000), make('cancelled', 1000), make('pending', 1000)]
  assert.deepEqual(scoreOrder({ total: 1000000 }, short, NOW).reasons, [])
})

test('HIGH_TOTAL is exact for huge totals', () => {
  const big = Number.MAX_SAFE_INTEGER
  const history = paidOrders(big, big, big)
  assert.deepEqual(scoreOrder({ total: big }, history, NOW).reasons, [])
  const small = paidOrders(1, 1, 2)
  assert.deepEqual(scoreOrder({ total: 7 }, small, NOW).reasons, ['HIGH_TOTAL'])
  assert.deepEqual(scoreOrder({ total: 6 }, small, NOW).reasons, [])
  // average 4/3, five times is 20/3 = 6.67
})

test('HIGH_TOTAL ignores a history entry that is the order itself', () => {
  const history = [...paidOrders(1000, 1000), { id: 'me', status: 'paid', total: 1000, createdAt: OLD }]
  assert.deepEqual(scoreOrder({ id: 'me', total: 1000000 }, history, NOW).reasons, [])
  assert.deepEqual(scoreOrder({ id: 'other', total: 1000000 }, history, NOW).reasons, ['HIGH_TOTAL'])
})

test('VELOCITY adds 30 for 3 or more orders in the last hour, and 2 do not', () => {
  assert.deepEqual(scoreOrder({ total: 1000 }, recentOrders(3), NOW), { score: 30, reasons: ['VELOCITY'], action: 'approve' })
  assert.deepEqual(scoreOrder({ total: 1000 }, recentOrders(4), NOW).reasons, ['VELOCITY'])
  assert.deepEqual(scoreOrder({ total: 1000 }, recentOrders(2), NOW), { score: 0, reasons: [], action: 'approve' })
  assert.deepEqual(scoreOrder({ total: 1000 }, recentOrders(0), NOW).reasons, [])
})

test('VELOCITY counts orders of any status', () => {
  assert.deepEqual(scoreOrder({ total: 1000 }, recentOrders(3, 'cancelled'), NOW).reasons, ['VELOCITY'])
  assert.deepEqual(scoreOrder({ total: 1000 }, recentOrders(3, 'pending'), NOW).reasons, ['VELOCITY'])
})

test('VELOCITY window: just under an hour old counts, exactly an hour old does not, and the future does not', () => {
  const at = (age) => ({ status: 'paid', total: 1000, createdAt: NOW - age })
  assert.deepEqual(scoreOrder({ total: 1000 }, [at(0), at(1), at(HOUR - 1)], NOW).reasons, ['VELOCITY'])
  assert.deepEqual(scoreOrder({ total: 1000 }, [at(0), at(1), at(HOUR)], NOW).reasons, [])
  assert.deepEqual(scoreOrder({ total: 1000 }, [at(0), at(1), at(HOUR + 1)], NOW).reasons, [])
  assert.deepEqual(scoreOrder({ total: 1000 }, [at(0), at(1), at(-1)], NOW).reasons, [])
})

test('VELOCITY does not count this order itself when it is in the history', () => {
  const history = [...recentOrders(2), { id: 'me', status: 'pending', total: 1000, createdAt: NOW }]
  assert.deepEqual(scoreOrder({ id: 'me', total: 1000 }, history, NOW).reasons, [])
  assert.deepEqual(scoreOrder({ id: 'you', total: 1000 }, history, NOW).reasons, ['VELOCITY'])
})

test('BIG_FIRST_ORDER adds 25 for a first order of 50000 cents or more', () => {
  assert.deepEqual(scoreOrder({ total: 50000 }, [], NOW), { score: 25, reasons: ['BIG_FIRST_ORDER'], action: 'approve' })
  assert.deepEqual(scoreOrder({ total: 50001 }, [], NOW).reasons, ['BIG_FIRST_ORDER'])
  assert.deepEqual(scoreOrder({ total: 49999 }, [], NOW), { score: 0, reasons: [], action: 'approve' })
  assert.deepEqual(scoreOrder({ total: 0 }, [], NOW).reasons, [])
})

test('BIG_FIRST_ORDER does not apply when there is any past order', () => {
  assert.deepEqual(scoreOrder({ total: 50000 }, paidOrders(100), NOW).reasons, [])
  assert.deepEqual(scoreOrder({ total: 50000 }, [{ status: 'cancelled', total: 1, createdAt: OLD }], NOW).reasons, [])
  assert.deepEqual(scoreOrder({ id: 'me', total: 50000 }, [{ id: 'me', status: 'pending', total: 50000, createdAt: NOW }], NOW).reasons, ['BIG_FIRST_ORDER'])
})

test('action is approve below 40, review from 40, block from 70', () => {
  const calm = paidOrders(1000, 1000, 1000)
  assert.equal(scoreOrder({ total: 1000 }, [], NOW).action, 'approve')
  assert.equal(scoreOrder({ total: 50000 }, [], NOW).action, 'approve') // 25
  assert.equal(scoreOrder({ total: 1000 }, recentOrders(3), NOW).action, 'approve') // 30
  const review = scoreOrder({ total: 5001 }, calm, NOW) // 40
  assert.equal(review.score, 40)
  assert.equal(review.action, 'review')
  const block = scoreOrder({ total: 5001 }, [...calm, ...recentOrders(3)], NOW) // 70
  assert.deepEqual(block, { score: 70, reasons: ['HIGH_TOTAL', 'VELOCITY'], action: 'block' })
})

test('scoreOrder sums reasons in a fixed order: HIGH_TOTAL then VELOCITY', () => {
  const history = [...paidOrders(100, 100, 100), ...recentOrders(3).map((entry) => ({ ...entry, total: 100 }))]
  const result = scoreOrder({ total: 100000 }, history, NOW)
  assert.deepEqual(result.reasons, ['HIGH_TOTAL', 'VELOCITY'])
  assert.equal(result.score, 70)
})

test('scoreOrder refuses bad orders with a ShopError code', () => {
  for (const order of [undefined, null, 5, 'x', [], true]) {
    assert.equal(codeOf(() => scoreOrder(order, [], NOW)), 'BAD_ORDER', String(order))
  }
  for (const total of [undefined, null, '100', -1, 1.5, NaN, Infinity, 2 ** 53, {}]) {
    assert.equal(codeOf(() => scoreOrder({ total }, [], NOW)), 'BAD_AMOUNT', String(total))
  }
})

test('scoreOrder refuses bad history with a ShopError code', () => {
  for (const history of [undefined, null, 'x', 5, {}, { length: 0 }]) {
    assert.equal(codeOf(() => scoreOrder({ total: 100 }, history, NOW)), 'BAD_HISTORY', String(history))
  }
  for (const entry of [undefined, null, 5, 'x', []]) {
    assert.equal(codeOf(() => scoreOrder({ total: 100 }, [entry], NOW)), 'BAD_HISTORY', String(entry))
  }
  assert.equal(codeOf(() => scoreOrder({ total: 100 }, new Array(2), NOW)), 'BAD_HISTORY')
  for (const status of [undefined, null, '', 5]) {
    assert.equal(codeOf(() => scoreOrder({ total: 100 }, [{ status, total: 1, createdAt: OLD }], NOW)), 'BAD_HISTORY', String(status))
  }
  for (const total of [undefined, null, '1', -1, 1.5, NaN, Infinity]) {
    assert.equal(codeOf(() => scoreOrder({ total: 100 }, [{ status: 'paid', total, createdAt: OLD }], NOW)), 'BAD_AMOUNT', String(total))
  }
  for (const createdAt of [undefined, null, '5', NaN, Infinity, -Infinity]) {
    assert.equal(codeOf(() => scoreOrder({ total: 100 }, [{ status: 'paid', total: 1, createdAt }], NOW)), 'BAD_TIME', String(createdAt))
  }
})

test('scoreOrder refuses a bad now with BAD_TIME', () => {
  for (const now of [undefined, null, '10', NaN, Infinity, -Infinity, {}]) {
    assert.equal(codeOf(() => scoreOrder({ total: 100 }, [], now)), 'BAD_TIME', String(now))
  }
})
