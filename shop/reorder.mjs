import { ShopError } from './errors.mjs'
import { decimalFraction } from './money.mjs'

function isCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isPositive(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function ceilDiv(top, bottom) {
  return (top + bottom - 1n) / bottom
}

function checkRow(row) {
  if (row === null || typeof row !== 'object') throw new ShopError('BAD_ROW', 'each row must be an object')
  if (typeof row.sku !== 'string' || row.sku === '') throw new ShopError('BAD_SKU', 'sku must be a non-empty string')
  if (!isCount(row.available)) throw new ShopError('BAD_STOCK', 'available must be zero or more')
  if (!isCount(row.soldLastDays)) throw new ShopError('BAD_SALES', 'soldLastDays must be zero or more')
  if (!Number.isSafeInteger(row.packSize) || row.packSize < 1) {
    throw new ShopError('BAD_PACK_SIZE', 'packSize must be a whole number of at least 1')
  }
}

// Every number is turned into an exact fraction of its shortest decimal form, so
// float noise can never tip a comparison or the pack rounding.
export function reorderPlan(rows, options) {
  if (!Array.isArray(rows)) throw new ShopError('BAD_ARGUMENTS', 'rows must be an array')
  if (options === null || typeof options !== 'object') {
    throw new ShopError('BAD_ARGUMENTS', 'reorderPlan needs an options object')
  }
  const { days, leadDays } = options
  if (!isPositive(days)) throw new ShopError('BAD_DAYS', 'days must be above zero')
  if (!isPositive(leadDays)) throw new ShopError('BAD_LEAD_DAYS', 'leadDays must be above zero')
  for (const row of rows) checkRow(row)

  const span = decimalFraction(days)
  const lead = decimalFraction(leadDays)
  const picked = []
  for (const row of rows) {
    const sold = decimalFraction(row.soldLastDays)
    if (sold.num === 0n) continue
    const stock = decimalFraction(row.available)
    // rate = sold / days = rateNum / rateDen
    const rateNum = sold.num * span.den
    const rateDen = sold.den * span.num
    // Reorder when available < rate * lead * 1.5, compared without dividing.
    const lhs = 2n * stock.num * rateDen * lead.den
    const rhs = 3n * rateNum * lead.num * stock.den
    if (lhs >= rhs) continue
    // Target = rate * lead * 3 as targetNum / targetDen.
    const targetNum = 3n * rateNum * lead.num
    const targetDen = rateDen * lead.den
    const pack = BigInt(row.packSize)
    const missing = targetNum * stock.den - stock.num * targetDen
    const packs = ceilDiv(missing, targetDen * stock.den * pack)
    const quantity = packs * pack
    if (quantity > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new ShopError('BAD_QUANTITY', 'order quantity is too large')
    }
    // Days of stock left = available / rate = leftNum / leftDen.
    picked.push({
      sku: row.sku,
      quantity: Number(quantity),
      leftNum: stock.num * rateDen,
      leftDen: stock.den * rateNum
    })
  }
  picked.sort((a, b) => {
    const left = a.leftNum * b.leftDen
    const right = b.leftNum * a.leftDen
    if (left !== right) return left < right ? -1 : 1
    return a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0
  })
  return picked.map(({ sku, quantity }) => ({ sku, quantity }))
}
