import { ShopError } from './errors.mjs'

const BLOCK_POINTS = 100
const BLOCK_CENTS = 100
const SILVER_FROM = 500
const GOLD_FROM = 2000

function checkPoints(points) {
  if (!Number.isSafeInteger(points) || points < 0) {
    throw new ShopError('BAD_POINTS', 'points must be a non-negative integer')
  }
}

export function pointsFor(order) {
  const { subtotal, discount = 0, member = false } = order
  const paid = subtotal - discount
  if (!Number.isSafeInteger(paid)) {
    throw new ShopError('BAD_AMOUNT', 'subtotal and discount must be integer cents')
  }
  const points = Math.max(0, Math.floor(paid / 100))
  return member ? points * 2 : points
}

export function tierFor(points) {
  checkPoints(points)
  if (points >= GOLD_FROM) return 'gold'
  if (points >= SILVER_FROM) return 'silver'
  return 'bronze'
}

export function redeemPoints(points, wanted) {
  checkPoints(points)
  if (!Number.isSafeInteger(wanted) || wanted <= 0 || wanted % BLOCK_POINTS !== 0) {
    throw new ShopError('BAD_POINTS', 'wanted must be a positive multiple of 100')
  }
  if (wanted > points) {
    throw new ShopError('NOT_ENOUGH_POINTS', `only ${points} points available`)
  }
  return { points: points - wanted, cents: (wanted / BLOCK_POINTS) * BLOCK_CENTS }
}
