import test from 'node:test'
import assert from 'node:assert/strict'
import { quoteShipping } from '../shop/shipping.mjs'

// Rule: shipping counts started kilos from the exact weight. A weight that is even
// one gram (or a hair) past a whole kilo starts a new kilo, and a weight exactly on
// a kilo does not, however large or tiny the weight is. Float division must never
// move a weight to the wrong side of a kilo boundary.

const f64 = new Float64Array(1)
const u64 = new BigUint64Array(f64.buffer)

function bitsOf(x) {
  f64[0] = x
  return u64[0]
}
function fromBits(b) {
  u64[0] = b
  return f64[0]
}
function nextUp(x) {
  return fromBits(bitsOf(x) + 1n)
}
function nextDown(x) {
  return fromBits(bitsOf(x) - 1n)
}

// Exact ceil(weight in grams) for a positive finite double, using only BigInt.
function exactCeilGrams(x) {
  const bits = bitsOf(x)
  const expBits = Number((bits >> 52n) & 0x7ffn)
  const frac = bits & 0xfffffffffffffn
  const mant = expBits === 0 ? frac : frac | (1n << 52n)
  const exp = (expBits === 0 ? 1 : expBits) - 1075
  if (exp >= 0) return mant << BigInt(exp)
  const den = 1n << BigInt(-exp)
  return (mant + den - 1n) / den
}

function oracleStandard(x) {
  const kilos = (exactCeilGrams(x) + 999n) / 1000n
  return 500n + 100n * (kilos - 1n)
}

function expectedPrice(weight, { subtotal = 0, express = false, member = false } = {}) {
  const standard = oracleStandard(weight)
  if (express) return Number(standard * 2n)
  return subtotal >= (member ? 3500 : 5000) ? 0 : Number(standard)
}

function check(weight, opts = {}) {
  const got = quoteShipping({ subtotal: 0, weightGrams: weight, ...opts })
  assert.equal(
    got,
    expectedPrice(weight, opts),
    `Rule broken: started kilos must be counted from the exact weight; weightGrams=${weight} opts=${JSON.stringify(opts)} got ${got}, expected ${expectedPrice(weight, opts)}`
  )
}

// Deterministic generator (no Math.random).
function makeRng(seed) {
  let s = BigInt(seed)
  return () => {
    s = (s * 6364136223846793005n + 1442695040888963407n) & 0xffffffffffffffffn
    return s
  }
}

test('weights on and around kilo boundaries price by the exact started kilos', () => {
  for (let k = 1; k <= 60; k++) {
    const edge = k * 1000
    const expectedKilos = k
    for (const w of [edge, edge - 1, edge - 0.5]) {
      assert.equal(
        quoteShipping({ subtotal: 0, weightGrams: w }),
        500 + 100 * (expectedKilos - 1),
        `Rule broken: ${w} g is within kilo ${expectedKilos}`
      )
    }
    for (const w of [edge + 1, edge + 0.5, nextUp(edge)]) {
      assert.equal(
        quoteShipping({ subtotal: 0, weightGrams: w }),
        500 + 100 * expectedKilos,
        `Rule broken: ${w} g starts kilo ${expectedKilos + 1}`
      )
    }
  }
})

test('huge whole-gram doubles are priced from their exact value', () => {
  const known = [
    [89133143099319000, 8913314309932400],
    [75729405977495000, 7572940597750000]
  ]
  for (const [w, price] of known) {
    assert.equal(quoteShipping({ subtotal: 0, weightGrams: w }), price, `Rule broken: weightGrams=${w} must cost ${price}`)
    check(w)
    check(w, { express: true })
  }
})

