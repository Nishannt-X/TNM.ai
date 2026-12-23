import { ShopError } from './errors.mjs'

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCents(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function checkQty(qty) {
  if (!Number.isSafeInteger(qty) || qty < 1) {
    throw new ShopError('BAD_QTY', 'qty must be a positive integer')
  }
}

function checkProduct(product) {
  if (!isObject(product)) throw new ShopError('BAD_PRODUCT', 'product must be an object')
  if (!isCents(product.price)) {
    throw new ShopError('BAD_PRICE', 'product price must be a non-negative integer')
  }
  const { breaks } = product
  if (breaks === undefined) return
  if (!Array.isArray(breaks)) throw new ShopError('BAD_BREAKS', 'breaks must be a list')
  for (const brk of breaks) {
    if (!isObject(brk)) throw new ShopError('BAD_BREAKS', 'every break must be an object')
    if (!Number.isSafeInteger(brk.minQty) || brk.minQty < 1) {
      throw new ShopError('BAD_BREAKS', 'break minQty must be a positive integer')
    }
    if (!isCents(brk.price)) {
      throw new ShopError('BAD_BREAKS', 'break price must be a non-negative integer')
    }
  }
}

// The cheapest break reached by qty wins; a break dearer than the normal price is ignored.
export function unitPrice(product, qty) {
  checkProduct(product)
  checkQty(qty)
  let best = product.price
  for (const brk of product.breaks ?? []) {
    if (brk.minQty <= qty && brk.price < best) best = brk.price
  }
  return best
}

export function lineTotal(product, qty) {
  const unit = unitPrice(product, qty)
  // Exact integer product: float multiplication loses cents beyond 2^53.
  const total = BigInt(unit) * BigInt(qty)
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ShopError('BAD_AMOUNT', 'line total is too large to be an exact number of cents')
  }
  return Number(total)
}
