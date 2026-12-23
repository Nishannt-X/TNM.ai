import { ShopError } from './errors.mjs'

export function quoteShipping(args) {
  if (args === null || typeof args !== 'object') {
    throw new ShopError('BAD_ARGUMENTS', 'quoteShipping needs an arguments object')
  }
  const { subtotal, weightGrams, express = false, member = false } = args
  if (typeof weightGrams !== 'number' || !Number.isFinite(weightGrams) || weightGrams <= 0) {
    throw new ShopError('BAD_WEIGHT', 'weightGrams must be above zero')
  }
  if (typeof subtotal !== 'number' || !Number.isFinite(subtotal) || subtotal < 0) {
    throw new ShopError('BAD_AMOUNT', 'subtotal must be a finite number of cents, zero or more')
  }
  // Exact integer arithmetic: a double above 2^53 is a whole number of grams, and
  // dividing by 1000 in floats can land on the wrong side of a kilo boundary.
  const wholeGrams = Math.floor(weightGrams)
  const gramsCeil = BigInt(wholeGrams) + (wholeGrams < weightGrams ? 1n : 0n)
  const kilos = (gramsCeil + 999n) / 1000n
  const standard = 500n + 100n * (kilos - 1n)
  if (express) return Number(standard * 2n)
  const freeFrom = member ? 3500 : 5000
  return subtotal >= freeFrom ? 0 : Number(standard)
}