test('every double near a kilo boundary, small or huge, matches the exact oracle', () => {
  const bases = []
  for (let e = 0; e <= 18; e++) bases.push(10 ** e)
  for (const k of [1, 2, 3, 7, 99, 1001, 123456789, 2 ** 40 + 1, 2 ** 52 + 1, 2 ** 53 + 1, 2 ** 60 + 7]) {
    bases.push(k * 1000)
  }
  const rng = makeRng(20240229)
  for (let i = 0; i < 400; i++) {
    // Whole kilo counts of every magnitude up to ~1e20 kg.
    const mag = Number(rng() % 66n)
    const kilos = Number((rng() >> 8n) % (1n << BigInt(Math.min(mag + 1, 60)))) + 1
    bases.push(kilos * 1000)
  }
  for (const base of bases) {
    let up = base
    let down = base
    check(base)
    for (let step = 0; step < 4; step++) {
      up = nextUp(up)
      down = nextDown(down)
      check(up)
      if (down > 0) check(down)
    }
    check(base + 1)
    if (base - 1 > 0) check(base - 1)
    check(base + 0.001)
  }
})

test('random doubles of any magnitude match the exact oracle', () => {
  const rng = makeRng(987654321)
  for (let i = 0; i < 1500; i++) {
    const r = rng()
    // Random exponent from tiny to near the largest finite double, random mantissa.
    const expBits = 1n + ((r >> 12n) % 2046n)
    const w = fromBits((expBits << 52n) | (rng() & 0xfffffffffffffn))
    check(w)
  }
})

test('random whole-gram weights between 2^40 and 2^70 match the exact oracle', () => {
  const rng = makeRng(424242)
  for (let i = 0; i < 1500; i++) {
    const bitsWide = 40n + (rng() % 31n)
    const grams = Number(rng() & ((1n << bitsWide) - 1n)) || 1
    check(grams)
    check(grams, { express: true })
  }
})

test('tiny positive weights still start the first kilo', () => {
  for (const w of [5e-324, 1e-322, 2e-321, 1e-300, 1e-100, 1e-9, 0.001, 0.5, 1, 999, 999.999, 1000]) {
    assert.equal(quoteShipping({ subtotal: 0, weightGrams: w }), 500, `Rule broken: ${w} g is inside the first kilo, standard is 500`)
    assert.equal(quoteShipping({ subtotal: 0, weightGrams: w, express: true }), 1000, `Rule broken: ${w} g express is 1000`)
  }
})

test('express is double the exact standard and free shipping thresholds still apply', () => {
  const weights = [1, 1000, 1001, 2500, 89133143099319000, 75729405977495000, 1e20, 1e300]
  for (const w of weights) {
    check(w, { express: true })
    check(w, { express: true, subtotal: 100000 })
    check(w, { express: true, member: true, subtotal: 100000 })
    check(w, { subtotal: 4999 })
    check(w, { subtotal: 5000 })
    check(w, { subtotal: 3499, member: true })
    check(w, { subtotal: 3500, member: true })
    check(w, { subtotal: 3500 })
  }
})

test('price never goes down as the weight goes up, and steps by 100 per started kilo', () => {
  let prev = 0
  for (let g = 1; g <= 20500; g += 7) {
    const p = quoteShipping({ subtotal: 0, weightGrams: g })
    assert.ok(p >= prev, `Rule broken: price dropped from ${prev} to ${p} at ${g} g`)
    assert.equal(p, 500 + 100 * (Math.ceil(g / 1000) - 1), `Rule broken: ${g} g must cost 500 plus 100 per started kg above the first`)
    prev = p
  }
  for (const w of [2 ** 60, 2 ** 70, 1e21, 1e30]) {
    const lo = quoteShipping({ subtotal: 0, weightGrams: nextDown(w) })
    const hi = quoteShipping({ subtotal: 0, weightGrams: w })
    assert.ok(hi >= lo, `Rule broken: price at ${w} g (${hi}) is below price at the double just under it (${lo})`)
  }
})

test('weights that are not positive finite numbers are rejected', () => {
  for (const w of [0, -0, -1, -1e300, -5e-324, NaN, Infinity, -Infinity, '5', null, undefined]) {
    assert.throws(
      () => quoteShipping({ subtotal: 0, weightGrams: w }),
      (e) => e && e.code === 'BAD_WEIGHT',
      `Rule broken: weightGrams=${String(w)} must throw BAD_WEIGHT`
    )
  }
})
