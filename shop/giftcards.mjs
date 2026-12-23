import { ShopError } from './errors.mjs'

function checkAmount(amount) {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new ShopError('BAD_AMOUNT', 'amount must be a positive integer number of cents')
  }
}

export function createGiftCard({ code, balance, expiresAt } = {}) {
  if (typeof code !== 'string' || code === '') {
    throw new ShopError('BAD_GIFT_CARD', 'code must be a non-empty string')
  }
  if (!Number.isSafeInteger(balance) || balance <= 0) {
    throw new ShopError('BAD_GIFT_CARD', 'balance must be a positive integer number of cents')
  }
  if (expiresAt !== undefined && !Number.isSafeInteger(expiresAt)) {
    throw new ShopError('BAD_GIFT_CARD', 'expiresAt must be epoch milliseconds')
  }
  const card = { code, balance, initialBalance: balance }
  if (expiresAt !== undefined) card.expiresAt = expiresAt
  return card
}

export function redeem(card, amount, now) {
  checkAmount(amount)
  if (card.expiresAt !== undefined && now >= card.expiresAt) {
    throw new ShopError('GIFT_CARD_EXPIRED', `gift card ${card.code} expired`)
  }
  const used = Math.min(amount, card.balance)
  return { card: { ...card, balance: card.balance - used }, used, remaining: card.balance - used }
}

export function refundTo(card, amount) {
  checkAmount(amount)
  const balance = Math.min(card.balance + amount, card.initialBalance)
  return { ...card, balance }
}
