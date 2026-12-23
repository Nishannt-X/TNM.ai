import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ShopError } from '../shop/errors.mjs'
import { createGiftCard, redeem, refundTo } from '../shop/giftcards.mjs'

function codeOf(fn) {
  try {
    fn()
  } catch (error) {
    assert.ok(error instanceof ShopError)
    return error.code
  }
  return undefined
}

const card = () => createGiftCard({ code: 'GC-1', balance: 1000, expiresAt: 5000 })

test('createGiftCard builds a card with the given fields', () => {
  assert.deepEqual(card(), { code: 'GC-1', balance: 1000, originalBalance: 1000, expiresAt: 5000 })
})

test('createGiftCard accepts a balance of exactly 1 and a card without expiry', () => {
  const c = createGiftCard({ code: 'X', balance: 1 })
  assert.equal(c.balance, 1)
  assert.equal(c.expiresAt, undefined)
  assert.equal(redeem(c, 1, 1e15).used, 1)
})

test('createGiftCard rejects a balance of 0 with BAD_GIFT_CARD', () => {
  assert.equal(codeOf(() => createGiftCard({ code: 'A', balance: 0, expiresAt: 1 })), 'BAD_GIFT_CARD')
})

test('createGiftCard rejects negative, fractional, non-number and non-finite balances with BAD_GIFT_CARD', () => {
  for (const balance of [-1, 1.5, 0.1, NaN, Infinity, '100', null, undefined, 2 ** 53]) {
    assert.equal(codeOf(() => createGiftCard({ code: 'A', balance, expiresAt: 1 })), 'BAD_GIFT_CARD', String(balance))
  }
})

test('createGiftCard rejects an empty or non-string code with BAD_GIFT_CARD', () => {
  for (const code of ['', '   ', undefined, null, 5, {}]) {
    assert.equal(codeOf(() => createGiftCard({ code, balance: 100, expiresAt: 1 })), 'BAD_GIFT_CARD', String(code))
  }
})

test('createGiftCard rejects a bad expiresAt and missing input with BAD_GIFT_CARD', () => {
  for (const expiresAt of [NaN, Infinity, '5', null]) {
    assert.equal(codeOf(() => createGiftCard({ code: 'A', balance: 100, expiresAt })), 'BAD_GIFT_CARD', String(expiresAt))
  }
  assert.equal(codeOf(() => createGiftCard()), 'BAD_GIFT_CARD')
})

test('redeem returns card, used and remaining for a partial redemption', () => {
  const result = redeem(card(), 300, 100)
  assert.equal(result.used, 300)
  assert.equal(result.remaining, 700)
  assert.equal(result.card.balance, 700)
  assert.equal(result.card.code, 'GC-1')
  assert.equal(result.card.expiresAt, 5000)
  assert.equal(result.card.originalBalance, 1000)
})

test('redeem used equals the amount when it is exactly the balance', () => {
  const result = redeem(card(), 1000, 100)
  assert.equal(result.used, 1000)
  assert.equal(result.remaining, 0)
  assert.equal(result.card.balance, 0)
})

test('redeem used is capped at the balance when the amount is one above or far above', () => {
  const one = redeem(card(), 1001, 100)
  assert.equal(one.used, 1000)
  assert.equal(one.remaining, 0)
  const many = redeem(card(), 5000000, 100)
  assert.equal(many.used, 1000)
  assert.equal(many.card.balance, 0)
})

test('redeem used is one when the amount is 1', () => {
  const result = redeem(card(), 1, 100)
  assert.equal(result.used, 1)
  assert.equal(result.remaining, 999)
})

test('redeem never mutates the input card', () => {
  const input = card()
  Object.freeze(input)
  const before = { ...input }
  const result = redeem(input, 400, 100)
  assert.deepEqual(input, before)
  assert.notEqual(result.card, input)
  const again = redeem(result.card, 100, 100)
  assert.equal(result.card.balance, 600)
  assert.equal(again.card.balance, 500)
})

test('redeem on an empty card uses nothing', () => {
  const empty = redeem(card(), 1000, 100).card
  const result = redeem(empty, 50, 100)
  assert.equal(result.used, 0)
  assert.equal(result.remaining, 0)
})

test('redeem rejects a bad amount with BAD_AMOUNT', () => {
  for (const amount of [0, -5, 1.5, NaN, Infinity, '5', undefined]) {
    assert.equal(codeOf(() => redeem(card(), amount, 100)), 'BAD_AMOUNT', String(amount))
  }
})

