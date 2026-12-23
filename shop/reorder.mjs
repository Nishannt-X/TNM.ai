import { ShopError } from './errors.mjs'

export function reorderPlan(rows, { days, leadDays }) {
  if (typeof days !== 'number' || !Number.isFinite(days) || days <= 0) {
    throw new ShopError('BAD_DAYS', 'days must be above zero')
  }
  const plan = []
  for (const { sku, available, soldLastDays, packSize } of rows) {
    if (!Number.isSafeInteger(packSize) || packSize < 1) {
      throw new ShopError('BAD_QTY', 'packSize must be a positive integer')
    }
    if (!(soldLastDays > 0)) continue
    // rate = soldLastDays / days; compare scaled by days to stay exact.
    const trigger = soldLastDays * leadDays * 1.5
    if (!(available * days < trigger)) continue
    const target = soldLastDays * leadDays * 3
    const packs = Math.ceil((target - available * days) / (days * packSize))
    plan.push({ sku, daysLeft: (available * days) / soldLastDays, quantity: packs * packSize })
  }
  return plan.sort((a, b) => a.daysLeft - b.daysLeft || (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0))
}
