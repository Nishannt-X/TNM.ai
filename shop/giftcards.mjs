import { ShopError } from './errors.mjs'

// A gift card is { code, balance, originalBalance, expiresAt }. expiresAt is
// epoch milliseconds, or null when the card never expires.
export function createGiftCard({ code, balance, expiresAt } = {}) {
  if (typeof code !== 'string' || code.trim() === '') {
    throw new ShopError('BAD_GIFT_CARD', 'code must be a non-empty string')
  }
  if (!Number.isSafeInteger(balance) || balance <= 0) {
    throw new ShopError('BAD_GIFT_CARD', 'balance must be an integer above zero')
  }
  if (expiresAt !== undefined && expiresAt !== null && !Number.isFinite(expiresAt)) {
    throw new ShopError('BAD_GIFT_CARD', 'expiresAt must be epoch milliseconds')
  }
  return { code, balance, originalBalance: balance, expiresAt: expiresAt ?? null }
}

function checkAmount(amount) {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new ShopError('BAD_AMOUNT', 'amount must be an integer above zero')
  }
}

// Takes up to `amount` from the card. The input card is not changed.
export function redeem(card, amount, now) {
  checkAmount(amount)
  if (typeof now !== 'number' || !Number.isFinite(now)) {
    throw new ShopError('BAD_TIME', 'now must be epoch milliseconds')
  }
  if (card.expiresAt !== null && card.expiresAt !== undefined && now >= card.expiresAt) {
    throw new ShopError('GIFT_CARD_EXPIRED', 'gift card has expired')
  }
  const used = Math.min(amount, card.balance)
  const remaining = card.balance - used
  return { card: { ...card, balance: remaining }, used, remaining }
}

// Puts `amount` back on the card, never above the original balance.
export function refundTo(card, amount) {
  checkAmount(amount)
  const balance = Math.min(card.originalBalance, card.balance + amount)
  return { ...card, balance }
}
