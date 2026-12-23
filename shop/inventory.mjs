import { ShopError } from './errors.mjs'

function checkCount(count) {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new ShopError('BAD_QTY', 'count must be a non-negative integer')
  }
}

export function createInventory(initial = {}) {
  const stock = new Map()
  for (const [sku, count] of Object.entries(initial)) {
    checkCount(count)
    stock.set(sku, count)
  }
  const reservations = new Map()

  const isActive = (reservation, now) => now < reservation.expiresAt

  function available(sku, now) {
    let count = stock.get(sku) ?? 0
    for (const reservation of reservations.values()) {
      if (isActive(reservation, now)) count -= reservation.items.get(sku) ?? 0
    }
    return count
  }

  function reserve(id, items, now, ttlMs = 900000) {
    const existing = reservations.get(id)
    if (existing && isActive(existing, now)) {
      throw new ShopError('DUPLICATE_RESERVATION', `reservation ${id} is active`)
    }
    const wanted = new Map()
    for (const { sku, qty } of items) {
      if (!Number.isSafeInteger(qty) || qty < 1) throw new ShopError('BAD_QTY', 'qty must be a positive integer')
      wanted.set(sku, (wanted.get(sku) ?? 0) + qty)
    }
    for (const [sku, qty] of wanted) {
      if (available(sku, now) < qty) throw new ShopError('OUT_OF_STOCK', `not enough ${sku}`, { sku })
    }
    reservations.set(id, { items: wanted, expiresAt: now + ttlMs })
  }

  function commit(id, now) {
    const reservation = reservations.get(id)
    if (!reservation || !isActive(reservation, now)) {
      reservations.delete(id)
      throw new ShopError('RESERVATION_GONE', `reservation ${id} is gone`)
    }
    for (const [sku, qty] of reservation.items) stock.set(sku, (stock.get(sku) ?? 0) - qty)
    reservations.delete(id)
  }

  function release(id) {
    reservations.delete(id)
  }

  function restock(sku, count) {
    checkCount(count)
    stock.set(sku, (stock.get(sku) ?? 0) + count)
  }

  return { available, reserve, commit, release, restock }
}
