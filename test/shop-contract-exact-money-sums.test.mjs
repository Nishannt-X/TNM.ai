import { test } from 'node:test'
import assert from 'node:assert/strict'
import { taxFor } from '../shop/tax.mjs'

// Rule: adding up money never loses a cent. A total that is rounded afterwards
// (tax on the taxable lines) is decided by the exact sum of the cents, however
// large the amounts are, in whatever order they are added, and however the
// total is split into lines. A running total in floating point silently drops
// cents once it passes 2^53, and that single lost cent can flip the one
// half-up rounding at the end.
//
// Every test compares the shop to an exact integer (BigInt) oracle.

const MAX = Number.MAX_SAFE_INTEGER // 9007199254740991

// Deterministic pseudo random numbers (no clock, no Math.random).
function makeRandom(seed) {
  let state = seed >>> 0
  return (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % limit
  }
}

// [numerator, denominator, rate as the shop receives it]
const RATES = [
  [0n, 1n, 0],
  [1n, 1000n, 0.001],
  [1n, 10n, 0.1],
  [825n, 10000n, 0.0825],
  [1n, 4n, 0.25],
  [1n, 2n, 0.5],
  [7n, 10n, 0.7],
  [1n, 1n, 1],
]

// Exact tax: round half up of (taxable sum * rate), computed with integers only.
function oracleTax(lines, num, den) {
  let sum = 0n
  for (const line of lines) if (line.taxable) sum += BigInt(line.amount)
  return Number((2n * sum * num + den) / (2n * den))
}

function describe(lines, rate) {
  return `rate ${rate}, lines ${JSON.stringify(lines)}`
}

test('rule: taxFor uses the exact sum of taxable cents, even past 2^53 (the original bug)', () => {
  const lines = [
    { amount: MAX, taxable: true },
    { amount: MAX, taxable: false },
    { amount: 2, taxable: true },
  ]
  assert.equal(
    taxFor(lines, 0.5),
    4503599627370497,
    'exact taxable sum 9007199254740993 halved is ...496.5 and must round up to ...497'
  )
})

test('rule: taxFor matches the exact integer oracle for generated large and small amounts', () => {
  const random = makeRandom(20240607)
  for (let round = 0; round < 400; round++) {
    const count = 2 + random(7)
    const lines = []
    for (let i = 0; i < count; i++) {
      const kind = random(4)
      const amount = kind === 0 ? random(100000) : kind === 1 ? MAX - random(1000) : MAX - random(4)
      lines.push({ amount, taxable: random(4) !== 0 })
    }
    const [num, den, rate] = RATES[random(RATES.length)]
    assert.equal(
      taxFor(lines, rate),
      oracleTax(lines, num, den),
      `tax must be the half-up rounding of the exact taxable sum times the rate; ${describe(lines, rate)}`
    )
  }
})

test('rule: one extra cent past 2^53 is never lost, at every rate', () => {
  for (const [num, den, rate] of RATES) {
    for (let ones = 1; ones <= 6; ones++) {
      const lines = [{ amount: MAX, taxable: true }]
      for (let i = 0; i < ones; i++) lines.push({ amount: 1, taxable: true })
      assert.equal(
        taxFor(lines, rate),
        oracleTax(lines, num, den),
        `each of the ${ones} extra single cents must count; ${describe(lines, rate)}`
      )
    }
  }
})

test('rule: the order of the lines never changes the tax', () => {
  const random = makeRandom(77)
  for (let round = 0; round < 200; round++) {
    const count = 3 + random(5)
    const lines = []
    for (let i = 0; i < count; i++) {
      lines.push({ amount: random(2) === 0 ? MAX - random(3) : 1 + random(5), taxable: random(5) !== 0 })
    }
    const [num, den, rate] = RATES[random(RATES.length)]
    const expected = oracleTax(lines, num, den)
    const orders = [lines, [...lines].reverse(), [...lines.slice(1), lines[0]], [...lines.slice(-1), ...lines.slice(0, -1)]]
    for (const ordered of orders) {
      assert.equal(
        taxFor(ordered, rate),
        expected,
        `tax must not depend on line order; ${describe(ordered, rate)}`
      )
    }
  }
})

test('rule: splitting a taxable amount into several lines never changes the tax', () => {
  const random = makeRandom(4242)
  for (let round = 0; round < 200; round++) {
    const whole = MAX - random(500)
    const first = 1 + random(whole - 1)
    const second = whole - first
    const [, , rate] = RATES[random(RATES.length)]
    const single = [{ amount: whole, taxable: true }]
    const split = [
      { amount: first, taxable: true },
      { amount: second, taxable: true },
    ]
    assert.equal(
      taxFor(split, rate),
      taxFor(single, rate),
      `${first} + ${second} cents must be taxed like ${whole} cents at rate ${rate}`
    )
    const withExtra = [...split, { amount: 1, taxable: true }]
    const oneBigger = [{ amount: whole, taxable: true }, { amount: 1, taxable: true }]
    assert.equal(
      taxFor(withExtra, rate),
      taxFor(oneBigger, rate),
      `${first} + ${second} + 1 cents must be taxed like ${whole} + 1 cents at rate ${rate}`
    )
  }
})

test('rule: non-taxable amounts, however large, never reach the sum', () => {
  const random = makeRandom(9)
  for (let round = 0; round < 100; round++) {
    const taxableLine = { amount: 1 + random(1000000), taxable: true }
    const huge = []
    for (let i = 0; i < 1 + random(4); i++) huge.push({ amount: MAX - random(10), taxable: false })
    const [, , rate] = RATES[random(RATES.length)]
    assert.equal(
      taxFor([...huge, taxableLine, ...huge], rate),
      taxFor([taxableLine], rate),
      `untaxed lines must not change the tax; rate ${rate}, taxable ${taxableLine.amount}, untaxed ${JSON.stringify(huge)}`
    )
  }
})
