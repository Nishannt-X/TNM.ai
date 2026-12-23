import { ShopError } from './errors.mjs'
import { allocate } from './money.mjs'
import { applyCoupons } from './coupons.mjs'
import { taxFor } from './tax.mjs'
import { quoteShipping } from './shipping.mjs'

const TRANSITIONS = {
  pending: { pay: 'paid', cancel: 'cancelled' },
  paid: { ship: 'shipped', cancel: 'cancelled' },
  shipped: { deliver: 'delivered' }
}

const sum = (values) => values.reduce((total, value) => total + value, 0)

// `shipping` is { weightGrams, express, member }; taxRate is a fraction.
export function checkout({ id, cart, catalog, inventory, coupons = [], now, uses = {}, taxRate = 0, shipping }) {
  if (!cart || cart.lines.length === 0) throw new ShopError('EMPTY_CART', 'cart is empty')
  const base = cart.lines.map(({ sku, qty }) => {
    const product = catalog.get(sku)
    return { sku, qty, price: product.price, taxable: Boolean(product.taxable), amount: product.price * qty }
  })

  inventory.reserve(
    id,
    cart.lines.map(({ sku, qty }) => ({ sku, qty })),
    now
  )
  try {
    const subtotal = sum(base.map((line) => line.amount))
    const { discount } = applyCoupons(cart, catalog, coupons, { now, uses })
    const discounts = discount > 0 ? allocate(discount, base.map((line) => line.amount)) : base.map(() => 0)
    const net = base.map((line, index) => line.amount - discounts[index])
    const tax = taxFor(
      base.map((line, index) => ({ amount: net[index], taxable: line.taxable })),
      taxRate
    )
    const taxes =
      tax > 0
        ? allocate(tax, base.map((line, index) => (line.taxable ? net[index] : 0)))
        : base.map(() => 0)
    const shippingCost = quoteShipping({ ...shipping, subtotal: subtotal - discount })
    const lines = base.map((line, index) => ({
      ...line,
      discount: discounts[index],
      tax: taxes[index],
      paid: net[index] + taxes[index]
    }))
    return {
      id,
      status: 'pending',
      lines,
      subtotal,
      discount,
      tax,
      shipping: shippingCost,
      total: subtotal - discount + tax + shippingCost,
      createdAt: now,
      history: [],
      refunds: []
    }
  } catch (error) {
    inventory.release(id)
    throw error
  }
}

export function transition(order, event, now) {
  const allowed = Object.hasOwn(TRANSITIONS, order.status) ? TRANSITIONS[order.status] : undefined
  const to = allowed !== undefined && Object.hasOwn(allowed, event) ? allowed[event] : undefined
  if (!to) {
    throw new ShopError('BAD_TRANSITION', `cannot ${event} an order that is ${order.status}`)
  }
  return {
    ...order,
    status: to,
    history: [...(order.history ?? []), { from: order.status, to, at: now }]
  }
}
