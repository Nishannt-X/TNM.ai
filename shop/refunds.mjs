import { ShopError } from './errors.mjs'
import { allocate } from './money.mjs'

const REFUNDABLE = ['paid', 'shipped', 'delivered']

function refundedUnits(order, sku) {
  let units = 0
  for (const record of order.refunds ?? []) {
    for (const item of record.items) if (item.sku === sku) units += item.qty
  }
  return units
}

export function refund(order, items, now) {
  if (!REFUNDABLE.includes(order.status)) {
    throw new ShopError('NOT_REFUNDABLE', `order is ${order.status}`)
  }
  const wanted = new Map()
  for (const { sku, qty } of items) {
    if (!Number.isSafeInteger(qty) || qty < 1) throw new ShopError('BAD_QTY', 'qty must be a positive integer')
    wanted.set(sku, (wanted.get(sku) ?? 0) + qty)
  }
  if (wanted.size === 0) throw new ShopError('BAD_QTY', 'nothing to refund')

  let amount = 0
  for (const [sku, qty] of wanted) {
    const line = order.lines.find((l) => l.sku === sku)
    if (!line) throw new ShopError('UNKNOWN_SKU', `${sku} is not in the order`, { sku })
    const done = refundedUnits(order, sku)
    if (done + qty > line.qty) throw new ShopError('BAD_QTY', `cannot refund that many ${sku}`)
    // Every unit has its own paid price, so rounding leftovers stay with the same units.
    const units = allocate(line.paid, Array(line.qty).fill(1))
    for (const unit of units.slice(done, done + qty)) amount += unit
  }

  const allDone = order.lines.every((line) => refundedUnits(order, line.sku) + (wanted.get(line.sku) ?? 0) === line.qty)
  const shippingDone = (order.refunds ?? []).some((record) => record.shipping)
  const withShipping = allDone && !shippingDone
  if (withShipping) amount += order.shipping

  const already = (order.refunds ?? []).reduce((total, record) => total + record.amount, 0)
  amount = Math.min(amount, order.total - already)

  const record = {
    at: now,
    amount,
    items: [...wanted].map(([sku, qty]) => ({ sku, qty })),
    shipping: withShipping
  }
  return { order: { ...order, refunds: [...(order.refunds ?? []), record] }, amount }
}
