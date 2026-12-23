import { ShopError } from './errors.mjs'

const BLOCK = 100
const BLOCK_CENTS = 100

// 1 point per whole dollar of subtotal minus discount, double for members.
// An order is { subtotal, discount, member? } with money in cents.
export function pointsFor(order) {
  const { subtotal, discount = 0, member = false } = order ?? {}
  if (!Number.isSafeInteger(subtotal) || subtotal < 0) {
    throw new ShopError('BAD_AMOUNT', 'subtotal must be a non-negative integer')
  }
  if (!Number.isSafeInteger(discount) || discount < 0 || discount > subtotal) {
    throw new ShopError('BAD_AMOUNT', 'discount must be an integer between 0 and the subtotal')
  }
  const dollars = Math.floor((subtotal - discount) / 100)
  return member === true ? dollars * 2 : dollars
}

export function tierFor(points) {
  if (!Number.isSafeInteger(points) || points < 0) {
    throw new ShopError('BAD_POINTS', 'points must be a non-negative integer')
  }
  if (points >= 2000) return 'gold'
  if (points >= 500) return 'silver'
  return 'bronze'
}

// Redeems `wanted` points in blocks of 100, each block worth 100 cents.
export function redeemPoints(points, wanted) {
  if (!Number.isSafeInteger(points) || points < 0) {
    throw new ShopError('BAD_POINTS', 'points must be a non-negative integer')
  }
  if (!Number.isSafeInteger(wanted) || wanted <= 0 || wanted % BLOCK !== 0) {
    throw new ShopError('BAD_POINTS', 'wanted must be a positive multiple of 100')
  }
  if (wanted > points) throw new ShopError('NOT_ENOUGH_POINTS', 'not enough points')
  return { points: points - wanted, cents: (wanted / BLOCK) * BLOCK_CENTS }
}
