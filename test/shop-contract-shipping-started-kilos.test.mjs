import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quoteShipping } from '../shop/shipping.mjs'

// Rule: the shipping price depends only on the exact number of started kilograms
// of the weight, and never on float round-off. Any weight above zero, however
// tiny, is valid and costs at least the base price (500 standard, 1000 express).
// Each started kilogram above the first adds exactly 100, so a weight just above
// a kilogram boundary costs a step more and a weight just below it does not.
// Express is exactly double standard. The price never goes down as weight grows.

// Exact started kilos of a float weight, computed with integers only.
function startedKilos(weightGrams) {
  const wholeGrams = BigInt(Math.ceil(weightGrams)) // exact: ceil of a double is a whole number
  const kilos = (wholeGrams + 999n) / 1000n
  return kilos < 1n ? 1n : kilos
}

function expectedStandard(weightGrams) {
  return Number(500n + 100n * (startedKilos(weightGrams) - 1n))
}

// The next double above / below x (positive finite x).
function nextUp(x) {
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, x)
  view.setBigUint64(0, view.getBigUint64(0) + 1n)
  return view.getFloat64(0)
}

function nextDown(x) {
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, x)
  view.setBigUint64(0, view.getBigUint64(0) - 1n)
  return view.getFloat64(0)
}

// Deterministic spread of positive weights: every power of two, tiny and huge,
// plus a seeded pseudo random sequence across many magnitudes.
function generatedWeights() {
  const weights = new Set([5e-324, 1e-322, 2e-321, 1e-300, 1e-100, 1e-10, 0.001, 0.5, 1, 999.999])
  for (let e = -1074; e <= 40; e += 1) {
    const w = 2 ** e
    weights.add(w)
    if (w > 5e-324) weights.add(nextDown(w))
    weights.add(nextUp(w))
  }
  let seed = 123456789
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  for (let i = 0; i < 300; i++) {
    const magnitude = 10 ** Math.floor(next() * 31 - 15) // 1e-15 .. 1e15
    weights.add(next() * magnitude + Number.MIN_VALUE)
  }
  return [...weights].filter((w) => w > 0 && Number.isFinite(w) && w <= 1e13).sort((a, b) => a - b)
}

test('any positive weight, however tiny, costs at least the base price', () => {
  for (const weightGrams of generatedWeights().filter((w) => w <= 1000)) {
    assert.equal(
      quoteShipping({ subtotal: 0, weightGrams }),
      500,
      `a weight of ${weightGrams} g (within the first kg) must cost the base price 500, not less`,
    )
    assert.equal(
      quoteShipping({ subtotal: 0, weightGrams, express: true }),
      1000,
      `express for ${weightGrams} g must cost exactly 1000`,
    )
  }
})

test('standard and express prices follow the exact started kilograms for generated weights', () => {
  for (const weightGrams of generatedWeights()) {
    const standard = expectedStandard(weightGrams)
    assert.equal(
      quoteShipping({ subtotal: 0, weightGrams }),
      standard,
      `standard for ${weightGrams} g must be ${standard}: 500 plus 100 per started kg above the first`,
    )
    assert.equal(
      quoteShipping({ subtotal: 0, weightGrams, express: true }),
      standard * 2,
      `express for ${weightGrams} g must be double the standard price ${standard}`,
    )
  }
})

test('weights on and right around every kilogram boundary are priced by the exact weight', () => {
  for (let kilos = 1; kilos <= 300; kilos++) {
    const boundary = kilos * 1000
    const price = (weightGrams) => quoteShipping({ subtotal: 0, weightGrams })
    const at = 500 + 100 * (kilos - 1)
    assert.equal(price(boundary), at, `exactly ${boundary} g must cost ${at}: the kg is full, not started`)
    assert.equal(price(nextDown(boundary)), at, `${nextDown(boundary)} g (just below ${boundary}) must cost ${at}`)
    assert.equal(
      price(nextUp(boundary)),
      at + 100,
      `${nextUp(boundary)} g (just above ${boundary}) must cost ${at + 100}: one more kg has started`,
    )
    assert.equal(price(boundary + 0.001), at + 100, `${boundary + 0.001} g must cost ${at + 100}`)
  }
  for (const boundary of [1e9, 1e12, 123456789000, 2 ** 40 * 1000]) {
    const at = expectedStandard(boundary)
    assert.equal(quoteShipping({ subtotal: 0, weightGrams: boundary }), at, `${boundary} g must cost ${at}`)
    assert.equal(
      quoteShipping({ subtotal: 0, weightGrams: nextUp(boundary) }),
      expectedStandard(nextUp(boundary)),
      `${nextUp(boundary)} g (just above ${boundary}) must cost ${expectedStandard(nextUp(boundary))}`,
    )
    assert.equal(
      quoteShipping({ subtotal: 0, weightGrams: nextDown(boundary) }),
      expectedStandard(nextDown(boundary)),
      `${nextDown(boundary)} g (just below ${boundary}) must cost ${expectedStandard(nextDown(boundary))}`,
    )
  }
})

test('the price never goes down as the weight grows, and never drops below the base price', () => {
  let previous = 0
  let previousWeight = 0
  for (const weightGrams of generatedWeights()) {
    const price = quoteShipping({ subtotal: 0, weightGrams })
    assert.ok(price >= 500, `${weightGrams} g must cost at least the base price 500, got ${price}`)
    assert.ok(
      price >= previous,
      `a heavier parcel must not cost less: ${weightGrams} g cost ${price} but ${previousWeight} g cost ${previous}`,
    )
    previous = price
    previousWeight = weightGrams
  }
})

test('free shipping and member status never change which weights are valid or the express price', () => {
  for (const weightGrams of [5e-324, 1e-322, 0.25, 1000, nextUp(1000), 4500.5]) {
    for (const member of [false, true]) {
      const express = quoteShipping({ subtotal: 1e9, weightGrams, express: true, member })
      assert.equal(
        express,
        expectedStandard(weightGrams) * 2,
        `express for ${weightGrams} g (member ${member}) is never free and is double the standard price`,
      )
      assert.equal(
        quoteShipping({ subtotal: 1e9, weightGrams, member }),
        0,
        `a very large subtotal ships standard for free whatever the weight (${weightGrams} g, member ${member})`,
      )
    }
  }
})

test('zero and negative weights, however small, are still rejected', () => {
  for (const weightGrams of [0, -0, -5e-324, -1e-322, -0.001, -1]) {
    assert.throws(
      () => quoteShipping({ subtotal: 100, weightGrams }),
      { code: 'BAD_WEIGHT' },
      `a weight of ${weightGrams} g must be BAD_WEIGHT`,
    )
  }
})
