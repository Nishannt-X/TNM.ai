import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quoteShipping } from '../shop/shipping.mjs'

// Exact decimal oracle: 500 plus 100 per started kg above the first.
function exactStandard(weightGrams) {
  const kilos = (BigInt(weightGrams) + 999n) / 1000n
  return Number(500n + 100n * (kilos > 1n ? kilos - 1n : 0n))
}

test('every started kilo is counted at and around kilo boundaries', () => {
  const cases = [
    [1, 500],
    [999, 500],
    [1000, 500],
    [1001, 600],
    [1999, 600],
    [2000, 600],
    [2001, 700],
    [1000001, 100500],
    [1000000, 100400],
    [208034470, 20803900],
  ]
  for (const [weightGrams, expected] of cases) {
    assert.equal(quoteShipping({ subtotal: 0, weightGrams }), expected, `weight ${weightGrams}`)
    assert.equal(quoteShipping({ subtotal: 0, weightGrams, express: true }), expected * 2, `express ${weightGrams}`)
  }
})

test('large whole-gram weights are priced from the exact started-kilo count', () => {
  const weights = [
    23272025748289,
    1592226550910595,
    208034470,
    208034001,
    208035000,
    999999999,
    1000000001,
    5000000000,
    564174853347247040,
    4508783533895400400,
    4590038929097534500,
    9900713468384516000,
    13372130965092248000,
    13165209818093144000,
  ]
  for (const weightGrams of weights) {
    assert.equal(quoteShipping({ subtotal: 0, weightGrams }), exactStandard(weightGrams), `weight ${weightGrams}`)
  }
})

test('pinned large-weight prices', () => {
  assert.equal(quoteShipping({ subtotal: 0, weightGrams: 208034470 }), 20803900)
  assert.equal(quoteShipping({ subtotal: 0, weightGrams: 23272025748289 }), 2327202575300)
  assert.equal(quoteShipping({ subtotal: 0, weightGrams: 1592226550910595 }), 159222655091500)
  assert.equal(quoteShipping({ subtotal: 0, weightGrams: 564174853347247040 }), 56417485334725200)
  assert.equal(quoteShipping({ subtotal: 0, weightGrams: 4508783533895400400 }), 450878353389540500)
  assert.equal(quoteShipping({ subtotal: 0, weightGrams: 4590038929097534500 }), 459003892909753900)
  assert.equal(quoteShipping({ subtotal: 0, weightGrams: 9900713468384516000 }), 990071346838452100)
})