test('redeem rejects a bad card with BAD_GIFT_CARD', () => {
  assert.equal(codeOf(() => redeem(null, 5, 100)), 'BAD_GIFT_CARD')
  assert.equal(codeOf(() => redeem({ code: 'A', balance: 5 }, 5, 100)), 'BAD_GIFT_CARD')
  assert.equal(codeOf(() => redeem({ ...card(), balance: -1 }, 5, 100)), 'BAD_GIFT_CARD')
  assert.equal(codeOf(() => redeem({ ...card(), balance: 1001 }, 5, 100)), 'BAD_GIFT_CARD')
  assert.equal(codeOf(() => redeem({ ...card(), code: '' }, 5, 100)), 'BAD_GIFT_CARD')
})

test('redeem rejects a non-finite now', () => {
  assert.equal(codeOf(() => redeem(card(), 5, NaN)), 'BAD_TIME')
  assert.equal(codeOf(() => redeem(card(), 5, undefined)), 'BAD_TIME')
})

test('redeem works one millisecond before expiresAt', () => {
  assert.equal(redeem(card(), 100, 4999).used, 100)
})

test('redeem at expiresAt throws GIFT_CARD_EXPIRED', () => {
  assert.equal(codeOf(() => redeem(card(), 100, 5000)), 'GIFT_CARD_EXPIRED')
})

test('redeem after expiresAt throws GIFT_CARD_EXPIRED', () => {
  assert.equal(codeOf(() => redeem(card(), 100, 5001)), 'GIFT_CARD_EXPIRED')
  assert.equal(codeOf(() => redeem(card(), 100, 1e15)), 'GIFT_CARD_EXPIRED')
})

test('redeem treats expiresAt of 0 as an expiry', () => {
  const c = createGiftCard({ code: 'Z', balance: 10, expiresAt: 0 })
  assert.equal(codeOf(() => redeem(c, 1, 0)), 'GIFT_CARD_EXPIRED')
  assert.equal(redeem(c, 1, -1).used, 1)
})

test('refundTo adds the amount back to the balance', () => {
  const spent = redeem(card(), 600, 100).card
  const back = refundTo(spent, 250)
  assert.equal(back.balance, 650)
  assert.equal(back.code, 'GC-1')
  assert.equal(back.expiresAt, 5000)
  assert.equal(back.originalBalance, 1000)
})

test('refundTo reaches exactly the original balance but not above', () => {
  const spent = redeem(card(), 600, 100).card
  assert.equal(refundTo(spent, 600).balance, 1000)
  assert.equal(refundTo(spent, 601).balance, 1000)
  assert.equal(refundTo(spent, 99999).balance, 1000)
  assert.equal(refundTo(card(), 1).balance, 1000)
})

test('refundTo adds 1 cent to a card one below the original', () => {
  const spent = redeem(card(), 1, 100).card
  assert.equal(refundTo(spent, 1).balance, 1000)
  const empty = redeem(card(), 1000, 100).card
  assert.equal(refundTo(empty, 1).balance, 1)
})

test('refundTo does not mutate the input card', () => {
  const spent = Object.freeze(redeem(card(), 600, 100).card)
  const before = { ...spent }
  const back = refundTo(spent, 100)
  assert.deepEqual(spent, before)
  assert.notEqual(back, spent)
  assert.equal(spent.balance, 400)
})

test('refundTo rejects a bad amount with BAD_AMOUNT and a bad card with BAD_GIFT_CARD', () => {
  for (const amount of [0, -1, 2.5, NaN, Infinity, '5', undefined]) {
    assert.equal(codeOf(() => refundTo(card(), amount)), 'BAD_AMOUNT', String(amount))
  }
  assert.equal(codeOf(() => refundTo(undefined, 5)), 'BAD_GIFT_CARD')
  assert.equal(codeOf(() => refundTo({ code: 'A', balance: 5, expiresAt: 1 }, 5)), 'BAD_GIFT_CARD')
})

test('createGiftCard(null) and other non-object input throw ShopError BAD_GIFT_CARD', () => {
  for (const input of [null, undefined, 5, 'GC-1', true]) {
    assert.equal(codeOf(() => createGiftCard(input)), 'BAD_GIFT_CARD', String(input))
  }
})

test('refundTo works on an expired card, since only redeeming checks expiry', () => {
  const spent = redeem(card(), 500, 100).card
  assert.equal(refundTo(spent, 100).balance, 600)
})
