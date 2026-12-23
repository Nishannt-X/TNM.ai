import { ShopError } from './errors.mjs'

const COUNTED = new Set(['paid', 'shipped', 'delivered'])

// Half-up average of exact integers, rounded once: floor((2g + n) / 2n).
function averageOf(gross, count) {
  const twice = 2n * gross + count
  const divisor = 2n * count
  let quotient = twice / divisor
  if (twice % divisor < 0n) quotient -= 1n
  return Number(quotient)
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCents = (value) => Number.isSafeInteger(value) && value >= 0
const isText = (value) => typeof value === 'string' && value !== ''

function checkList(orders) {
  if (!Array.isArray(orders)) throw new ShopError('BAD_ORDERS', 'orders must be a list')
  // Index loop: a hole in a sparse list is a missing entry, not something to skip.
  for (let i = 0; i < orders.length; i++) {
    if (!isObject(orders[i])) throw new ShopError('BAD_ORDER', `order ${i} must be an object`)
  }
}

function checkOrder(order) {
  if (!isText(order.status)) throw new ShopError('BAD_ORDER', 'order status must be a non-empty string')
  if (!isCents(order.total)) throw new ShopError('BAD_AMOUNT', 'order total must be a non-negative integer number of cents')
  if (!Number.isFinite(order.createdAt)) throw new ShopError('BAD_TIME', 'order createdAt must be a finite number')
}

function checkReportOrder(order) {
  checkOrder(order)
  if (!Array.isArray(order.lines)) throw new ShopError('BAD_ORDER', 'order lines must be a list')
  for (let i = 0; i < order.lines.length; i++) {
    const line = order.lines[i]
    if (!isObject(line)) throw new ShopError('BAD_ORDER', 'order line must be an object')
    // A numeric sku is tolerated (an existing test ranks 1 and '1' as separate skus); NaN and missing are not.
    if (!isText(line.sku) && !Number.isFinite(line.sku)) throw new ShopError('BAD_SKU', 'order line sku must be a non-empty string')
    if (!Number.isSafeInteger(line.qty) || line.qty < 1) throw new ShopError('BAD_QTY', 'order line qty must be a positive integer')
  }
  if (order.refunds === undefined) return
  if (!Array.isArray(order.refunds)) throw new ShopError('BAD_ORDER', 'order refunds must be a list')
  for (let i = 0; i < order.refunds.length; i++) {
    const record = order.refunds[i]
    if (!isObject(record)) throw new ShopError('BAD_ORDER', 'refund record must be an object')
    if (!isCents(record.amount)) throw new ShopError('BAD_AMOUNT', 'refund amount must be a non-negative integer number of cents')
  }
}

function checkBound(value, name) {
  if (typeof value !== 'number' || Number.isNaN(value)) throw new ShopError('BAD_TIME', `${name} must be a number`)
}

export function salesReport(orders, options = {}) {
  checkList(orders)
  if (!isObject(options)) throw new ShopError('BAD_OPTIONS', 'options must be an object')
  const { from = -Infinity, to = Infinity } = options
  checkBound(from, 'from')
  checkBound(to, 'to')
  for (const order of orders) checkReportOrder(order)
  const picked = orders.filter(
    (order) => COUNTED.has(order.status) && order.createdAt >= from && order.createdAt < to
  )
  // Exact integer sums: float addition loses cents once a sum passes 2^53.
  const gross = picked.reduce((sum, order) => sum + BigInt(order.total), 0n)
  const refunds = picked.reduce(
    (sum, order) => (order.refunds ?? []).reduce((total, record) => total + BigInt(record.amount), sum),
    0n
  )
  const units = new Map()
  for (const order of picked) {
    for (const line of order.lines) {
      const next = (units.get(line.sku) ?? 0) + line.qty
      if (!Number.isSafeInteger(next)) throw new ShopError('BAD_QTY', 'unit count is too large to add up exactly')
      units.set(line.sku, next)
    }
  }
  const topSkus = [...units]
    .map(([sku, count]) => ({ sku, units: count }))
    .sort((a, b) => b.units - a.units || (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0))
    .slice(0, 5)
  return {
    orders: picked.length,
    gross: Number(gross),
    refunds: Number(refunds),
    net: Number(gross - refunds),
    averageOrder: picked.length === 0 ? 0 : averageOf(gross, BigInt(picked.length)),
    topSkus
  }
}

function csvField(value) {
  const text = String(value)
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function toCsv(orders) {
  checkList(orders)
  for (const order of orders) {
    checkOrder(order)
    if (!isText(order.id)) throw new ShopError('BAD_ORDER', 'order id must be a non-empty string')
    if (Number.isNaN(new Date(order.createdAt).getTime())) throw new ShopError('BAD_TIME', 'order createdAt is not a usable date')
  }
  const rows = orders.map((order) =>
    [order.id, order.status, order.total, new Date(order.createdAt).toISOString()].map(csvField).join(',')
  )
  return ['id,status,total,createdAt', ...rows].join('\n')
}
