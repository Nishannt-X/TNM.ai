import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGiftCard, redeem, refundTo } from '../shop/giftcards.mjs'

const bad = { code: 'BAD_GIFT_CARD' }

test('createGiftCard builds a card with exact fields', () => {
  assert.deepEqual(createGiftCard({ code: 'GC-1', balance: 2500, expiresAt: 1000 }), {
    code: 'GC-1',
    balance: 2500,
    originalBalance: 2500,
    expiresAt: 1000,
  })
  assert.equal(createGiftCard({ code: 'GC-1', balance: 1 }).expiresAt, null)
  assert.equal(createGiftCard({ code: 'GC-1', balance: 1, expiresAt: null }).expiresAt, null)
  assert.equal(createGiftCard({ code: 'GC-1', balance: 1, expiresAt: 0 }).expiresAt, 0)
})

test('createGiftCard validates balance: integer above 0 (BAD_GIFT_CARD)', () => {
  assert.equal(createGiftCard({ code: 'A', balance: 1 }).balance, 1)
  for (const balance of [0, -1, -500, 1.5, 0.1, NaN, Infinity, '100', null, undefined]) {
    assert.throws(() => createGiftCard({ code: 'A', balance }), bad, String(balance))
  }
})

test('createGiftCard validates code: non-empty (BAD_GIFT_CARD)', () => {
  for (const code of ['', '   ', 42, null, undefined, {}]) {
    assert.throws(() => createGiftCard({ code, balance: 100 }), bad, String(code))
  }
  assert.throws(() => createGiftCard(), bad)
  assert.throws(() => createGiftCard({ code: 'A', balance: 100, expiresAt: 'soon' }), bad)
  assert.throws(() => createGiftCard({ code: 'A', balance: 100, expiresAt: NaN }), bad)
})

test('redeem uses the full amount when balance covers it', () => {
  const card = createGiftCard({ code: 'A', balance: 1000 })
  const result = redeem(card, 400, 0)
  assert.equal(result.used, 400)
  assert.equal(result.remaining, 600)
  assert.equal(result.card.balance, 600)
  assert.equal(result.card.code, 'A')
  assert.equal(result.card.originalBalance, 1000)
})

test('redeem used is at most the balance (amount equal, one above, far above)', () => {
  const card = createGiftCard({ code: 'A', balance: 1000 })
  assert.deepEqual(
    [redeem(card, 999, 0).used, redeem(card, 999, 0).remaining],
    [999, 1],
  )
  const exact = redeem(card, 1000, 0)
  assert.equal(exact.used, 1000)
  assert.equal(exact.remaining, 0)
  assert.equal(exact.card.balance, 0)
  const over = redeem(card, 1001, 0)
  assert.equal(over.used, 1000)
  assert.equal(over.remaining, 0)
  assert.equal(over.card.balance, 0)
  assert.equal(redeem(card, 99999, 0).used, 1000)
  const drained = redeem(over.card, 50, 0)
  assert.equal(drained.used, 0)
  assert.equal(drained.remaining, 0)
})

test('redeem never mutates the input card', () => {
  const card = Object.freeze(createGiftCard({ code: 'A', balance: 1000, expiresAt: 5000 }))
  const before = structuredClone(card)
  const result = redeem(card, 300, 100)
  assert.deepEqual(card, before)
  assert.notEqual(result.card, card)
  assert.equal(card.balance, 1000)
  redeem(card, 5000, 100)
  assert.deepEqual(card, before)
})

test('redeem rejects bad amounts and bad time', () => {
  const card = createGiftCard({ code: 'A', balance: 1000 })
  for (const amount of [0, -1, 1.5, NaN, '5', undefined]) {
    assert.throws(() => redeem(card, amount, 0), { code: 'BAD_AMOUNT' }, String(amount))
  }
  assert.throws(() => redeem(card, 10, undefined), { code: 'BAD_TIME' })
  assert.throws(() => redeem(card, 10, NaN), { code: 'BAD_TIME' })
})

test('redeem expiry: one before works, at and after throws GIFT_CARD_EXPIRED', () => {
  const card = createGiftCard({ code: 'A', balance: 1000, expiresAt: 5000 })
  assert.equal(redeem(card, 100, 4999).used, 100)
  assert.equal(redeem(card, 100, 0).used, 100)
  assert.throws(() => redeem(card, 100, 5000), { code: 'GIFT_CARD_EXPIRED' })
  assert.throws(() => redeem(card, 100, 5001), { code: 'GIFT_CARD_EXPIRED' })
  assert.throws(() => redeem(card, 100, 99999), { code: 'GIFT_CARD_EXPIRED' })
})

test('redeem expiry: expiresAt 0 expires at time 0, no expiresAt never expires', () => {
  const zero = createGiftCard({ code: 'A', balance: 10, expiresAt: 0 })
  assert.throws(() => redeem(zero, 1, 0), { code: 'GIFT_CARD_EXPIRED' })
  const open = createGiftCard({ code: 'A', balance: 10 })
  assert.equal(redeem(open, 1, Number.MAX_SAFE_INTEGER).used, 1)
})

test('refundTo adds the balance back', () => {
  const card = createGiftCard({ code: 'A', balance: 1000 })
  const spent = redeem(card, 700, 0).card
  const back = refundTo(spent, 200)
  assert.equal(back.balance, 500)
  assert.equal(back.code, 'A')
  assert.equal(back.originalBalance, 1000)
  assert.equal(refundTo(spent, 1).balance, 301)
})

test('refundTo never goes above the original balance (equal, one above, far above)', () => {
  const card = createGiftCard({ code: 'A', balance: 1000 })
  const spent = redeem(card, 700, 0).card
  assert.equal(refundTo(spent, 699).balance, 999)
  assert.equal(refundTo(spent, 700).balance, 1000)
  assert.equal(refundTo(spent, 701).balance, 1000)
  assert.equal(refundTo(spent, 100000).balance, 1000)
  assert.equal(refundTo(card, 1).balance, 1000)
})

test('refundTo does not mutate the card, rejects bad amounts, works after expiry', () => {
  const card = Object.freeze({ ...createGiftCard({ code: 'A', balance: 1000, expiresAt: 10 }), balance: 400 })
  const before = structuredClone(card)
  const back = refundTo(card, 100)
  assert.deepEqual(card, before)
  assert.equal(back.balance, 500)
  assert.equal(back.expiresAt, 10)
  for (const amount of [0, -5, 2.5, NaN, '3', undefined]) {
    assert.throws(() => refundTo(card, amount), { code: 'BAD_AMOUNT' }, String(amount))
  }
})
