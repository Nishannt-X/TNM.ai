import { roundHalfUp } from './money.mjs'

const COUNTED = new Set(['paid', 'shipped', 'delivered'])

export function salesReport(orders, { from = -Infinity, to = Infinity } = {}) {
  const picked = orders.filter(
    (order) => COUNTED.has(order.status) && order.createdAt >= from && order.createdAt < to
  )
  const gross = picked.reduce((sum, order) => sum + order.total, 0)
  const refunds = picked.reduce(
    (sum, order) => sum + (order.refunds ?? []).reduce((total, record) => total + record.amount, 0),
    0
  )
  const units = new Map()
  for (const order of picked) {
    for (const line of order.lines) units.set(line.sku, (units.get(line.sku) ?? 0) + line.qty)
  }
  const topSkus = [...units]
    .map(([sku, count]) => ({ sku, units: count }))
    .sort((a, b) => b.units - a.units || (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0))
    .slice(0, 5)
  return {
    orders: picked.length,
    gross,
    refunds,
    net: gross - refunds,
    averageOrder: picked.length === 0 ? 0 : roundHalfUp(gross / picked.length),
    topSkus
  }
}

function csvField(value) {
  const text = String(value)
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function toCsv(orders) {
  const rows = orders.map((order) =>
    [order.id, order.status, order.total, new Date(order.createdAt).toISOString()].map(csvField).join(',')
  )
  return ['id,status,total,createdAt', ...rows].join('\n')
}
