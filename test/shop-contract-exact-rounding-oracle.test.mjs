import { test } from 'node:test'
import assert from 'node:assert/strict'
import { roundHalfUp, percentOf } from '../shop/money.mjs'
import { taxFor } from '../shop/tax.mjs'
import { salesReport } from '../shop/reports.mjs'

// Rule: every rounding in the shop is decided by the exact amount. A result that
// is below half a cent by even the smallest possible hair rounds down, exactly
// half a cent rounds up, anything above rounds up. Adding a constant, a fudge
// factor or relying on float arithmetic must never tip a result across a half.
//
// Each test compares the shop to an exact integer (BigInt) oracle over many
// generated inputs, at every place where the shop rounds money.

// Deterministic pseudo random numbers (no clock, no Math.random).
function makeRandom(seed) {
  let state = seed >>> 0
  return (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % limit
  }
}

const floatView = new Float64Array(1)
const bitsView = new BigUint64Array(floatView.buffer)

// The double just above / just below a positive double.
function nextUp(x) {
  floatView[0] = x
  bitsView[0] += 1n
  return floatView[0]
}
function nextDown(x) {
  floatView[0] = x
  bitsView[0] -= 1n
  return floatView[0]
}

// Exact round half up of numerator / denominator (both positive BigInt).
function exactHalfUp(numerator, denominator) {
  return (2n * numerator + denominator) / (2n * denominator)
}

// The number whose shortest decimal form is exactly `scaled` / 10^scale.
function decimal(scaled, scale) {
  return Number(`${scaled}e-${scale}`)
}

test('roundHalfUp: every double next to a half decides by its exact position', () => {
  const wholes = []
  for (let k = 0; k < 300; k++) wholes.push(k)
  for (let bit = 9; bit <= 51; bit++) {
    const power = 2 ** bit
    wholes.push(power - 1, power, power + 1)
  }
  const random = makeRandom(20240607)
  for (let i = 0; i < 400; i++) wholes.push(random(2 ** 30) * (1 + random(1000)))

  for (const k of wholes) {
    const half = k + 0.5
    const below = nextDown(half)
    const above = nextUp(half)
    assert.equal(roundHalfUp(half), k + 1, `roundHalfUp must round exactly half a cent up (input ${half})`)
    assert.equal(
      roundHalfUp(below),
      k,
      `roundHalfUp must round below half a cent down, however slightly (input ${below}, the double just under ${half})`,
    )
    assert.equal(roundHalfUp(above), k + 1, `roundHalfUp must round above half a cent up (input ${above})`)
    assert.equal(roundHalfUp(k), k, `roundHalfUp must leave the whole number ${k} alone`)
  }
})

test('roundHalfUp: small fractions of a cent just under a half never round up', () => {
  // 0.49999999999999994 is the largest double below 0.5, the classic Math.floor(x + 0.5) trap.
  const classic = [0.49999999999999994, 1.4999999999999998, 2.4999999999999996, 4.499999999999999, 0.4999999999]
  for (const value of classic) {
    assert.equal(roundHalfUp(value), Math.floor(value), `roundHalfUp must round ${value} down, it is below half a cent`)
  }
  for (const fraction of [0.1, 0.25, 0.4, 0.49, 0.499999, 0.4999999999999]) {
    for (let k = 0; k < 200; k++) {
      const value = k + fraction
      const expected = value - k >= 0.5 ? k + 1 : k
      assert.equal(roundHalfUp(value), expected, `roundHalfUp must round ${value} to ${expected}`)
    }
  }
})

test('roundHalfUp: is monotonic and never moves a value by a whole cent or more', () => {
  const random = makeRandom(7)
  for (let i = 0; i < 2000; i++) {
    const value = random(1e6) / 1000 + random(1000) / 1e6
    const next = nextUp(value)
    const rounded = roundHalfUp(value)
    assert.ok(rounded >= value - 0.5 && rounded <= value + 0.5, `roundHalfUp(${value}) must stay within half a cent, got ${rounded}`)
    assert.ok(roundHalfUp(next) >= rounded, `roundHalfUp must never go down as the input goes up (input ${value})`)
  }
})

