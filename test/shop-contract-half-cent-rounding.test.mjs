import { test } from 'node:test'
import assert from 'node:assert/strict'
import { taxFor } from '../shop/tax.mjs'
import { percentOf, roundHalfUp } from '../shop/money.mjs'

// Rule: a half cent is decided exactly. Exactly half a cent rounds up; anything
// below a half cent, however slightly, rounds down; anything above rounds up.
// No tolerance may move a result across the half, and rounding happens once.

// scaled / 10^scale as a number, built from its exact decimal digits.
function decimal(scaled, scale) {
  return Number(`${scaled}e-${scale}`)
}

// Three exact decimal rates around a half-cent boundary: just below, exactly on, just above.
// `half` is (2m+1) * unit / 10^scale, the value that lands exactly on m + 0.5 cents.
function around(halfScaled, scale) {
  return {
    below: decimal(halfScaled * 10n - 1n, scale + 1),
    exact: decimal(halfScaled, scale),
    above: decimal(halfScaled * 10n + 1n, scale + 1),
  }
}

function sampleCents(limit) {
  const picked = []
  for (let m = 0; m < Math.min(limit, 120); m++) picked.push(m)
  for (let m = Math.max(120, limit - 20); m < limit; m++) picked.push(m)
  return picked
}

test('taxFor: just below half a cent rounds down, exactly half rounds up, just above rounds up', () => {
  for (let j = 1; j <= 4; j++) {
    const amount = 10 ** j
    for (const m of sampleCents(amount)) {
      // tax = amount * rate = m + 0.5 when rate = (2m+1) * 5 / 10^(j+1)
      const { below, exact, above } = around(BigInt(2 * m + 1) * 5n, j + 1)
      const lines = [{ amount, taxable: true }]
      const label = `amount ${amount}, exact tax ${m}.5 cents`
      assert.equal(taxFor(lines, below), m, `taxFor must round below a half cent down (${label}, rate ${below})`)
      assert.equal(taxFor(lines, exact), m + 1, `taxFor must round an exact half cent up (${label}, rate ${exact})`)
      assert.equal(taxFor(lines, above), m + 1, `taxFor must round above a half cent up (${label}, rate ${above})`)
    }
  }
})

test('taxFor: tiny amounts with long repeating-style rates stay below the half', () => {
  const cases = [
    [1, 0.4999999999, 0],
    [1, 0.49999999999999994, 0],
    [3, 0.1666666666, 0],
    [3, 0.1666666667, 1],
    [1, 0.5, 1],
    [1, 0.5000000001, 1],
    [2, 0.2499999999, 0],
    [2, 0.25, 1],
    [7, 0.0714285714, 0],
    [50, 0.29, 15],
  ]
  for (const [amount, rate, expected] of cases) {
    assert.equal(
      taxFor([{ amount, taxable: true }], rate),
      expected,
      `taxFor must round half up exactly with no tolerance (amount ${amount}, rate ${rate})`,
    )
  }
})

test('taxFor: the taxable amounts are summed first and rounded once', () => {
  for (let count = 1; count <= 12; count++) {
    for (const rate of [0.25, 0.125, 0.0825, 0.4999999999, 0.5]) {
      const taxableLines = Array.from({ length: count }, () => ({ amount: 1, taxable: true }))
      const mixed = []
      for (const line of taxableLines) mixed.push(line, { amount: 999, taxable: false })
      const expected = taxFor([{ amount: count, taxable: true }], rate)
      assert.equal(
        taxFor(taxableLines, rate),
        expected,
        `taxFor must sum ${count} taxable lines of 1 cent and round once (rate ${rate})`,
      )
      assert.equal(
        taxFor(mixed, rate),
        expected,
        `taxFor must ignore non-taxable lines (${count} taxable lines, rate ${rate})`,
      )
    }
  }
  assert.equal(
    taxFor([{ amount: 1, taxable: true }, { amount: 1, taxable: true }], 0.25),
    1,
    'taxFor must round once: two 1-cent lines at 25% are 0.5 cents in total, which rounds up to 1',
  )
})

test('percentOf: just below half a cent rounds down, exactly half rounds up, just above rounds up', () => {
  for (let j = 1; j <= 4; j++) {
    const cents = 10 ** j
    for (const m of sampleCents(cents)) {
      // result = cents * percent / 100 = m + 0.5 when percent = (2m+1) * 50 / 10^j
      const { below, exact, above } = around(BigInt(2 * m + 1) * 50n, j)
      const label = `${cents} cents, exact result ${m}.5 cents`
      assert.equal(percentOf(cents, below), m, `percentOf must round below a half cent down (${label}, percent ${below})`)
      assert.equal(percentOf(cents, exact), m + 1, `percentOf must round an exact half cent up (${label}, percent ${exact})`)
      assert.equal(percentOf(cents, above), m + 1, `percentOf must round above a half cent up (${label}, percent ${above})`)
    }
  }
})

test('percentOf: exact half cents that binary floating point gets wrong still round up', () => {
  const cases = [
    [250, 64.6, 162],
    [375, 9.2, 35],
    [1005, 10, 101],
    [1000, 12.5, 125],
    [1, 50, 1],
    [1, 49.9999999999, 0],
    [3, 16.6666666666, 0],
    [3, 16.6666666667, 1],
    [200, 0.25, 1],
    [200, 0.2499999999, 0],
  ]
  for (const [cents, percent, expected] of cases) {
    assert.equal(
      percentOf(cents, percent),
      expected,
      `percentOf must round half up exactly (cents ${cents}, percent ${percent})`,
    )
  }
})

test('roundHalfUp: no tolerance around a half, for exactly representable values', () => {
  const tiny = 2 ** -30
  for (let k = 0; k < 200; k++) {
    assert.equal(roundHalfUp(k + 0.5), k + 1, `roundHalfUp must round ${k}.5 up`)
    assert.equal(roundHalfUp(k + 0.5 - tiny), k, `roundHalfUp must round just below ${k}.5 down`)
    assert.equal(roundHalfUp(k + 0.5 + tiny), k + 1, `roundHalfUp must round just above ${k}.5 up`)
    assert.equal(roundHalfUp(k), k, `roundHalfUp must leave whole cents ${k} alone`)
  }
})
