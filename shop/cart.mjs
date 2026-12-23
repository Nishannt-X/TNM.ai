import { ShopError } from './errors.mjs'

function checkQty(qty) {
  if (!Number.isInteger(qty) || qty < 1 || qty > 99) {
    throw new ShopError('BAD_QTY', 'qty must be an integer from 1 to 99')
  }
}

export function createCart() {
  return { lines: [] }
}

export function addItem(cart, sku, qty) {
  checkQty(qty)
  const existing = cart.lines.find((line) => line.sku === sku)
  if (!existing) return { ...cart, lines: [...cart.lines, { sku, qty }] }
  checkQty(existing.qty + qty)
  return {
    ...cart,
    lines: cart.lines.map((line) => (line.sku === sku ? { ...line, qty: line.qty + qty } : line))
  }
}

export function setQty(cart, sku, qty) {
  if (qty === 0) return removeItem(cart, sku)
  checkQty(qty)
  if (!cart.lines.some((line) => line.sku === sku)) {
    throw new ShopError('NOT_IN_CART', `${sku} is not in the cart`, { sku })
  }
  return { ...cart, lines: cart.lines.map((line) => (line.sku === sku ? { ...line, qty } : line)) }
}

export function removeItem(cart, sku) {
  return { ...cart, lines: cart.lines.filter((line) => line.sku !== sku) }
}

export function subtotal(cart, catalog) {
  return cart.lines.reduce((sum, line) => sum + catalog.get(line.sku).price * line.qty, 0)
}
