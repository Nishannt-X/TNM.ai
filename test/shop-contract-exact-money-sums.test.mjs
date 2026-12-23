import { test } from 'node:test'
import assert from 'node:assert/strict'
import { salesReport } from '../shop/reports.mjs'
import { taxFor } from '../shop/tax.mjs'
import { allocate } from '../shop/money.mjs'

// Rule: money is added up as exact whole cents, however large the amounts get, and
// it is rounded once, at the very end, from the exact sum. Adding amounts with
// ordinary floating point numbers loses cents once a sum passes 2^53, and rounding
// an already rounded or divided float can push a result across a half cent.
// Exactly half a cent rounds up, anything below half a cent rounds down.
//
// Every test compares the shop to an exact integer (BigInt) oracle over many
// generated inputs, at every place where the shop adds money and then rounds.

const M = Number.MAX_SAFE_INTEGER // 9007199254740991

// Deterministic pseudo random numbers (no clock, no Math.random).
function makeRandom(seed) {
  let state = seed >>> 0
  return (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % limit
  }
}

// A random whole number from 0 to M, with a random magnitude, so that both tiny and
// enormous amounts are generated.
function bigAmount(random) {
  const full = random(2 ** 26) * 2 ** 27 + random(2 ** 27)
  return Math.floor(full / 2 ** (random(3) === 0 ? random(53) : random(3)))
}

// Exact round half up of numerator / denominator (both positive BigInt).
function exactHalfUp(numerator, denominator) {
  return (2n * numerator + denominator) / (2n * denominator)
}

function order(total, refunds = [], extra = {}) {
  return { id: 'o', status: 'paid', createdAt: 1, total, lines: [], refunds, ...extra }
}

test('salesReport: gross, refunds and net are exact sums of whole cents beyond 2^53', () => {
  const random = makeRandom(20250101)
  let beyond = 0
  for (let i = 0; i < 600; i++) {
    const count = 1 + random(8)
    const orders = []
    let gross = 0n
    let refunds = 0n
    for (let j = 0; j < count; j++) {
      const total = bigAmount(random)
      const records = []
      let left = total
      const recordCount = random(4)
      for (let k = 0; k < recordCount; k++) {
        const amount = Math.min(left, bigAmount(random))
        left -= amount
        records.push({ amount })
        refunds += BigInt(amount)
      }
      gross += BigInt(total)
      orders.push(order(total, records, { createdAt: j }))
    }
    // Orders that must not count, with amounts big enough to wreck any sum.
    orders.push(order(M, [], { status: 'pending', createdAt: 1 }))
    orders.push(order(M, [], { status: 'cancelled', createdAt: 2 }))
    orders.push(order(M, [], { createdAt: 50 }))
    orders.push(order(M, [], { createdAt: -1 }))

    const report = salesReport(orders, { from: 0, to: 10 })
    if (gross > BigInt(M)) beyond++
    assert.equal(report.orders, count, `salesReport must count ${count} orders (case ${i})`)
    assert.equal(report.gross, Number(gross), `gross must be the exact sum of totals ${gross} (case ${i})`)
    assert.equal(report.refunds, Number(refunds), `refunds must be the exact sum of refund amounts ${refunds} (case ${i})`)
    assert.equal(report.net, Number(gross - refunds), `net must be the exact gross ${gross} minus refunds ${refunds} (case ${i})`)
  }
  assert.ok(beyond > 50, 'the generated cases must really pass 2^53')
})

test('salesReport: net stays exact when big totals and big refunds cancel out', () => {
  const random = makeRandom(777)
  for (let i = 0; i < 400; i++) {
    const count = 2 + random(6)
    const orders = []
    let unrefunded = 0n
    for (let j = 0; j < count; j++) {
      const total = M - random(3)
      const kept = random(5) // cents that stay unrefunded on this order
      const firstPart = random(total - kept + 1)
      const secondPart = total - kept - firstPart
      orders.push(order(total, [{ amount: firstPart }, { amount: secondPart }]))
      unrefunded += BigInt(kept)
    }
    const report = salesReport(orders)
    assert.equal(report.net, Number(unrefunded), `net must be exactly ${unrefunded} when ${count} orders near 2^53 are almost fully refunded (case ${i})`)
  }
})

test('salesReport: averageOrder is the exact average, rounded once, half up, at any size', () => {
  const random = makeRandom(4242)
  const bases = [0, 1, 1000, 2 ** 20, 2 ** 40 + 12345, 2 ** 46, 2 ** 52 - 7, 2 ** 53 - 400, M - 300]
  let checked = 0
  for (const base of bases) {
    for (let count = 1; count <= 130; count += count < 30 ? 1 : 7) {
      const n = BigInt(count)
      // The exact gross is count * base + extra, with extra around half of count.
      const half = BigInt(Math.floor(count / 2))
      for (const extra of [0n, half - 1n, half, half + 1n, BigInt(count) - 1n]) {
        if (extra < 0n || extra >= n) continue
        const gross = n * BigInt(base) + extra
        // Spread the gross over the orders: `extra` orders pay one cent more.
        const orders = []
        for (let j = 0; j < count; j++) {
          const total = base + (BigInt(j) < extra ? 1 : 0)
          orders.push(order(total))
        }
        // The order of the orders must not matter either.
        const rotation = random(count)
        const shuffled = [...orders.slice(rotation), ...orders.slice(0, rotation)]
        const expected = Number(exactHalfUp(gross, n))
        for (const list of [orders, shuffled]) {
          assert.equal(
            salesReport(list).averageOrder,
            expected,
            `averageOrder must be exactly ${expected}: ${count} orders, ${base} cents each plus ${extra} extra cents (gross ${gross})`,
          )
          checked++
        }
      }
    }
  }
  assert.ok(checked > 1000, 'the generated cases must really run')
})

