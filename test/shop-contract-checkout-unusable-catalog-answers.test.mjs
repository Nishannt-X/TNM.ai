import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ShopError } from '../shop/errors.mjs'
import { checkout } from '../shop/orders.mjs'

// Rule: checkout never trusts what the catalog hands back. Whatever the catalog
// gives for a sku (nothing, null, a number, text, a list, a product whose price is
// missing, text, NaN, infinite, negative, fractional or too big), and whenever the
// amounts of the lines, once added up, cannot be held exactly as whole cents,
// checkout refuses the order with a ShopError that has a code. It never crashes
// with a raw JavaScript error, never prices with a coerced or lost value, and a
// refused checkout holds no stock.

const M = Number.MAX_SAFE_INTEGER // 9007199254740991
const NOW = 1000

// Deterministic pseudo random numbers (no clock, no Math.random).
function makeRandom(seed) {
  let state = seed >>> 0
  return (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % limit
  }
}

function describe(value) {
  if (typeof value === 'symbol') return 'a symbol'
  if (typeof value === 'bigint') return `the bigint ${value}n`
  if (typeof value === 'function') return 'a function'
  if (Array.isArray(value)) return `an array of ${value.length}`
  if (typeof value === 'string') return `the string "${value}"`
  if (typeof value === 'object' && value !== null) return 'an object'
  return String(value)
}

// Runs fn and reports how it ended: 'returned', 'shop-error:<code>' or 'raw:<name>'.
function outcome(fn) {
  try {
    fn()
  } catch (error) {
    if (error instanceof ShopError && typeof error.code === 'string' && error.code !== '') {
      return `shop-error:${error.code}`
    }
    return `raw:${error?.name ?? typeof error}`
  }
  return 'returned'
}

// An inventory that records what is still held: reserve adds, release removes.
function makeInventory() {
  const held = new Set()
  return {
    held,
    reserve(id) {
      held.add(id)
    },
    release(id) {
      held.delete(id)
    }
  }
}

// A catalog that answers each sku from `answers` (a map of sku -> whatever get returns).
const catalogOf = (answers) => ({ get: (sku) => answers[sku] })

function run(lines, answers, extra = {}) {
  const inventory = makeInventory()
  let order
  const result = outcome(() => {
    order = checkout({
      id: 'o',
      cart: { lines },
      catalog: catalogOf(answers),
      inventory,
      now: NOW,
      shipping: { weightGrams: 1000 },
      ...extra
    })
  })
  return { result, order, inventory }
}

function assertRefused(label, run1) {
  assert.ok(
    run1.result.startsWith('shop-error:'),
    `checkout with ${label} must be refused with a ShopError that has a code, got ${run1.result}`
  )
  assert.equal(run1.inventory.held.size, 0, `checkout with ${label} was refused, so it must hold no stock`)
}

const BAD_PRODUCTS = [
  undefined,
  null,
  0,
  1,
  500,
  NaN,
  true,
  false,
  '',
  'A',
  '5',
  [],
  [{ price: 5 }],
  () => ({ price: 5 }),
  Symbol('p'),
  10n
]

const BAD_PRICES = [
  undefined,
  null,
  '5',
  '',
  ' 5 ',
  '0x10',
  '1e2',
  'abc',
  NaN,
  Infinity,
  -Infinity,
  -1,
  -500,
  -0.5,
  0.5,
  1.5,
  500.25,
  2 ** 53,
  2 ** 60,
  1e300,
  true,
  false,
  [],
  [5],
  ['5'],
  {},
  { valueOf: () => 5 },
  new Number(5),
  () => 5,
  Symbol('price'),
  5n,
  0n
]

