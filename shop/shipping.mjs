import { ShopError } from './errors.mjs'

export function quoteShipping({ subtotal, weightGrams, express = false, member = false }) {
  if (typeof weightGrams !== 'number' || !Number.isFinite(weightGrams) || weightGrams <= 0) {
    throw new ShopError('BAD_WEIGHT', 'weightGrams must be above zero')
  }
  let kilos = Math.max(1, Math.ceil(weightGrams / 1000))
  if (kilos * 1000 < weightGrams) kilos += 1
  else if (kilos > 1 && (kilos - 1) * 1000 >= weightGrams) kilos -= 1
  const standard = 500 + 100 * (kilos - 1)
  if (express) return standard * 2
  const freeFrom = member ? 3500 : 5000
  return subtotal >= freeFrom ? 0 : standard
}
