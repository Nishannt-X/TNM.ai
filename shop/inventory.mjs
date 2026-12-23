import { ShopError } from './errors.mjs'

function checkCount(count) {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new ShopError('BAD_QTY', 'count must be a non-negative integer')
  }
}

function checkSku(sku) {
  if (typeof sku !== 'string') throw new ShopError('BAD_SKU', 'sku must be a string')
}

function checkId(id) {
  if (typeof id !== 'string') throw new ShopError('BAD_ID', 'reservation id must be a string')
}

function checkNow(now) {
  if (typeof now !== 'number' || !Number.isFinite(now)) {
    throw new ShopError('BAD_TIME', 'now must be a finite number of epoch milliseconds')
  }
}

function checkTtl(ttlMs) {
  if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new ShopError('BAD_TTL', 'ttlMs must be a positive finite number')
  }
}

export function createInventory(initial = {}) {
  if (typeof initial !== 'object' || initial === null || Array.isArray(initial)) {
    throw new ShopError('BAD_INVENTORY', 'initial stock must be an object of sku: count')
  }
  const stock = new Map()
  for (const [sku, count] of Object.entries(initial)) {
    checkCount(count)
    stock.set(sku, count)
  }
  const reservations = new Map()

  const isActive = (reservation, now) => now < reservation.expiresAt

  function available(sku, now) {
    checkSku(sku)
    checkNow(now)
    let count = stock.get(sku) ?? 0
    for (const reservation of reservations.values()) {
      if (isActive(reservation, now)) count -= reservation.items.get(sku) ?? 0
    }
    return count
  }

  function reserve(id, items, now, ttlMs = 900000) {
    checkId(id)
    checkNow(now)
    checkTtl(ttlMs)
    if (!Array.isArray(items)) throw new ShopError('BAD_ITEMS', 'items must be an array')
    const existing = reservations.get(id)
    if (existing && isActive(existing, now)) {
      throw new ShopError('DUPLICATE_RESERVATION', `reservation ${id} is active`)
    }
    const wanted = new Map()
    for (const line of items) {
      if (typeof line !== 'object' || line === null) throw new ShopError('BAD_ITEMS', 'each item must be an object')
      const { sku, qty } = line
      checkSku(sku)
      if (!Number.isSafeInteger(qty) || qty < 1) throw new ShopError('BAD_QTY', 'qty must be a positive integer')
      wanted.set(sku, (wanted.get(sku) ?? 0) + qty)
    }
    for (const [sku, qty] of wanted) {
      if (available(sku, now) < qty) throw new ShopError('OUT_OF_STOCK', `not enough ${sku}`, { sku })
    }
    const expiresAt = now + ttlMs
    if (!Number.isFinite(expiresAt)) throw new ShopError('BAD_TTL', 'now plus ttlMs must be finite')
    reservations.set(id, { items: wanted, expiresAt })
  }

  function commit(id, now) {
    checkId(id)
    checkNow(now)
    const reservation = reservations.get(id)
    if (!reservation || !isActive(reservation, now)) {
      reservations.delete(id)
      throw new ShopError('RESERVATION_GONE', `reservation ${id} is gone`)
    }
    for (const [sku, qty] of reservation.items) stock.set(sku, (stock.get(sku) ?? 0) - qty)
    reservations.delete(id)
  }

  function release(id) {
    checkId(id)
    reservations.delete(id)
  }

  function restock(sku, count) {
    checkSku(sku)
    checkCount(count)
    const total = (stock.get(sku) ?? 0) + count
    checkCount(total)
    stock.set(sku, total)
  }

  return { available, reserve, commit, release, restock }
}
