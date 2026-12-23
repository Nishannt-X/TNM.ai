import { ShopError } from './errors.mjs'

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function checkQty(qty) {
  if (!Number.isInteger(qty) || qty < 1 || qty > 99) {
    throw new ShopError('BAD_QTY', 'qty must be an integer from 1 to 99')
  }
}

function checkSku(sku) {
  if (typeof sku !== 'string' || sku === '') {
    throw new ShopError('BAD_SKU', 'sku must be a non-empty string')
  }
}

function checkCart(cart) {
  if (!isObject(cart)) throw new ShopError('BAD_CART', 'cart must be an object')
  if (!Array.isArray(cart.lines)) throw new ShopError('BAD_CART', 'cart.lines must be an array')
  for (const line of cart.lines) {
    if (!isObject(line)) throw new ShopError('BAD_LINE', 'every cart line must be an object')
    checkSku(line.sku)
  }
}

export function createCart() {
  return { lines: [] }
}

export function addItem(cart, sku, qty) {
  checkCart(cart)
  checkSku(sku)
  checkQty(qty)
  const existing = cart.lines.find((line) => line.sku === sku)
  if (!existing) return { ...cart, lines: [...cart.lines, { sku, qty }] }
  checkQty(existing.qty)
  checkQty(existing.qty + qty)
  return {
    ...cart,
    lines: cart.lines.map((line) => (line.sku === sku ? { ...line, qty: line.qty + qty } : line))
  }
}

export function setQty(cart, sku, qty) {
  checkCart(cart)
  checkSku(sku)
  if (qty === 0) return removeItem(cart, sku)
  checkQty(qty)
  if (!cart.lines.some((line) => line.sku === sku)) {
    throw new ShopError('NOT_IN_CART', `${sku} is not in the cart`, { sku })
  }
  return { ...cart, lines: cart.lines.map((line) => (line.sku === sku ? { ...line, qty } : line)) }
}

export function removeItem(cart, sku) {
  checkCart(cart)
  checkSku(sku)
  return { ...cart, lines: cart.lines.filter((line) => line.sku !== sku) }
}

export function subtotal(cart, catalog) {
  checkCart(cart)
  if (!isObject(catalog) || typeof catalog.get !== 'function') {
    throw new ShopError('BAD_CATALOG', 'catalog must be a catalog')
  }
  // Exact integer sum: float addition loses cents beyond 2^53.
  let total = 0n
  for (const line of cart.lines) {
    checkQty(line.qty)
    const product = catalog.get(line.sku)
    if (!isObject(product) || !Number.isSafeInteger(product.price) || product.price < 0) {
      throw new ShopError('BAD_PRICE', `bad price for ${line.sku}`, { sku: line.sku })
    }
    total += BigInt(product.price) * BigInt(line.qty)
  }
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ShopError('BAD_AMOUNT', 'subtotal is too large to be an exact number of cents')
  }
  return Number(total)
}
