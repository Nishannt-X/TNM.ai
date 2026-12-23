import { ShopError } from './errors.mjs'

export function quoteShipping({ subtotal, weightGrams, express = false, member = false }) {
  if (typeof weightGrams !== 'number' || !Number.isFinite(weightGrams) || weightGrams <= 0) {
    throw new ShopError('BAD_WEIGHT', 'weightGrams must be above zero')
  }
  const standard = 500 + 100 * (Math.ceil(weightGrams / 1000) - 1)
  if (express) return standard * 2
  const freeFrom = member ? 3500 : 5000
  return subtotal >= freeFrom ? 0 : standard
}
