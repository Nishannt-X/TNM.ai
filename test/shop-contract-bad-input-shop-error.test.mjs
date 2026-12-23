import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ShopError } from '../shop/errors.mjs'
import { createGiftCard, redeem, refundTo } from '../shop/giftcards.mjs'
import { percentOf, allocate, format } from '../shop/money.mjs'
import { createInventory } from '../shop/inventory.mjs'
import { createCart, addItem, setQty, removeItem } from '../shop/cart.mjs'
import { applyCoupons } from '../shop/coupons.mjs'
import { taxFor } from '../shop/tax.mjs'
import { quoteShipping } from '../shop/shipping.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { checkout, transition } from '../shop/orders.mjs'
import { refund } from '../shop/refunds.mjs'

// Rule: bad input is always refused with a ShopError that carries a code. A
// missing, null or wrong-type argument must never surface as a raw JavaScript
// crash (TypeError and friends). A default such as `= {}` or `?? {}` only
// covers undefined or null on its own: every other wrong value needs a check too.

const JUNK = [null, undefined, 0, 1, -1, NaN, Infinity, '', 'x', true, false, [], [null], {}, () => 1, Symbol('s'), 10n]

function describe(value) {
  if (typeof value === 'symbol') return 'a symbol'
  if (typeof value === 'bigint') return `the bigint ${value}n`
  if (typeof value === 'function') return 'a function'
  if (Array.isArray(value)) return `the array ${value.length === 0 ? '[]' : '[null]'}`
  return typeof value === 'string' ? `the string "${value}"` : String(value)
}

// Runs fn and reports how it ended: 'returned', 'shop-error:<code>' or 'raw:<name>'.
function outcome(fn) {
  try {
    fn()
  } catch (error) {
    if (error instanceof ShopError && typeof error.code === 'string' && error.code !== '') {
      return `shop-error:${error.code}`
    }
    return `raw:${error?.name ?? typeof error}`
  }
  return 'returned'
}

const NOW = 1000
const card = createGiftCard({ code: 'GC1', balance: 500, expiresAt: 5000 })

test('rule: every gift card function refuses any non-card or non-input value with a ShopError', () => {
  for (const junk of JUNK) {
    const label = describe(junk)
    assert.equal(
      outcome(() => createGiftCard(junk)),
      'shop-error:BAD_GIFT_CARD',
      `createGiftCard(${label}) must throw ShopError BAD_GIFT_CARD, not return a card or a raw error`
    )
    for (const [name, call] of [
      ['redeem', () => redeem(junk, 1, NOW)],
      ['refundTo', () => refundTo(junk, 1)]
    ]) {
      assert.equal(
        outcome(call),
        'shop-error:BAD_GIFT_CARD',
        `${name}(${label}, ...) used as the card must throw ShopError BAD_GIFT_CARD, not a raw error`
      )
    }
  }
})

test('rule: createGiftCard with a null, non-object or empty input is BAD_GIFT_CARD, and a good one still works', () => {
  assert.equal(outcome(() => createGiftCard()), 'shop-error:BAD_GIFT_CARD', 'createGiftCard() with no argument must be BAD_GIFT_CARD')
  assert.equal(outcome(() => createGiftCard(null)), 'shop-error:BAD_GIFT_CARD', 'createGiftCard(null) must be BAD_GIFT_CARD')
  const made = createGiftCard({ code: 'OK', balance: 1 })
  assert.equal(made.code, 'OK', 'a valid card keeps its code')
  assert.equal(made.balance, 1, 'a valid card keeps its balance')
})

test('rule: every bad field of a gift card input is a ShopError, never a raw error', () => {
  const codes = [...JUNK, '   ', 'ok']
  const balances = [...JUNK, 0, 1.5, 2 ** 53, 7]
  const expiries = [...JUNK, NaN, '5', 0, 5000]
  for (const code of codes) {
    for (const balance of balances) {
      for (const expiresAt of expiries) {
        const result = outcome(() => createGiftCard({ code, balance, expiresAt }))
        const label = `createGiftCard({ code: ${describe(code)}, balance: ${describe(balance)}, expiresAt: ${describe(expiresAt)} })`
        assert.ok(
          result === 'returned' || result === 'shop-error:BAD_GIFT_CARD',
          `${label} must either return a card or throw ShopError BAD_GIFT_CARD, got ${result}`
        )
        const goodCode = typeof code === 'string' && code.trim() !== ''
        const goodBalance = Number.isSafeInteger(balance) && balance >= 1
        if (!goodCode || !goodBalance) {
          assert.equal(result, 'shop-error:BAD_GIFT_CARD', `${label} has a bad code or balance and must be BAD_GIFT_CARD`)
        }
      }
    }
  }
})

test('rule: gift card amount and time arguments that are not usable throw a ShopError, never a raw error', () => {
  for (const junk of JUNK) {
    const label = describe(junk)
    const validAmount = Number.isSafeInteger(junk) && junk >= 1
    const spent = outcome(() => redeem(card, junk, NOW))
    assert.ok(
      spent.startsWith('shop-error:') || (validAmount && spent === 'returned'),
      `redeem(card, ${label}, now) must throw a ShopError with a code, got ${spent}`
    )
    const late = outcome(() => redeem(card, 1, junk))
    assert.ok(
      late.startsWith('shop-error:') || late === 'returned',
      `redeem(card, 1, ${label}) must return or throw a ShopError with a code, got ${late}`
    )
    const back = outcome(() => refundTo(card, junk))
    assert.ok(
      back.startsWith('shop-error:') || (validAmount && back === 'returned'),
      `refundTo(card, ${label}) must throw a ShopError with a code, got ${back}`
    )
  }
})

