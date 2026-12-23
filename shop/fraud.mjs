import { ShopError } from './errors.mjs'

const PAID = new Set(['paid', 'shipped', 'delivered'])
const HOUR_MS = 3600000
const HIGH_TOTAL_FACTOR = 5n
const MIN_PAST_ORDERS = 3
const VELOCITY_ORDERS = 3
const BIG_FIRST_CENTS = 50000
const REVIEW_FROM = 40
const BLOCK_FROM = 70

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCents = (value) => Number.isSafeInteger(value) && value >= 0
const isText = (value) => typeof value === 'string' && value !== ''

function checkInput(order, history, now) {
  if (!isObject(order)) throw new ShopError('BAD_ORDER', 'order must be an object')
  if (!isCents(order.total)) throw new ShopError('BAD_AMOUNT', 'order total must be a non-negative integer number of cents')
  if (!Array.isArray(history)) throw new ShopError('BAD_HISTORY', 'history must be a list')
  // Index loop: a hole in a sparse list is a missing entry, not something to skip.
  for (let i = 0; i < history.length; i++) {
    const past = history[i]
    if (!isObject(past)) throw new ShopError('BAD_HISTORY', `history entry ${i} must be an object`)
    if (!isText(past.status)) throw new ShopError('BAD_HISTORY', `history entry ${i} status must be a non-empty string`)
    if (!isCents(past.total)) throw new ShopError('BAD_AMOUNT', `history entry ${i} total must be a non-negative integer number of cents`)
    if (typeof past.createdAt !== 'number' || !Number.isFinite(past.createdAt)) {
      throw new ShopError('BAD_TIME', `history entry ${i} createdAt must be a finite number`)
    }
  }
  if (typeof now !== 'number' || !Number.isFinite(now)) throw new ShopError('BAD_TIME', 'now must be a finite number')
}

function actionFor(score) {
  if (score >= BLOCK_FROM) return 'block'
  if (score >= REVIEW_FROM) return 'review'
  return 'approve'
}

export function scoreOrder(order, history, now) {
  checkInput(order, history, now)
  // The order being scored is never one of its own past orders.
  const past = isText(order.id) ? history.filter((entry) => entry.id !== order.id) : history
  const reasons = []
  let score = 0

  const paid = past.filter((entry) => PAID.has(entry.status))
  if (paid.length >= MIN_PAST_ORDERS) {
    // total > 5 * (sum / n), compared exactly as total * n > 5 * sum.
    const sum = paid.reduce((acc, entry) => acc + BigInt(entry.total), 0n)
    if (BigInt(order.total) * BigInt(paid.length) > HIGH_TOTAL_FACTOR * sum) {
      score += 40
      reasons.push('HIGH_TOTAL')
    }
  }

  const recent = past.filter((entry) => entry.createdAt <= now && now - entry.createdAt < HOUR_MS)
  if (recent.length >= VELOCITY_ORDERS) {
    score += 30
    reasons.push('VELOCITY')
  }

  if (past.length === 0 && order.total >= BIG_FIRST_CENTS) {
    score += 25
    reasons.push('BIG_FIRST_ORDER')
  }

  return { score, reasons, action: actionFor(score) }
}
