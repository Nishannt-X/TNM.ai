import { ShopError } from './errors.mjs'

const DEFAULT_PAGE_SIZE = 20
const MAX_PAGE_SIZE = 100

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value) => typeof value === 'string' && value !== ''

function checkOrders(orders) {
  if (!Array.isArray(orders)) throw new ShopError('BAD_ORDERS', 'orders must be a list')
  // Index loop: a hole in a sparse list is a missing entry, not something to skip.
  for (let i = 0; i < orders.length; i++) {
    const order = orders[i]
    if (!isObject(order)) throw new ShopError('BAD_ORDER', `order ${i} must be an object`)
    if (!isText(order.id)) throw new ShopError('BAD_ORDER', `order ${i} id must be a non-empty string`)
    if (!isText(order.status)) throw new ShopError('BAD_ORDER', `order ${i} status must be a non-empty string`)
    if (!Number.isSafeInteger(order.total) || order.total < 0) {
      throw new ShopError('BAD_AMOUNT', `order ${i} total must be a non-negative integer number of cents`)
    }
    if (!Number.isFinite(order.createdAt)) throw new ShopError('BAD_TIME', `order ${i} createdAt must be a finite number`)
    if (!Array.isArray(order.lines)) throw new ShopError('BAD_ORDER', `order ${i} lines must be a list`)
    for (let j = 0; j < order.lines.length; j++) {
      const line = order.lines[j]
      if (!isObject(line)) throw new ShopError('BAD_ORDER', `order ${i} line ${j} must be an object`)
      if (typeof line.sku !== 'string') throw new ShopError('BAD_SKU', `order ${i} line ${j} sku must be a string`)
    }
  }
}

// A filter that is left out (undefined) is not applied; anything else must be usable.
function checkNumber(value, code, name) {
  if (value !== undefined && !Number.isFinite(value)) throw new ShopError(code, `${name} must be a finite number`)
}

function checkOptions(options) {
  if (!isObject(options)) throw new ShopError('BAD_OPTIONS', 'options must be an object')
  const { status, minTotal, maxTotal, from, to, text, page, pageSize } = options
  if (status !== undefined && typeof status !== 'string') throw new ShopError('BAD_STATUS', 'status must be a string')
  checkNumber(minTotal, 'BAD_AMOUNT', 'minTotal')
  checkNumber(maxTotal, 'BAD_AMOUNT', 'maxTotal')
  checkNumber(from, 'BAD_TIME', 'from')
  checkNumber(to, 'BAD_TIME', 'to')
  if (text !== undefined && typeof text !== 'string') throw new ShopError('BAD_TEXT', 'text must be a string')
  if (page !== undefined && (!Number.isSafeInteger(page) || page < 1)) {
    throw new ShopError('BAD_PAGE', 'page must be an integer of at least 1')
  }
  if (pageSize !== undefined && (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE)) {
    throw new ShopError('BAD_PAGE', `pageSize must be an integer from 1 to ${MAX_PAGE_SIZE}`)
  }
}

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

export function searchOrders(orders, options = {}) {
  checkOrders(orders)
  checkOptions(options)
  const { status, minTotal, maxTotal, from, to, text, page = 1, pageSize = DEFAULT_PAGE_SIZE } = options
  const needle = text === undefined ? undefined : text.toLowerCase()
  const matched = orders.filter((order) => {
    if (status !== undefined && order.status !== status) return false
    if (minTotal !== undefined && order.total < minTotal) return false
    if (maxTotal !== undefined && order.total > maxTotal) return false
    if (from !== undefined && order.createdAt < from) return false
    if (to !== undefined && order.createdAt >= to) return false
    if (needle !== undefined) {
      const hit =
        order.id.toLowerCase().includes(needle) || order.lines.some((line) => line.sku.toLowerCase().includes(needle))
      if (!hit) return false
    }
    return true
  })
  matched.sort((a, b) => b.createdAt - a.createdAt || compareText(a.id, b.id))
  const total = matched.length
  const pages = Math.ceil(total / pageSize)
  const start = (page - 1) * pageSize
  const items = page > pages ? [] : matched.slice(start, start + pageSize)
  return { items, page, pages, total }
}
