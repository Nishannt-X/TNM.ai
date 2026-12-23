import { ShopError } from './errors.mjs'
import { decimalFraction } from './money.mjs'

// rate is a fraction, e.g. 0.0825 for 8.25%.
export function taxFor(lines, rate) {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw new ShopError('BAD_RATE', 'rate must be a fraction from 0 to 1')
  }
  let taxable = 0n
  for (const line of lines) {
    if (!Number.isSafeInteger(line.amount) || line.amount < 0) {
      throw new ShopError('BAD_AMOUNT', 'amount must be a non-negative integer')
    }
    if (line.taxable) taxable += BigInt(line.amount)
  }
  const { num, den } = decimalFraction(rate)
  return Number((2n * taxable * num + den) / (2n * den))
}
