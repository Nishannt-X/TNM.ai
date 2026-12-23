import { ShopError } from './errors.mjs'

function checkAmount(amount) {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new ShopError('BAD_AMOUNT', 'amount must be a non-negative integer')
  }
}

export function createGiftCard({ code, balance, expiresAt } = {}) {
  if (typeof code !== 'string' || code.trim() === '') {
    throw new ShopError('BAD_GIFT_CARD', 'code must be a non-empty string')
  }
  if (!Number.isSafeInteger(balance) || balance <= 0) {
    throw new ShopError('BAD_GIFT_CARD', 'balance must be an integer above 0')
  }
  if (expiresAt !== undefined && expiresAt !== null && !Number.isSafeInteger(expiresAt)) {
    throw new ShopError('BAD_GIFT_CARD', 'expiresAt must be epoch milliseconds')
  }
  return { code, balance, originalBalance: balance, expiresAt: expiresAt ?? null }
}

export function redeem(card, amount, now) {
  checkAmount(amount)
  if (card.expiresAt !== null && card.expiresAt !== undefined && now >= card.expiresAt) {
    throw new ShopError('GIFT_CARD_EXPIRED', `gift card ${card.code} has expired`)
  }
  const used = Math.min(amount, card.balance)
  const remaining = card.balance - used
  return { card: { ...card, balance: remaining }, used, remaining }
}

export function refundTo(card, amount) {
  checkAmount(amount)
  const balance = Math.min(card.balance + amount, card.originalBalance)
  return { ...card, balance }
}