test('percentOf: matches exact decimal arithmetic around every half cent it can reach', () => {
  const random = makeRandom(99)
  let checked = 0
  for (let i = 0; i < 1500; i++) {
    const cents = 1 + random(2000000)
    const scale = 1 + random(10)
    const denominator = 100n * 10n ** BigInt(scale) // percent = n / 10^scale, result = cents * n / denominator
    const maxN = 100n * 10n ** BigInt(scale)
    const m = BigInt(random(cents))
    // n closest to the exact half m + 0.5, then its neighbours on both sides.
    const centre = ((2n * m + 1n) * denominator) / (2n * BigInt(cents))
    for (let delta = -2n; delta <= 2n; delta++) {
      const n = centre + delta
      if (n < 0n || n > maxN) continue
      const percent = decimal(n, scale)
      const expected = Number(exactHalfUp(BigInt(cents) * n, denominator))
      assert.equal(
        percentOf(cents, percent),
        expected,
        `percentOf must round exactly half up with no float noise (cents ${cents}, percent ${percent})`,
      )
      checked++
    }
  }
  assert.ok(checked > 3000, 'the generated cases must really run')
})

test('percentOf: exact halves always round up and one hair below never does', () => {
  // cents * percent / 100 = m + 0.5 exactly when percent = (2m+1) * 50 / cents and cents divides it.
  for (const cents of [1, 2, 4, 5, 8, 10, 20, 25, 40, 50, 100, 200, 250, 500, 1000, 2000]) {
    for (let m = 0; m < cents && m < 400; m++) {
      const exactN = BigInt(2 * m + 1) * 50n * 10n ** 6n // percent scaled by 10^6, times cents
      if (exactN % BigInt(cents) !== 0n) continue
      const n = exactN / BigInt(cents)
      if (n > 100n * 10n ** 6n) continue
      const exact = decimal(n, 6)
      const below = decimal(n * 10n - 1n, 7)
      assert.equal(percentOf(cents, exact), m + 1, `percentOf must round an exact half up (cents ${cents}, percent ${exact})`)
      assert.equal(percentOf(cents, below), m, `percentOf must round just below a half down (cents ${cents}, percent ${below})`)
    }
  }
})

test('taxFor: matches exact decimal arithmetic, summing first and rounding once', () => {
  const random = makeRandom(12345)
  let checked = 0
  for (let i = 0; i < 1500; i++) {
    const lineCount = 1 + random(5)
    const lines = []
    let taxable = 0
    for (let j = 0; j < lineCount; j++) {
      const amount = random(5000)
      const isTaxable = random(3) !== 0
      lines.push({ amount, taxable: isTaxable })
      if (isTaxable) taxable += amount
    }
    if (taxable === 0) continue
    const scale = 1 + random(10)
    const denominator = 10n ** BigInt(scale) // rate = n / 10^scale, tax = taxable * n / denominator
    const m = BigInt(random(taxable))
    const centre = ((2n * m + 1n) * denominator) / (2n * BigInt(taxable))
    for (let delta = -2n; delta <= 2n; delta++) {
      const n = centre + delta
      if (n < 0n || n > denominator) continue
      const rate = decimal(n, scale)
      const expected = Number(exactHalfUp(BigInt(taxable) * n, denominator))
      assert.equal(
        taxFor(lines, rate),
        expected,
        `taxFor must round the summed taxable amount ${taxable} once, exactly half up (rate ${rate})`,
      )
      checked++
    }
  }
  assert.ok(checked > 3000, 'the generated cases must really run')
})

test('salesReport: averageOrder rounds the exact average half up', () => {
  const random = makeRandom(555)
  for (let i = 0; i < 400; i++) {
    const count = 1 + random(9)
    const totals = []
    let gross = 0
    for (let j = 0; j < count; j++) {
      const total = random(100000)
      totals.push(total)
      gross += total
    }
    // Force the average to land on x.5 for half of the cases by making the sum odd over an even count.
    if (i % 2 === 0 && count % 2 === 0 && gross % 2 === 0) {
      totals[0] += 1
      gross += 1
    }
    const orders = totals.map((total, index) => ({
      id: `o${index}`,
      status: 'paid',
      total,
      createdAt: index,
      lines: [{ sku: 'A', qty: 1 }],
      refunds: [],
    }))
    const expected = Number(exactHalfUp(BigInt(gross), BigInt(count)))
    assert.equal(
      salesReport(orders, { from: 0, to: count }).averageOrder,
      expected,
      `averageOrder must be the exact average rounded half up (gross ${gross}, ${count} orders)`,
    )
  }
})
