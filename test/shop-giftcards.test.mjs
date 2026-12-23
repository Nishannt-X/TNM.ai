import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGiftCard, redeem, refundTo } from '../shop/giftcards.mjs'
import { ShopError } from '../shop/errors.mjs'

const bad = { code: 'BAD_GIFT_CARD' }

test('createGiftCard builds a card from valid input', () => {
  const card = createGiftCard({ code: 'GC1', balance: 1000, expiresAt: 5000 })
  assert.equal(card.code, 'GC1')
  assert.equal(card.balance, 1000)
  assert.equal(card.expiresAt, 5000)
  assert.equal(createGiftCard({ code: 'X', balance: 1 }).balance, 1)
  assert.equal(createGiftCard({ code: 'X', balance: 1 }).expiresAt, undefined)
})

test('createGiftCard validates balance: integer above 0 (BAD_GIFT_CARD)', () => {
  assert.throws(() => createGiftCard({ code: 'A', balance: 0 }), bad)
  assert.throws(() => createGiftCard({ code: 'A', balance: -1 }), bad)
  assert.throws(() => createGiftCard({ code: 'A', balance: 1.5 }), bad)
  assert.throws(() => createGiftCard({ code: 'A', balance: '100' }), bad)
  assert.throws(() => createGiftCard({ code: 'A', balance: NaN }), bad)
  assert.throws(() => createGiftCard({ code: 'A', balance: Infinity }), bad)
  assert.throws(() => createGiftCard({ code: 'A' }), bad)
  assert.throws(() => createGiftCard(), bad)
  assert.equal(createGiftCard({ code: 'A', balance: 1 }).balance, 1)
})

test('createGiftCard validates code: non-empty string (BAD_GIFT_CARD)', () => {
  assert.throws(() => createGiftCard({ code: '', balance: 100 }), bad)
  assert.throws(() => createGiftCard({ balance: 100 }), bad)
  assert.throws(() => createGiftCard({ code: 5, balance: 100 }), bad)
  assert.throws(() => createGiftCard({ code: null, balance: 100 }), bad)
  assert.throws(() => createGiftCard({ code: 'A', balance: 100, expiresAt: 'soon' }), bad)
  assert.throws(() => createGiftCard({ code: 'A', balance: 100, expiresAt: 1.5 }), bad)
  assert.throws(() => createGiftCard({ code: 'A', balance: 100, expiresAt: null }), bad)
  assert.ok(createGiftCard({ code: 'A', balance: 100 }) instanceof Object)
  try {
    createGiftCard({ code: '', balance: 100 })
    assert.fail('should throw')
  } catch (err) {
    assert.ok(err instanceof ShopError)
    assert.equal(err.code, 'BAD_GIFT_CARD')
  }
})

test('redeem uses part of the balance and returns card, used, remaining', () => {
  const card = createGiftCard({ code: 'GC', balance: 1000, expiresAt: 5000 })
  const result = redeem(card, 300, 100)
  assert.equal(result.used, 300)
  assert.equal(result.remaining, 700)
  assert.equal(result.card.balance, 700)
  assert.equal(result.card.code, 'GC')
  assert.equal(result.card.expiresAt, 5000)
})

test('redeem used is at most the balance: equal, one below, one above', () => {
  const card = createGiftCard({ code: 'GC', balance: 1000 })
  const equal = redeem(card, 1000, 0)
  assert.equal(equal.used, 1000)
  assert.equal(equal.remaining, 0)
  assert.equal(equal.card.balance, 0)
  const below = redeem(card, 999, 0)
  assert.equal(below.used, 999)
  assert.equal(below.remaining, 1)
  const above = redeem(card, 1001, 0)
  assert.equal(above.used, 1000)
  assert.equal(above.remaining, 0)
  assert.equal(above.card.balance, 0)
  assert.equal(redeem(card, 5000, 0).used, 1000)
})

