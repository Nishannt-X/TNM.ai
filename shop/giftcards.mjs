import { ShopError } from './errors.mjs'

function badCard(message) {
  return new ShopError('BAD_GIFT_CARD', message)
}

function checkAmount(amount) {
  if (!Number.isSafeInteger(amount) || amount < 1) {
    throw new ShopError('BAD_AMOUNT', 'amount must be a positive integer number of cents')
  }
}

function checkExpiry(expiresAt) {
  if (expiresAt !== undefined && !Number.isFinite(expiresAt)) {
    throw badCard('expiresAt must be epoch milliseconds')
  }
}

// A card made by createGiftCard keeps its original balance, so refunds have a ceiling.
function checkCard(card) {
  if (card === null || typeof card !== 'object') throw badCard('card must be an object')
  const { code, balance, originalBalance, expiresAt } = card
  if (typeof code !== 'string' || code.trim() === '') throw badCard('code must be a non-empty string')
  if (!Number.isSafeInteger(originalBalance) || originalBalance < 1) throw badCard('bad original balance')
  if (!Number.isSafeInteger(balance) || balance < 0 || balance > originalBalance) throw badCard('bad balance')
  checkExpiry(expiresAt)
}

export function createGiftCard(input) {
  const { code, balance, expiresAt } = input ?? {}
  if (typeof code !== 'string' || code.trim() === '') throw badCard('code must be a non-empty string')
  if (!Number.isSafeInteger(balance) || balance < 1) throw badCard('balance must be a positive integer')
  checkExpiry(expiresAt)
  const card = { code, balance, originalBalance: balance }
  if (expiresAt !== undefined) card.expiresAt = expiresAt
  return card
}

export function redeem(card, amount, now) {
  checkCard(card)
  checkAmount(amount)
  if (!Number.isFinite(now)) throw new ShopError('BAD_TIME', 'now must be epoch milliseconds')
  if (card.expiresAt !== undefined && now >= card.expiresAt) {
    throw new ShopError('GIFT_CARD_EXPIRED', `gift card ${card.code} has expired`)
  }
  const used = Math.min(amount, card.balance)
  return { card: { ...card, balance: card.balance - used }, used, remaining: card.balance - used }
}

export function refundTo(card, amount) {
  checkCard(card)
  checkAmount(amount)
  const balance = Math.min(card.originalBalance, card.balance + amount)
  return { ...card, balance }
}
