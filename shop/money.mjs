import { ShopError } from './errors.mjs'

function isCents(value) {
  return Number.isSafeInteger(value) && value >= 0
}

// Half up: exact halves go up, anything below a half goes down.
export function roundHalfUp(value) {
  // value + 0.5 can round up to the next whole number in floating point, so
  // compare the fraction instead; value - floor(value) is exact for a double.
  const whole = Math.floor(value)
  return value - whole >= 0.5 ? whole + 1 : whole
}

// A non-negative finite number as an exact fraction of its shortest decimal
// form, so binary floating point noise cannot move a result across a half.
export function decimalFraction(value) {
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(String(value))
  const fraction = match[2] ?? ''
  const exponent = Number(match[3] ?? 0) - fraction.length
  const digits = BigInt(match[1] + fraction)
  if (exponent >= 0) return { num: digits * 10n ** BigInt(exponent), den: 1n }
  return { num: digits, den: 10n ** BigInt(-exponent) }
}

export function percentOf(cents, percent) {
  if (!isCents(cents)) throw new ShopError('BAD_AMOUNT', 'cents must be a non-negative integer')
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new ShopError('BAD_AMOUNT', 'percent must be between 0 and 100')
  }
  const { num, den } = decimalFraction(percent)
  const scaled = 100n * den
  return Number((2n * BigInt(cents) * num + scaled) / (2n * scaled))
}

export function allocate(cents, weights) {
  if (!isCents(cents)) throw new ShopError('BAD_AMOUNT', 'cents must be a non-negative integer')
  if (!Array.isArray(weights) || weights.length === 0) {
    throw new ShopError('BAD_WEIGHTS', 'weights must be a non-empty array')
  }
  for (const w of weights) {
    if (typeof w !== 'number' || !Number.isFinite(w) || w < 0) {
      throw new ShopError('BAD_WEIGHTS', 'weights must be non-negative numbers')
    }
  }
  // Exact integer arithmetic: float sums and products can overflow or carry
  // noise that breaks the earliest-index tie rule. Every weight becomes an
  // exact fraction over a power of ten; scale them all to the largest one.
  const fractions = weights.map((w) => decimalFraction(w))
  const common = fractions.reduce((max, f) => (f.den > max ? f.den : max), 1n)
  const scaledWeights = fractions.map((f) => f.num * (common / f.den))
  const total = scaledWeights.reduce((sum, w) => sum + w, 0n)
  if (total <= 0n) throw new ShopError('BAD_WEIGHTS', 'weights must not all be zero')

  const parts = []
  const remainders = []
  for (const w of scaledWeights) {
    const exact = BigInt(cents) * w
    parts.push(Number(exact / total))
    remainders.push(exact % total)
  }
  let leftover = cents - parts.reduce((sum, p) => sum + p, 0)
  const order = weights
    .map((w, index) => index)
    .filter((index) => weights[index] > 0)
    .sort((a, b) => (remainders[a] === remainders[b] ? a - b : remainders[a] > remainders[b] ? -1 : 1))
  for (let i = 0; leftover > 0; i = (i + 1) % order.length) {
    parts[order[i]] += 1
    leftover -= 1
  }
  return parts
}

function groupThousands(digits) {
  const head = digits.length % 3 || 3
  const groups = [digits.slice(0, head)]
  for (let i = head; i < digits.length; i += 3) groups.push(digits.slice(i, i + 3))
  return groups.join(',')
}

export function format(cents) {
  if (!Number.isSafeInteger(cents)) throw new ShopError('BAD_AMOUNT', 'cents must be an integer')
  const abs = Math.abs(cents)
  const dollars = groupThousands(String(Math.floor(abs / 100)))
  const rest = String(abs % 100).padStart(2, '0')
  return `${cents < 0 ? '-' : ''}$${dollars}.${rest}`
}
