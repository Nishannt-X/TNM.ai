import { test } from 'node:test'
import assert from 'node:assert/strict'
import { allocate } from '../shop/money.mjs'

// Rule: splitting money in proportion to weights is decided by the exact decimal
// values of the weights, never by floating point noise or overflow. The parts add
// up to exactly the cents, each part is its exact share rounded down or up by at
// most one cent, and leftover cents go to the largest exact remainders, earliest
// index first on ties. Multiplying every weight by the same power of ten, however
// large or small, never changes the split.

// Deterministic pseudo random numbers, so every run checks the same cases.
function makeRandom(seed) {
  let state = seed >>> 0
  return (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % limit
  }
}

// A weight is digits * 10^exponent. `digits` has at most 15 digits, so the double
// holds the same decimal value exactly as far as its shortest printed form goes.
function weightValue({ digits, exponent }) {
  return Number(`${digits}e${exponent}`)
}

// Independent exact reference: all arithmetic on BigInt, no floats.
function reference(cents, specs) {
  const lowest = specs.reduce((min, s) => Math.min(min, s.exponent), Infinity)
  const scaled = specs.map((s) => BigInt(s.digits) * 10n ** BigInt(s.exponent - lowest))
  const total = scaled.reduce((sum, w) => sum + w, 0n)
  const parts = scaled.map((w) => (BigInt(cents) * w) / total)
  const remainders = scaled.map((w) => (BigInt(cents) * w) % total)
  let leftover = cents - parts.reduce((sum, p) => sum + Number(p), 0)
  const order = specs
    .map((_, index) => index)
    .sort((a, b) => (remainders[a] === remainders[b] ? a - b : remainders[a] > remainders[b] ? -1 : 1))
  const result = parts.map(Number)
  for (const index of order) {
    if (leftover <= 0) break
    result[index] += 1
    leftover -= 1
  }
  return result
}

function describe(cents, weights) {
  return `allocate(${cents}, [${weights.join(', ')}])`
}

function checkAgainstReference(cents, specs) {
  const weights = specs.map(weightValue)
  const label = describe(cents, weights)
  const parts = allocate(cents, weights)
  assert.equal(parts.length, weights.length, `${label} must return one part per weight`)
  assert.ok(
    parts.every((p) => Number.isSafeInteger(p) && p >= 0),
    `${label} must return whole, non-negative cents, got ${JSON.stringify(parts)}`,
  )
  assert.equal(
    parts.reduce((sum, p) => sum + p, 0),
    cents,
    `${label} must give parts that add up exactly to ${cents}, got ${JSON.stringify(parts)}`,
  )
  assert.deepEqual(
    parts,
    reference(cents, specs),
    `${label} must split by the exact weights, with leftover cents to the largest remainders and the earliest index on ties`,
  )
  return parts
}

test('allocate: float noise in the weights cannot break the earliest-index tie rule', () => {
  const cases = [
    [100, [0.1, 0.7], [13, 87]],
    [100, [0.7, 0.1], [88, 12]],
    [1, [0.1, 0.1], [1, 0]],
    [1, [0.1, 0.2, 0.3], [0, 0, 1]],
    [1, [0.7, 0.7, 0.1], [1, 0, 0]],
    [3, [0.1, 0.2, 0.3, 0.4], [0, 1, 1, 1]],
    [2, [0.3, 0.3, 0.3], [1, 1, 0]],
    [10, [0.1, 0.2, 0.7], [1, 2, 7]],
    [5, [0.35, 0.35, 0.3], [2, 2, 1]],
  ]
  for (const [cents, weights, expected] of cases) {
    assert.deepEqual(
      allocate(cents, weights),
      expected,
      `${describe(cents, weights)} must decide ties by the exact decimal weights, not float sums`,
    )
  }
})

test('allocate: huge and tiny finite weights never overflow, underflow or produce NaN', () => {
  const cases = [
    [5, [1e308, 1e308], [3, 2]],
    [5, [1.7976931348623157e308, 1.7976931348623157e308], [3, 2]],
    [7, [1e308, 1e308, 1e308], [3, 2, 2]],
    [100, [1e308, 3e307, 1e-300], null],
    [9, [5e-324, 5e-324, 5e-324], [3, 3, 3]],
    [10, [1e-300, 1e-300], [5, 5]],
    [1, [1e-300, 1e300], null],
  ]
  for (const [cents, weights, expected] of cases) {
    const parts = allocate(cents, weights)
    const label = describe(cents, weights)
    assert.ok(
      parts.every((p) => Number.isSafeInteger(p) && p >= 0),
      `${label} must return whole, non-negative cents, got ${JSON.stringify(parts)}`,
    )
    assert.equal(
      parts.reduce((sum, p) => sum + p, 0),
      cents,
      `${label} must give parts that add up exactly to ${cents}, got ${JSON.stringify(parts)}`,
    )
    if (expected) assert.deepEqual(parts, expected, `${label} must split by the exact weights`)
  }
})