test('rule: a card that is not well formed is refused by redeem and refundTo whatever shape it has', () => {
  const broken = [
    { balance: 5, originalBalance: 5 },
    { code: '', balance: 5, originalBalance: 5 },
    { code: 'A', balance: -1, originalBalance: 5 },
    { code: 'A', balance: 6, originalBalance: 5 },
    { code: 'A', balance: 5 },
    { code: 'A', balance: 5, originalBalance: 5, expiresAt: 'soon' },
    { code: 'A', balance: 5, originalBalance: 0 },
    { code: 'A', balance: null, originalBalance: 5 }
  ]
  for (const bad of broken) {
    assert.equal(
      outcome(() => redeem(bad, 1, NOW)),
      'shop-error:BAD_GIFT_CARD',
      `redeem on the malformed card ${JSON.stringify(bad)} must be BAD_GIFT_CARD`
    )
    assert.equal(
      outcome(() => refundTo(bad, 1)),
      'shop-error:BAD_GIFT_CARD',
      `refundTo on the malformed card ${JSON.stringify(bad)} must be BAD_GIFT_CARD`
    )
  }
})

// The same mistake can sit in other modules. These calls are the ones that
// already refuse wrong input correctly; this keeps them from turning into raw
// crashes. Each may either return or throw a ShopError, never a raw error.
const GUARDED = [
  ['percentOf(junk, 5)', (j) => percentOf(j, 5)],
  ['percentOf(100, junk)', (j) => percentOf(100, j)],
  ['allocate(junk, [1, 2])', (j) => allocate(j, [1, 2])],
  ['allocate(10, junk)', (j) => allocate(10, j)],
  ['format(junk)', (j) => format(j)],
  ['inventory.available(junk, now)', (j) => createInventory({ A1: 1 }).available(j, NOW)],
  ['inventory.available(sku, junk)', (j) => createInventory({ A1: 1 }).available('A1', j)],
  ['inventory.reserve(junk, items, now)', (j) => createInventory({ A1: 1 }).reserve(j, [{ sku: 'A1', qty: 1 }], NOW)],
  ['inventory.commit(id, junk)', (j) => createInventory({ A1: 1 }).commit('r', j)],
  ['inventory.release(junk)', (j) => createInventory({ A1: 1 }).release(j)],
  ['inventory.restock(junk, 1)', (j) => createInventory({ A1: 1 }).restock(j, 1)],
  ['inventory.restock(sku, junk)', (j) => createInventory({ A1: 1 }).restock('A1', j)],
  ['addItem(cart, junk, 1)', (j) => addItem(createCart(), j, 1)],
  ['addItem(cart, sku, junk)', (j) => addItem(createCart(), 'A1', j)],
  ['setQty(cart, sku, junk)', (j) => setQty(addItem(createCart(), 'A1', 1), 'A1', j)],
  ['removeItem(cart, junk)', (j) => removeItem(createCart(), j)],
  ['applyCoupons(..., { now: junk })', (j) => applyCoupons(createCart(), createCatalog([]), [{ code: 'x', type: 'fixed', value: 1 }], { now: j })],
  ['taxFor(lines, junk)', (j) => taxFor([{ amount: 100, taxable: true }], j)],
  ['quoteShipping({ weightGrams: junk })', (j) => quoteShipping({ subtotal: 100, weightGrams: j })],
  ['checkout({ id: junk })', (j) => checkout({ id: j, cart: addItem(createCart(), 'A1', 1), catalog: createCatalog([{ sku: 'A1', name: 'A', price: 100, category: 'c', taxable: true }]), inventory: createInventory({ A1: 5 }), now: NOW, shipping: { weightGrams: 100 } })],
  ['checkout({ shipping: junk })', (j) => checkout({ id: 'o', cart: addItem(createCart(), 'A1', 1), catalog: createCatalog([{ sku: 'A1', name: 'A', price: 100, category: 'c', taxable: true }]), inventory: createInventory({ A1: 5 }), now: NOW, shipping: j })],
  ['checkout({ taxRate: junk })', (j) => checkout({ id: 'o', cart: addItem(createCart(), 'A1', 1), catalog: createCatalog([{ sku: 'A1', name: 'A', price: 100, category: 'c', taxable: true }]), inventory: createInventory({ A1: 5 }), now: NOW, taxRate: j, shipping: { weightGrams: 100 } })],
  ['transition(order, event, junk)', (j) => transition({ status: 'pending', history: [] }, 'pay', j)],
  ['refund(order, items, junk)', (j) => refund({ id: 'o', status: 'paid', lines: [{ sku: 'A1', qty: 1, paid: 100 }], shipping: 0, total: 100, refunds: [] }, [{ sku: 'A1', qty: 1 }], j)],
  ['refund(order, [{ qty: junk }])', (j) => refund({ id: 'o', status: 'paid', lines: [{ sku: 'A1', qty: 1, paid: 100 }], shipping: 0, total: 100, refunds: [] }, [{ sku: 'A1', qty: j }], NOW)]
]

test('rule: calls that already guard their input never fail with a raw error for any wrong value', () => {
  for (const [name, call] of GUARDED) {
    for (const junk of JUNK) {
      const result = outcome(() => call(junk))
      assert.ok(
        result === 'returned' || result.startsWith('shop-error:'),
        `${name} with junk = ${describe(junk)} must return or throw a ShopError with a code, got ${result}`
      )
    }
  }
})
