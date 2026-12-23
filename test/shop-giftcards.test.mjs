import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGiftCard, redeem, refundTo } from '../shop/giftcards.mjs'
import { ShopError } from '../shop/errors.mjs'

const bad = { code: 'BAD_GIFT_CARD' }

test('createGiftCard: builds a card from valid input', () => {
  assert.deepEqual(createGiftCard({ code: 'G1', balance: 1, expiresAt: 5000 }), {
    code: 'G1',
    balance: 1,
    originalBalance: 1,
    expiresAt: 5000
  })
  assert.equal(createGiftCard({ code: 'G1', balance: 2500 }).balance, 2500)
  assert.equal(createGiftCard({ code: 'G1', balance: 2500 }).expiresAt, null)
  assert.equal(createGiftCard({ code: 'G1', balance: 2500, expiresAt: null }).expiresAt, null)
  assert.equal(createGiftCard({ code: 'G1', balance: 2500, expiresAt: 0 }).expiresAt, 0)
})

test('createGiftCard: balance must be an integer above 0 (BAD_GIFT_CARD)', () => {
  for (const balance of [0, -1, 1.5, NaN, Infinity, '100', null, undefined]) {
    assert.throws(() => createGiftCard({ code: 'G1', balance }), bad, `balance ${String(balance)}`)
  }
  assert.throws(() => createGiftCard({ code: 'G1', balance: 0 }), (error) => error instanceof ShopError)
})

test('createGiftCard: code must be non-empty (BAD_GIFT_CARD)', () => {
  for (const code of ['', '   ', undefined, null, 5]) {
    assert.throws(() => createGiftCard({ code, balance: 100 }), bad, `code ${String(code)}`)
  }
  assert.equal(createGiftCard({ code: 'x', balance: 100 }).code, 'x')
  assert.throws(() => createGiftCard(), bad)
})

test('createGiftCard: expiresAt must be epoch milliseconds when given (BAD_GIFT_CARD)', () => {
  for (const expiresAt of ['soon', 1.5, NaN]) {
    assert.throws(() => createGiftCard({ code: 'G1', balance: 100, expiresAt }), bad, `expiresAt ${String(expiresAt)}`)
  }
})

test('redeem: used is the amount when the balance covers it', () => {
  const card = createGiftCard({ code: 'G1', balance: 1000, expiresAt: 5000 })
  assert.deepEqual(redeem(card, 400, 0), {
    card: { code: 'G1', balance: 600, originalBalance: 1000, expiresAt: 5000 },
    used: 400,
    remaining: 600
  })
})

test('redeem: used equals the balance when the amount is exactly the balance', () => {
  const card = createGiftCard({ code: 'G1', balance: 1000 })
  const result = redeem(card, 1000, 0)
  assert.equal(result.used, 1000)
  assert.equal(result.remaining, 0)
  assert.equal(result.card.balance, 0)
})

test('redeem: used is at most the balance (one above the balance)', () => {
  const card = createGiftCard({ code: 'G1', balance: 1000 })
  const result = redeem(card, 1001, 0)
  assert.equal(result.used, 1000)
  assert.equal(result.remaining, 0)
  assert.equal(result.card.balance, 0)
  assert.equal(redeem(card, 999, 0).used, 999)
  assert.equal(redeem(card, 999, 0).remaining, 1)
  assert.equal(redeem(card, 5000000, 0).used, 1000)
})

test('redeem: zero amount uses nothing', () => {
  const card = createGiftCard({ code: 'G1', balance: 1000 })
  const result = redeem(card, 0, 0)
  assert.equal(result.used, 0)
  assert.equal(result.remaining, 1000)
})

