const COUNTED = new Set(['paid', 'shipped', 'delivered'])

// Half-up average of exact integers, rounded once: floor((2g + n) / 2n).
function averageOf(gross, count) {
  const twice = 2n * gross + count
  const divisor = 2n * count
  let quotient = twice / divisor
  if (twice % divisor < 0n) quotient -= 1n
  return Number(quotient)
}

export function salesReport(orders, { from = -Infinity, to = Infinity } = {}) {
  const picked = orders.filter(
    (order) => COUNTED.has(order.status) && order.createdAt >= from && order.createdAt < to
  )
  // Exact integer sums: float addition loses cents once a sum passes 2^53.
  const gross = picked.reduce((sum, order) => sum + BigInt(order.total), 0n)
  const refunds = picked.reduce(
    (sum, order) => (order.refunds ?? []).reduce((total, record) => total + BigInt(record.amount), sum),
    0n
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
    gross: Number(gross),
    refunds: Number(refunds),
    net: Number(gross - refunds),
    averageOrder: picked.length === 0 ? 0 : averageOf(gross, BigInt(picked.length)),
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
