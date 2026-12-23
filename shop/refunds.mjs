import { ShopError } from './errors.mjs'
import { allocate } from './money.mjs'

const REFUNDABLE = ['paid', 'shipped', 'delivered']

// Largest unit count a single order line may hold; the cart itself allows far fewer.
const MAX_LINE_QTY = 10000

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCents = (value) => Number.isSafeInteger(value) && value >= 0

function checkOrder(order) {
  if (!Array.isArray(order.lines)) throw new ShopError('BAD_ORDER', 'order.lines must be an array')
  for (const line of order.lines) {
    if (!isObject(line)) throw new ShopError('BAD_LINE', 'every order line must be an object')
    if (typeof line.sku !== 'string') throw new ShopError('BAD_SKU', 'order line sku must be a string')
    if (!Number.isSafeInteger(line.qty) || line.qty < 1 || line.qty > MAX_LINE_QTY) {
      throw new ShopError('BAD_QTY', `order line qty must be an integer from 1 to ${MAX_LINE_QTY}`)
    }
    if (!isCents(line.paid)) throw new ShopError('BAD_AMOUNT', 'order line paid must be a non-negative integer')
  }
  if (!isCents(order.shipping)) throw new ShopError('BAD_AMOUNT', 'order.shipping must be a non-negative integer')
  if (!isCents(order.total)) throw new ShopError('BAD_AMOUNT', 'order.total must be a non-negative integer')
  if (order.refunds !== undefined) {
    if (!Array.isArray(order.refunds)) throw new ShopError('BAD_ORDER', 'order.refunds must be an array')
    for (const record of order.refunds) {
      if (!isObject(record)) throw new ShopError('BAD_ORDER', 'every refund record must be an object')
      if (!isCents(record.amount)) throw new ShopError('BAD_AMOUNT', 'refund record amount must be a non-negative integer')
      if (!Array.isArray(record.items)) throw new ShopError('BAD_ORDER', 'refund record items must be an array')
      for (const item of record.items) {
        if (!isObject(item)) throw new ShopError('BAD_ORDER', 'every refund record item must be an object')
        if (typeof item.sku !== 'string') throw new ShopError('BAD_SKU', 'refund record sku must be a string')
        if (!Number.isSafeInteger(item.qty) || item.qty < 0) {
          throw new ShopError('BAD_QTY', 'refund record qty must be a non-negative integer')
        }
      }
    }
  }
}

function refundedUnits(order, sku) {
  let units = 0
  for (const record of order.refunds ?? []) {
    for (const item of record.items) if (item.sku === sku) units += item.qty
  }
  return units
}

export function refund(order, items, now) {
  if (!isObject(order)) throw new ShopError('BAD_ORDER', 'order must be an object')
  if (!REFUNDABLE.includes(order.status)) {
    const shown = typeof order.status === 'string' ? order.status : typeof order.status
    throw new ShopError('NOT_REFUNDABLE', `order is ${shown}`)
  }
  checkOrder(order)
  if (typeof now !== 'number' || !Number.isFinite(now) || now < 0) {
    throw new ShopError('BAD_TIME', 'now must be epoch milliseconds')
  }
  if (!Array.isArray(items)) throw new ShopError('BAD_ITEMS', 'items must be an array')
  const wanted = new Map()
  for (const item of items) {
    if (!isObject(item)) throw new ShopError('BAD_ITEMS', 'every item must be an object')
    const { sku, qty } = item
    if (typeof sku !== 'string') throw new ShopError('BAD_SKU', 'sku must be a string')
    if (!Number.isSafeInteger(qty) || qty < 1) throw new ShopError('BAD_QTY', 'qty must be a positive integer')
    wanted.set(sku, (wanted.get(sku) ?? 0) + qty)
  }
  if (wanted.size === 0) throw new ShopError('BAD_QTY', 'nothing to refund')

  let amount = 0n
  for (const [sku, qty] of wanted) {
    const line = order.lines.find((l) => l.sku === sku)
    if (!line) throw new ShopError('UNKNOWN_SKU', `${sku} is not in the order`, { sku })
    const done = refundedUnits(order, sku)
    if (done + qty > line.qty) throw new ShopError('BAD_QTY', `cannot refund that many ${sku}`)
    // Every unit has its own paid price, so rounding leftovers stay with the same units.
    const units = allocate(line.paid, Array(line.qty).fill(1))
    for (const unit of units.slice(done, done + qty)) amount += BigInt(unit)
  }

  const allDone = order.lines.every((line) => refundedUnits(order, line.sku) + (wanted.get(line.sku) ?? 0) === line.qty)
  const shippingDone = (order.refunds ?? []).some((record) => record.shipping)
  const withShipping = allDone && !shippingDone
  if (withShipping) amount += BigInt(order.shipping)

  const already = (order.refunds ?? []).reduce((total, record) => total + BigInt(record.amount), 0n)
  const room = BigInt(order.total) - already
  if (amount > room) amount = room < 0n ? 0n : room
  amount = Number(amount)

  const record = {
    at: now,
    amount,
    items: [...wanted].map(([sku, qty]) => ({ sku, qty })),
    shipping: withShipping
  }
  return { order: { ...order, refunds: [...(order.refunds ?? []), record] }, amount }
}
