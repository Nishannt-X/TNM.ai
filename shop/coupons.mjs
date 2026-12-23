import { ShopError } from './errors.mjs'
import { allocate, percentOf } from './money.mjs'

const TYPES = ['bogo', 'percent', 'fixed']

// Names a value for an error message without ever converting it (a Symbol or odd object cannot be).
const label = (value) => (typeof value === 'string' ? value : typeof value)

const normalize = (code) => String(code).toUpperCase()

const isObject = (value) => typeof value === 'object' && value !== null

const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value)

function checkArguments(cart, catalog, coupons, options) {
  if (!isObject(cart)) throw new ShopError('BAD_CART', 'cart must be an object')
  if (!Array.isArray(cart.lines)) throw new ShopError('BAD_CART', 'cart must have an array of lines')
  const cartLines = Array.from(cart.lines)
  if (!cartLines.every(isObject)) throw new ShopError('BAD_CART', 'every cart line must be an object')
  for (const line of cartLines) {
    if (!Number.isInteger(line.qty) || line.qty < 1 || line.qty > 99) {
      throw new ShopError('BAD_QTY', 'qty must be an integer from 1 to 99')
    }
  }
  if (!isObject(catalog) || typeof catalog.get !== 'function') throw new ShopError('BAD_CATALOG', 'catalog is required')
  if (!Array.isArray(coupons)) throw new ShopError('BAD_COUPONS', 'coupons must be an array')
  const entries = Array.from(coupons)
  if (!entries.every(isObject)) throw new ShopError('BAD_COUPON', 'every coupon must be an object')
  if (!isObject(options)) throw new ShopError('BAD_ARGS', 'options must be an object')
  const { now, uses } = options
  if (uses !== undefined) {
    if (!isObject(uses) || Array.isArray(uses)) throw new ShopError('BAD_USES', 'uses must be an object')
    for (const count of Object.values(uses)) {
      if (!Number.isSafeInteger(count) || count < 0) {
        throw new ShopError('BAD_USES', 'every uses count must be a non-negative integer')
      }
    }
  }
  if (now !== undefined && !isFiniteNumber(now)) throw new ShopError('BAD_TIME', 'now must be a finite number')
  for (const coupon of entries) {
    if (typeof coupon.code !== 'string' || coupon.code === '') {
      throw new ShopError('BAD_COUPON', 'coupon code must be a non-empty string')
    }
    for (const field of ['startsAt', 'endsAt']) {
      if (coupon[field] === undefined) continue
      if (!isFiniteNumber(coupon[field])) throw new ShopError('BAD_COUPON', `coupon ${field} must be a finite number`)
      if (now === undefined) throw new ShopError('BAD_TIME', 'now is required for a coupon with a time window')
    }
    for (const field of ['minSubtotal', 'maxUses']) {
      if (coupon[field] === undefined) continue
      if (!isFiniteNumber(coupon[field]) || coupon[field] < 0) {
        throw new ShopError('BAD_COUPON', `coupon ${field} must be a non-negative finite number`)
      }
    }
  }
}

export function applyCoupons(cart, catalog, coupons, options = {}) {
  checkArguments(cart, catalog, coupons, options)
  const { now, uses = {} } = options
  const lines = cart.lines.map(({ sku, qty }) => {
    const product = catalog.get(sku)
    if (!isObject(product)) throw new ShopError('UNKNOWN_SKU', `unknown sku ${label(sku)}`)
    return { sku, qty, price: product.price, category: product.category, left: product.price * qty }
  })
  const subtotal = lines.reduce((sum, line) => sum + line.left, 0)
  const used = new Map(Object.entries(uses).map(([code, count]) => [normalize(code), count]))

  const seen = new Set()
  const valid = []
  const rejected = []
  for (const coupon of coupons) {
    if (!TYPES.includes(coupon.type)) throw new ShopError('BAD_COUPON', `bad coupon type ${label(coupon.type)}`)
    const key = normalize(coupon.code)
    let reason = null
    if (seen.has(key)) reason = 'DUPLICATE'
    else if (coupon.startsAt !== undefined && now < coupon.startsAt) reason = 'NOT_STARTED'
    else if (coupon.endsAt !== undefined && now >= coupon.endsAt) reason = 'EXPIRED'
    else if (coupon.minSubtotal !== undefined && subtotal < coupon.minSubtotal) reason = 'MIN_SUBTOTAL'
    else if (coupon.maxUses !== undefined && (used.get(key) ?? 0) >= coupon.maxUses) reason = 'USED_UP'
    seen.add(key)
    if (reason) rejected.push({ code: coupon.code, reason })
    else valid.push(coupon)
  }

  const applied = []
  let discount = 0

  // Takes `amount` off the given lines in proportion to what is left on them.
  function take(matching, amount) {
    const parts = allocate(amount, matching.map((line) => line.left))
    matching.forEach((line, index) => {
      line.left -= parts[index]
    })
    discount += amount
  }

  for (const type of TYPES) {
    for (const coupon of valid.filter((c) => c.type === type)) {
      let amount = 0
      if (type === 'bogo') {
        const line = lines.find((l) => l.sku === coupon.sku)
        if (line) {
          amount = Math.min(line.left, Math.floor(line.qty / 2) * line.price)
          if (amount > 0) take([line], amount)
        }
      } else {
        const matching = lines.filter(
          (l) =>
            (coupon.sku === undefined || l.sku === coupon.sku) &&
            (coupon.category === undefined || l.category === coupon.category)
        )
        const left = matching.reduce((sum, l) => sum + l.left, 0)
        if (left > 0) {
          if (type === 'percent') {
            amount = percentOf(left, coupon.value)
          } else {
            if (!Number.isSafeInteger(coupon.value) || coupon.value < 0) {
              throw new ShopError('BAD_AMOUNT', 'fixed coupon value must be a non-negative integer')
            }
            amount = Math.min(coupon.value, left)
          }
          if (amount > 0) take(matching, amount)
        }
      }
      if (amount > 0) applied.push(coupon.code)
      else rejected.push({ code: coupon.code, reason: 'NO_MATCH' })
    }
  }

  return { discount, applied, rejected }
}
