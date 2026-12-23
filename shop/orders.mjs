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

// Exact sum of non-negative whole cents: refuses once a running sum leaves the safe integer range.
const sum = (values) =>
  values.reduce((total, value) => {
    const next = total + value
    if (!Number.isSafeInteger(next)) throw new ShopError('BAD_AMOUNT', 'amount is too large to add up exactly')
    return next
  }, 0)

// `shipping` is { weightGrams, express, member }; taxRate is a fraction.
const isObject = (value) => typeof value === 'object' && value !== null

function checkArguments(args) {
  if (!isObject(args)) throw new ShopError('BAD_ARGS', 'checkout needs an argument object')
  const { cart, catalog, inventory, coupons = [], now, uses = {} } = args
  if (!cart) throw new ShopError('EMPTY_CART', 'cart is empty')
  if (!isObject(cart) || !Array.isArray(cart.lines)) throw new ShopError('BAD_CART', 'cart must have an array of lines')
  if (cart.lines.length === 0) throw new ShopError('EMPTY_CART', 'cart is empty')
  if (!Array.from(cart.lines).every(isObject)) throw new ShopError('BAD_CART', 'every cart line must be an object')
  if (!isObject(catalog) || typeof catalog.get !== 'function') throw new ShopError('BAD_CATALOG', 'catalog is required')
  if (!isObject(inventory) || typeof inventory.reserve !== 'function' || typeof inventory.release !== 'function') {
    throw new ShopError('BAD_INVENTORY', 'inventory is required')
  }
  if (!Array.isArray(coupons) || !Array.from(coupons).every(isObject)) {
    throw new ShopError('BAD_COUPONS', 'coupons must be an array of coupon objects')
  }
  if (!isObject(uses)) throw new ShopError('BAD_USES', 'uses must be an object')
  if (typeof now !== 'number' || !Number.isFinite(now)) throw new ShopError('BAD_TIME', 'now must be epoch milliseconds')
}

export function checkout(args) {
  checkArguments(args)
  const { id, cart, catalog, inventory, coupons = [], now, uses = {}, taxRate = 0, shipping } = args
  const base = cart.lines.map(({ sku, qty }) => {
    const product = catalog.get(sku)
    if (!isObject(product) || Array.isArray(product)) throw new ShopError('UNKNOWN_SKU', 'catalog has no product for that sku', { sku })
    if (!Number.isSafeInteger(product.price) || product.price < 0) throw new ShopError('BAD_PRICE', 'product price must be a non-negative integer number of cents', { sku })
    if (!Number.isInteger(qty) || qty < 1) throw new ShopError('BAD_QTY', 'qty must be a positive integer')
    const amount = product.price * qty
    if (!Number.isSafeInteger(amount)) throw new ShopError('BAD_AMOUNT', 'line amount is too large')
    return { sku, qty, price: product.price, taxable: Boolean(product.taxable), amount }
  })

  const subtotal = sum(base.map((line) => line.amount))

  inventory.reserve(
    id,
    cart.lines.map(({ sku, qty }) => ({ sku, qty })),
    now
  )
  try {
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
      total: sum([subtotal - discount, tax, shippingCost]),
      createdAt: now,
      history: [],
      refunds: []
    }
  } catch (error) {
    inventory.release(id)
    throw error
  }
}

const show = (value) => (typeof value === 'string' ? value : typeof value)

export function transition(order, event, now) {
  if (!isObject(order) || Array.isArray(order)) throw new ShopError('BAD_ORDER', 'order must be an object')
  if (order.history !== undefined && !Array.isArray(order.history)) {
    throw new ShopError('BAD_ORDER', 'order history must be an array')
  }
  if (typeof now !== 'number' || !Number.isFinite(now)) throw new ShopError('BAD_TIME', 'now must be epoch milliseconds')
  const allowed = typeof order.status === 'string' && Object.hasOwn(TRANSITIONS, order.status) ? TRANSITIONS[order.status] : undefined
  const to = allowed !== undefined && typeof event === 'string' && Object.hasOwn(allowed, event) ? allowed[event] : undefined
  if (!to) {
    throw new ShopError('BAD_TRANSITION', `cannot ${show(event)} an order that is ${show(order.status)}`)
  }
  return {
    ...order,
    status: to,
    history: [...(order.history ?? []), { from: order.status, to, at: now }]
  }
}