test('salesReport: averageOrder of random big totals matches the exact oracle', () => {
  const random = makeRandom(9001)
  for (let i = 0; i < 600; i++) {
    const count = 1 + random(12)
    const totals = []
    let gross = 0n
    for (let j = 0; j < count; j++) {
      const total = bigAmount(random)
      totals.push(total)
      gross += BigInt(total)
    }
    const expected = Number(exactHalfUp(gross, BigInt(count)))
    assert.equal(
      salesReport(totals.map((total) => order(total))).averageOrder,
      expected,
      `averageOrder must be the exact average of totals [${totals.join(', ')}] rounded half up (case ${i})`,
    )
  }
})

test('salesReport: an empty period gives zeros, not NaN', () => {
  const report = salesReport([order(M, [], { status: 'pending' })])
  const figures = { orders: report.orders, gross: report.gross, refunds: report.refunds, takings: report.net, averageOrder: report.averageOrder }
  for (const [label, value] of Object.entries(figures)) {
    assert.equal(value, 0, `an empty period must report ${label} as 0, never NaN`)
  }
})

test('taxFor: the taxable amounts are summed exactly, then rounded once, beyond 2^53', () => {
  const random = makeRandom(31337)
  const rates = [
    [1n, 0], // 1
    [5n, 1], // 0.5
    [25n, 2], // 0.25
    [125n, 3], // 0.125
    [1n, 1], // 0.1
    [825n, 4], // 0.0825
    [5n, 2], // 0.05
    [333333n, 6],
  ]
  let beyond = 0
  for (let i = 0; i < 500; i++) {
    const lines = []
    let taxable = 0n
    const lineCount = 1 + random(6)
    for (let j = 0; j < lineCount; j++) {
      const amount = bigAmount(random)
      const isTaxable = random(4) !== 0
      lines.push({ amount, taxable: isTaxable })
      if (isTaxable) taxable += BigInt(amount)
    }
    if (taxable > BigInt(M)) beyond++
    for (const [numerator, scale] of rates) {
      const denominator = 10n ** BigInt(scale)
      const rate = Number(`${numerator}e-${scale}`)
      const expected = Number(exactHalfUp(taxable * numerator, denominator))
      assert.equal(
        taxFor(lines, rate),
        expected,
        `taxFor must round the exact taxable sum ${taxable} once, half up (rate ${rate}, case ${i})`,
      )
    }
  }
  assert.ok(beyond > 50, 'the generated cases must really pass 2^53')
})

test('taxFor: a taxable sum past 2^53 that lands exactly on a half cent rounds up', () => {
  // Odd exact sums with a rate of 0.5 end on exactly half a cent.
  for (const [parts, expected] of [
    [[M, 2], 4503599627370497], // 9007199254740993 / 2 = ...496.5
    [[M, M, 3], 9007199254740993], // 18014398509481985 / 2 = ...992.5
    [[M, 4], 4503599627370498], // 9007199254740995 / 2 = ...497.5
  ]) {
    const lines = parts.map((amount) => ({ amount, taxable: true }))
    assert.equal(taxFor(lines, 0.5), expected, `taxFor must round half a cent up for taxable amounts [${parts.join(', ')}] at rate 0.5`)
  }
  // One cent less on the odd side lands just under the half and rounds down.
  const lines = [{ amount: M, taxable: true }, { amount: 1, taxable: true }, { amount: 5, taxable: false }]
  assert.equal(taxFor(lines, 0.5), 4503599627370496, 'taxFor must ignore non taxable lines and halve the exact sum 2^53')
})

test('allocate: parts add up exactly to cents near 2^53, with the leftover going to the largest remainders', () => {
  const random = makeRandom(2718)
  for (let i = 0; i < 500; i++) {
    const cents = i % 3 === 0 ? M - random(5) : bigAmount(random)
    const weights = []
    const weightCount = 1 + random(6)
    for (let j = 0; j < weightCount; j++) weights.push(random(40))
    if (weights.every((w) => w === 0)) weights[random(weightCount)] = 1

    const total = weights.reduce((sum, w) => sum + BigInt(w), 0n)
    const exact = weights.map((w) => BigInt(cents) * BigInt(w))
    const expected = exact.map((value) => Number(value / total))
    let leftover = cents - expected.reduce((sum, part) => sum + part, 0)
    const order2 = weights
      .map((w, index) => index)
      .filter((index) => weights[index] > 0)
      .sort((a, b) => {
        const ra = exact[a] % total
        const rb = exact[b] % total
        return ra === rb ? a - b : ra > rb ? -1 : 1
      })
    for (let k = 0; leftover > 0; k = (k + 1) % order2.length) {
      expected[order2[k]] += 1
      leftover -= 1
    }
    const parts = allocate(cents, weights)
    assert.deepEqual(
      parts,
      expected,
      `allocate must split exactly ${cents} cents by weights [${weights.join(', ')}] with leftovers to the largest remainders, earliest first`,
    )
    assert.equal(
      parts.reduce((sum, part) => sum + BigInt(part), 0n),
      BigInt(cents),
      `allocate parts must add up exactly to ${cents} (weights [${weights.join(', ')}])`,
    )
  }
})