test('rule: a good checkout still works, so the refusals are not blanket', () => {
  const { result, order, inventory } = run([{ sku: 'A', qty: 2 }, { sku: 'B', qty: 1 }], {
    A: { price: 1000, taxable: true },
    B: { price: 250 }
  })
  assert.equal(result, 'returned', 'a checkout with usable products must return an order')
  assert.equal(order.status, 'pending', 'a good checkout returns a pending order')
  assert.equal(order.subtotal, 2250, 'a good checkout prices every line with the catalog price')
  assert.ok(inventory.held.has('o'), 'a good checkout holds the stock')
  const free = run([{ sku: 'A', qty: 1 }], { A: { price: 0 } })
  assert.equal(free.result, 'returned', 'a product priced at 0 is usable and must not be refused')
})

test('rule: a sku the catalog gives no usable product for is refused with a ShopError and holds no stock', () => {
  for (const product of BAD_PRODUCTS) {
    const label = `the catalog answering ${describe(product)} for a sku`
    assertRefused(label, run([{ sku: 'A', qty: 1 }], { A: product }))
    assertRefused(`${label} (second line)`, run([{ sku: 'A', qty: 1 }, { sku: 'B', qty: 1 }], { A: { price: 100 }, B: product }))
    assertRefused(`${label} (first of three lines)`, run([{ sku: 'B', qty: 2 }, { sku: 'A', qty: 1 }, { sku: 'A', qty: 3 }], { A: { price: 100 }, B: product }))
  }
})

test('rule: a product whose price is not a whole non-negative number of cents is refused, never priced', () => {
  for (const price of BAD_PRICES) {
    const label = `a product priced ${describe(price)}`
    for (const qty of [1, 3]) {
      assertRefused(`${label}, qty ${qty}`, run([{ sku: 'A', qty }], { A: { price } }))
    }
    assertRefused(`${label} on the second line`, run([{ sku: 'A', qty: 1 }, { sku: 'B', qty: 2 }], { A: { price: 100 }, B: { price } }))
    assertRefused(`${label} on the first line`, run([{ sku: 'B', qty: 2 }, { sku: 'A', qty: 1 }], { A: { price: 100 }, B: { price } }))
    assertRefused(`${label} with a coupon`, run([{ sku: 'A', qty: 1 }], { A: { price } }, { coupons: [{ code: 'X', type: 'fixed', value: 10 }] }))
  }
  assertRefused('a product with no price field at all', run([{ sku: 'A', qty: 1 }], { A: { name: 'Apple' } }))
})

test('rule: a price on a product never leaks into an order as anything but its own whole cents', () => {
  for (const price of [0, 1, 5, 499, 500, 99999, 2 ** 40, M]) {
    const { result, order } = run([{ sku: 'A', qty: 1 }], { A: { price } })
    if (result !== 'returned') {
      assert.ok(result.startsWith('shop-error:'), `price ${price} must be returned or refused with a ShopError, got ${result}`)
      continue
    }
    assert.equal(order.subtotal, price, `a single line priced ${price} must have a subtotal of exactly ${price}`)
    for (const line of order.lines) {
      assert.ok(Number.isSafeInteger(line.price) && Number.isSafeInteger(line.amount), `the line priced ${price} must hold whole cents only`)
    }
  }
})

test('rule: lines whose amounts are each safe but add up past the safe integer range are refused, holding nothing', () => {
  const cases = [
    [M, 1],
    [M, M],
    [M, M - 1, M - 2],
    [2 ** 52, 2 ** 52],
    [2 ** 52, 2 ** 52 + 1],
    [M - 1, 2],
    [1, M],
    [3, M - 1, 1],
    [M - 5, 3, 3],
    [2 ** 51, 2 ** 51, 2 ** 51, 2 ** 51],
    [M, 0, 0, 1],
    [2 ** 52 - 1, 2 ** 52, 1]
  ]
  for (const prices of cases) {
    const lines = prices.map((_, index) => ({ sku: `S${index}`, qty: 1 }))
    const answers = {}
    prices.forEach((price, index) => {
      answers[`S${index}`] = { price }
    })
    assertRefused(`line prices [${prices.join(', ')}] adding up to more than ${M}`, run(lines, answers))
    // The same sum, reached as one sku repeated over several lines.
    const repeated = run(
      prices.map(() => ({ sku: 'R', qty: 1 })),
      { R: { price: prices[0] } }
    )
    const repeatedSum = prices.length * prices[0]
    if (!Number.isSafeInteger(repeatedSum)) {
      assertRefused(`${prices.length} lines of one sku priced ${prices[0]} adding up to ${BigInt(prices.length) * BigInt(prices[0])}`, repeated)
    }
  }
})