test('redeem: the input card is never mutated', () => {
  const card = createGiftCard({ code: 'G1', balance: 1000, expiresAt: 5000 })
  const copy = structuredClone(card)
  const result = redeem(card, 300, 0)
  assert.deepEqual(card, copy)
  assert.notEqual(result.card, card)
  const again = redeem(result.card, 2000, 0)
  assert.equal(result.card.balance, 700)
  assert.equal(again.card.balance, 0)
  assert.equal(card.balance, 1000)
  const frozen = Object.freeze(createGiftCard({ code: 'G2', balance: 50 }))
  assert.equal(redeem(frozen, 80, 0).used, 50)
})

test('redeem: bad amounts throw BAD_AMOUNT', () => {
  const card = createGiftCard({ code: 'G1', balance: 1000 })
  for (const amount of [-1, 1.5, NaN, Infinity, '5', undefined, null]) {
    assert.throws(() => redeem(card, amount, 0), { code: 'BAD_AMOUNT' }, `amount ${String(amount)}`)
  }
})

test('redeem: GIFT_CARD_EXPIRED at expiresAt and after, fine one before', () => {
  const card = createGiftCard({ code: 'G1', balance: 1000, expiresAt: 5000 })
  assert.equal(redeem(card, 100, 4999).used, 100)
  assert.throws(() => redeem(card, 100, 5000), { code: 'GIFT_CARD_EXPIRED' })
  assert.throws(() => redeem(card, 100, 5001), { code: 'GIFT_CARD_EXPIRED' })
  assert.throws(() => redeem(card, 100, 9999999), { code: 'GIFT_CARD_EXPIRED' })
})

test('redeem: GIFT_CARD_EXPIRED applies to expiresAt 0 and the card is untouched', () => {
  const card = createGiftCard({ code: 'G1', balance: 1000, expiresAt: 0 })
  assert.throws(() => redeem(card, 100, 0), { code: 'GIFT_CARD_EXPIRED' })
  assert.equal(card.balance, 1000)
})

test('redeem: a card without expiresAt never expires', () => {
  const card = createGiftCard({ code: 'G1', balance: 1000 })
  assert.equal(redeem(card, 100, Number.MAX_SAFE_INTEGER).used, 100)
})

test('refundTo: adds the amount back to the balance', () => {
  const card = createGiftCard({ code: 'G1', balance: 1000, expiresAt: 5000 })
  const spent = redeem(card, 700, 0).card
  assert.deepEqual(refundTo(spent, 200), {
    code: 'G1',
    balance: 500,
    originalBalance: 1000,
    expiresAt: 5000
  })
  assert.equal(refundTo(spent, 0).balance, 300)
})

test('refundTo: never goes above the original balance', () => {
  const card = createGiftCard({ code: 'G1', balance: 1000 })
  const spent = redeem(card, 700, 0).card
  assert.equal(refundTo(spent, 700).balance, 1000)
  assert.equal(refundTo(spent, 699).balance, 999)
  assert.equal(refundTo(spent, 701).balance, 1000)
  assert.equal(refundTo(spent, 100000).balance, 1000)
  assert.equal(refundTo(card, 1).balance, 1000)
})

test('refundTo: original balance survives several redeem and refund rounds', () => {
  let card = createGiftCard({ code: 'G1', balance: 500 })
  card = redeem(card, 500, 0).card
  card = refundTo(card, 200)
  card = redeem(card, 50, 0).card
  card = refundTo(card, 1000)
  assert.equal(card.balance, 500)
  assert.equal(card.originalBalance, 500)
})

test('refundTo: the input card is never mutated and bad amounts throw BAD_AMOUNT', () => {
  const card = createGiftCard({ code: 'G1', balance: 1000 })
  const spent = redeem(card, 600, 0).card
  const copy = structuredClone(spent)
  const result = refundTo(spent, 100)
  assert.deepEqual(spent, copy)
  assert.notEqual(result, spent)
  for (const amount of [-1, 1.5, NaN, '5', undefined]) {
    assert.throws(() => refundTo(spent, amount), { code: 'BAD_AMOUNT' }, `amount ${String(amount)}`)
  }
})