test('allocate: equal weights share evenly and the leftover goes to the earliest indexes', () => {
  for (const weight of [1, 0.1, 0.7, 3, 1e-300, 1e300, 123456789.123]) {
    for (let count = 1; count <= 9; count++) {
      for (const cents of [0, 1, 2, 5, 7, 10, 99, 100, 101, 1000003]) {
        const weights = Array(count).fill(weight)
        const base = Math.floor(cents / count)
        const extra = cents % count
        const expected = weights.map((_, index) => base + (index < extra ? 1 : 0))
        assert.deepEqual(
          allocate(cents, weights),
          expected,
          `${describe(cents, weights)} must give the ${extra} leftover cents to the earliest indexes`,
        )
      }
    }
  }
})

test('allocate: multiplying every weight by the same power of ten never changes the split', () => {
  const next = makeRandom(20240607)
  for (let run = 0; run < 150; run++) {
    const count = 1 + next(6)
    const digits = Array.from({ length: count }, () => next(1000))
    if (digits.every((d) => d === 0)) digits[next(count)] = 1 + next(999)
    const cents = next(5) === 0 ? next(1000000007) : next(2000)
    const base = digits.map((d) => ({ digits: d, exponent: 0 }))
    const expected = allocate(cents, base.map(weightValue))
    for (const exponent of [-300, -20, -3, -1, 1, 2, 5, 17, 280]) {
      const shifted = digits.map((d) => ({ digits: d, exponent }))
      assert.deepEqual(
        allocate(cents, shifted.map(weightValue)),
        expected,
        `${describe(cents, shifted.map(weightValue))} must split exactly like the same weights scaled to 10^${exponent}`,
      )
    }
  }
})

test('allocate: generated weights match an exact reference split', () => {
  const next = makeRandom(987654321)
  for (let run = 0; run < 1500; run++) {
    const count = 1 + next(7)
    const style = next(4)
    const specs = Array.from({ length: count }, () => {
      if (style === 0) return { digits: next(10), exponent: -1 } // tenths: classic float noise
      if (style === 1) return { digits: next(100), exponent: -2 } // hundredths
      if (style === 2) return { digits: next(1000000), exponent: next(40) - 20 } // mixed scales
      return { digits: 1 + next(999999999999999), exponent: next(580) - 290 } // extreme magnitudes
    })
    if (specs.every((s) => s.digits === 0)) specs[next(count)].digits = 1
    const cents = [0, 1, 2, 3, 50, 100, 101, 9999, 1000000, Number.MAX_SAFE_INTEGER][next(10)] + next(3)
    checkAgainstReference(Math.min(cents, Number.MAX_SAFE_INTEGER), specs)
  }
})

test('allocate: every part stays within one cent of its exact share and zero weights get nothing', () => {
  const next = makeRandom(31337)
  for (let run = 0; run < 400; run++) {
    const count = 2 + next(6)
    const specs = Array.from({ length: count }, () => ({ digits: next(4) === 0 ? 0 : 1 + next(99), exponent: -1 - next(3) }))
    if (specs.every((s) => s.digits === 0)) specs[0].digits = 1
    const weights = specs.map(weightValue)
    const cents = next(5000)
    const parts = allocate(cents, weights)
    const lowest = Math.min(...specs.map((s) => s.exponent))
    const scaled = specs.map((s) => BigInt(s.digits) * 10n ** BigInt(s.exponent - lowest))
    const total = scaled.reduce((sum, w) => sum + w, 0n)
    scaled.forEach((w, index) => {
      const floor = (BigInt(cents) * w) / total
      const label = `${describe(cents, weights)} part ${index}`
      assert.ok(
        BigInt(parts[index]) === floor || BigInt(parts[index]) === floor + 1n,
        `${label} must be its exact share rounded down or up by one cent, got ${parts[index]}`,
      )
      if (w === 0n) assert.equal(parts[index], 0, `${label} must be 0 because its weight is 0`)
    })
  }
})

test('allocate: does not change the weights it is given', () => {
  const weights = [0.1, 0.7, 1e308]
  const copy = [...weights]
  allocate(100, weights)
  assert.deepEqual(weights, copy, 'allocate must never mutate the weights array')
})