test('rule: a line amount (price times qty) that is not a safe integer is refused, holding nothing', () => {
  const cases = [
    [M, 2],
    [2 ** 52, 2],
    [2 ** 40, 2 ** 14],
    [2 ** 26, 2 ** 27],
    [3, M],
    [M, 99],
    [1e15, 10],
    [94906267, 94906267]
  ]
  for (const [price, qty] of cases) {
    assertRefused(`price ${price} times qty ${qty} (more than ${M})`, run([{ sku: 'A', qty }], { A: { price } }))
    assertRefused(`price ${price} times qty ${qty} on a later line`, run([{ sku: 'B', qty: 1 }, { sku: 'A', qty }], { A: { price }, B: { price: 100 } }))
  }
})

test('rule: sums of generated lines are exact: a sum that fits is returned exactly, one that does not is refused', () => {
  const random = makeRandom(20260101)
  let refused = 0
  let returned = 0
  for (let i = 0; i < 400; i++) {
    const count = 1 + random(6)
    const prices = []
    let exact = 0n
    for (let j = 0; j < count; j++) {
      // Mix of tiny, medium and enormous prices, all safe on their own.
      const kind = random(3)
      const price = kind === 0 ? 5000 + random(1000) : kind === 1 ? random(2 ** 30) * random(2 ** 20) : M - random(2 ** 30) * random(4)
      prices.push(Math.min(M, price))
      exact += BigInt(prices[j])
    }
    const lines = prices.map((_, index) => ({ sku: `S${index}`, qty: 1 }))
    const answers = {}
    prices.forEach((price, index) => {
      answers[`S${index}`] = { price }
    })
    const attempt = run(lines, answers)
    if (exact > BigInt(M)) {
      refused++
      assertRefused(`line prices [${prices.join(', ')}] whose exact sum ${exact} is more than ${M}`, attempt)
    } else {
      returned++
      assert.equal(attempt.result, 'returned', `line prices [${prices.join(', ')}] add up to ${exact}, which fits, so checkout must return an order`)
      assert.equal(BigInt(attempt.order.subtotal), exact, `the subtotal of [${prices.join(', ')}] must be exactly ${exact}`)
      const paid = attempt.order.lines.reduce((total, line) => total + BigInt(line.amount), 0n)
      assert.equal(paid, exact, `the line amounts of [${prices.join(', ')}] must add up to exactly ${exact}`)
    }
  }
  assert.ok(refused > 50 && returned > 50, `the generated cases must cover both sides (refused ${refused}, returned ${returned})`)
})

test('rule: shipping and tax added on top of a subtotal at the edge of the safe range never produce a lost cent', () => {
  for (const subtotal of [M - 600, M - 500, M - 1, M]) {
    for (const weightGrams of [1, 1000, 1001, 5000]) {
      const attempt = run([{ sku: 'A', qty: 1 }], { A: { price: subtotal } }, { shipping: { weightGrams, express: true } })
      if (attempt.result !== 'returned') {
        assertRefused(`a subtotal of ${subtotal} with express shipping of ${weightGrams} g`, attempt)
        continue
      }
      const order = attempt.order
      const exact = BigInt(order.subtotal) - BigInt(order.discount) + BigInt(order.tax) + BigInt(order.shipping)
      assert.ok(Number.isSafeInteger(order.total), `the total of subtotal ${subtotal} must be a safe integer`)
      assert.equal(BigInt(order.total), exact, `the total of subtotal ${subtotal} must be exactly subtotal - discount + tax + shipping`)
    }
  }
})
