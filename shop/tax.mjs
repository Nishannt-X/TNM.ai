import { ShopError } from './errors.mjs'
import { decimalFraction } from './money.mjs'

// rate is a fraction, e.g. 0.0825 for 8.25%.
export function taxFor(lines, rate) {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw new ShopError('BAD_RATE', 'rate must be a fraction from 0 to 1')
  }
  let taxable = 0n
  if (!Array.isArray(lines)) throw new ShopError('BAD_LINES', 'lines must be an array')
  for (const line of lines) {
    if (line === null || typeof line !== 'object') {
      throw new ShopError('BAD_LINE', 'each line must be an object')
    }
    if (!Number.isSafeInteger(line.amount) || line.amount < 0) {
      throw new ShopError('BAD_AMOUNT', 'amount must be a non-negative integer')
    }
    if (typeof line.taxable !== 'boolean') {
      throw new ShopError('BAD_TAXABLE', 'taxable must be true or false')
    }
    if (line.taxable) taxable += BigInt(line.amount)
  }
  const { num, den } = decimalFraction(rate)
  return Number((2n * taxable * num + den) / (2n * den))
}