test('redeem never mutates the input card', () => {
  const card = createGiftCard({ code: 'GC', balance: 1000, expiresAt: 5000 })
  const snapshot = structuredClone(card)
  const result = redeem(card, 400, 0)
  assert.deepEqual(card, snapshot)
  assert.notEqual(result.card, card)
  assert.equal(card.balance, 1000)
  redeem(card, 5000, 0)
  assert.deepEqual(card, snapshot)
  const frozen = Object.freeze({ ...card })
  assert.equal(redeem(frozen, 1, 0).used, 1)
})

test('redeem rejects a bad amount', () => {
  const card = createGiftCard({ code: 'GC', balance: 1000 })
  assert.throws(() => redeem(card, 0, 0), { code: 'BAD_AMOUNT' })
  assert.throws(() => redeem(card, -5, 0), { code: 'BAD_AMOUNT' })
  assert.throws(() => redeem(card, 1.5, 0), { code: 'BAD_AMOUNT' })
  assert.throws(() => redeem(card, '5', 0), { code: 'BAD_AMOUNT' })
  assert.equal(redeem(card, 1, 0).used, 1)
})

test('redeem at or after expiresAt throws GIFT_CARD_EXPIRED', () => {
  const card = createGiftCard({ code: 'GC', balance: 1000, expiresAt: 5000 })
  assert.equal(redeem(card, 100, 4999).used, 100)
  assert.throws(() => redeem(card, 100, 5000), { code: 'GIFT_CARD_EXPIRED' })
  assert.throws(() => redeem(card, 100, 5001), { code: 'GIFT_CARD_EXPIRED' })
  assert.throws(() => redeem(card, 100, 99999), { code: 'GIFT_CARD_EXPIRED' })
})

test('redeem without expiresAt never expires', () => {
  const card = createGiftCard({ code: 'GC', balance: 1000 })
  assert.equal(redeem(card, 100, Number.MAX_SAFE_INTEGER).used, 100)
})

test('redeem at epoch 0 expiry is expired at now 0', () => {
  const card = createGiftCard({ code: 'GC', balance: 1000, expiresAt: 0 })
  assert.throws(() => redeem(card, 100, 0), { code: 'GIFT_CARD_EXPIRED' })
})

test('refundTo adds the balance back', () => {
  const card = createGiftCard({ code: 'GC', balance: 1000 })
  const spent = redeem(card, 600, 0).card
  const back = refundTo(spent, 250)
  assert.equal(back.balance, 650)
  assert.equal(back.code, 'GC')
  assert.equal(spent.balance, 400)
})

test('refundTo never goes above the original balance: one below, equal, one above', () => {
  const card = createGiftCard({ code: 'GC', balance: 1000, expiresAt: 7 })
  const spent = redeem(card, 600, 0).card
  assert.equal(refundTo(spent, 599).balance, 999)
  assert.equal(refundTo(spent, 600).balance, 1000)
  assert.equal(refundTo(spent, 601).balance, 1000)
  assert.equal(refundTo(spent, 100000).balance, 1000)
  assert.equal(refundTo(card, 1).balance, 1000)
  assert.equal(refundTo(spent, 601).expiresAt, 7)
})

test('refundTo keeps the cap after repeated redeem and refund', () => {
  let card = createGiftCard({ code: 'GC', balance: 500 })
  card = redeem(card, 500, 0).card
  card = refundTo(card, 200)
  card = refundTo(card, 200)
  assert.equal(card.balance, 400)
  card = refundTo(card, 200)
  assert.equal(card.balance, 500)
  card = redeem(card, 100, 0).card
  assert.equal(refundTo(card, 1000).balance, 500)
})

test('refundTo does not mutate the input card and rejects a bad amount', () => {
  const card = redeem(createGiftCard({ code: 'GC', balance: 1000 }), 500, 0).card
  const snapshot = structuredClone(card)
  const back = refundTo(card, 100)
  assert.deepEqual(card, snapshot)
  assert.notEqual(back, card)
  assert.throws(() => refundTo(card, 0), { code: 'BAD_AMOUNT' })
  assert.throws(() => refundTo(card, -1), { code: 'BAD_AMOUNT' })
  assert.throws(() => refundTo(card, 2.5), { code: 'BAD_AMOUNT' })
  assert.equal(refundTo(card, 1).balance, 501)
})
