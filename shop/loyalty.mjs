import { ShopError } from './errors.mjs'

const BLOCK = 100
const CENTS_PER_BLOCK = 100
const SILVER_FROM = 500
const GOLD_FROM = 2000

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function checkPoints(points) {
  if (!isCount(points)) throw new ShopError('BAD_POINTS', 'points must be a non-negative integer')
}

export function pointsFor(order) {
  if (order === null || typeof order !== 'object') {
    throw new ShopError('BAD_ORDER', 'pointsFor needs an order object')
  }
  const { subtotal, discount = 0, member = false } = order
  if (!isCount(subtotal)) throw new ShopError('BAD_AMOUNT', 'subtotal must be a non-negative integer of cents')
  if (!isCount(discount) || discount > subtotal) {
    throw new ShopError('BAD_AMOUNT', 'discount must be an integer of cents from 0 up to the subtotal')
  }
  if (typeof member !== 'boolean') throw new ShopError('BAD_ORDER', 'member must be true or false')
  const dollars = Math.floor((subtotal - discount) / 100)
  return member ? dollars * 2 : dollars
}

export function tierFor(points) {
  checkPoints(points)
  if (points >= GOLD_FROM) return 'gold'
  if (points >= SILVER_FROM) return 'silver'
  return 'bronze'
}

export function redeemPoints(points, wanted) {
  checkPoints(points)
  if (!Number.isSafeInteger(wanted) || wanted <= 0 || wanted % BLOCK !== 0) {
    throw new ShopError('BAD_POINTS', 'wanted must be a positive multiple of 100')
  }
  if (wanted > points) throw new ShopError('NOT_ENOUGH_POINTS', 'not enough points to redeem')
  return { points: points - wanted, cents: (wanted / BLOCK) * CENTS_PER_BLOCK }
}
