import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addItem, createCart } from '../shop/cart.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { createInventory } from '../shop/inventory.mjs'
import { ShopError } from '../shop/errors.mjs'
import { checkout, transition } from '../shop/orders.mjs'

const catalog = createCatalog([
  { sku: 'A', name: 'Apple', price: 1000, category: 'food', taxable: true },
  { sku: 'B', name: 'Bread', price: 500, category: 'food', taxable: false },
  { sku: 'C', name: 'Cake', price: 700, category: 'food', taxable: true }
])

const stock = () => createInventory({ A: 10, B: 10, C: 10 })
const cartOf = (items) => items.reduce((acc, [sku, qty]) => addItem(acc, sku, qty), createCart())

function run(items, extra = {}) {
  const inventory = extra.inventory ?? stock()
  const { inventory: ignored, ...rest } = extra
  return checkout({
    id: 'o',
    cart: cartOf(items),
    catalog,
    inventory,
    now: 0,
    shipping: { weightGrams: 1000 },
    ...rest
  })
}

test('checkout returns the full order shape with line details', () => {
  const result = run([['A', 2], ['B', 1]], { id: 'ord-7', now: 4242 })
  assert.equal(result.id, 'ord-7')
  assert.equal(result.status, 'pending')
  assert.equal(result.createdAt, 4242)
  assert.deepEqual(result.history, [])
  assert.deepEqual(result.refunds, [])
  assert.deepEqual(result.lines, [
    { sku: 'A', qty: 2, price: 1000, taxable: true, amount: 2000, discount: 0, tax: 0, paid: 2000 },
    { sku: 'B', qty: 1, price: 500, taxable: false, amount: 500, discount: 0, tax: 0, paid: 500 }
  ])
})

test('checkout spreads the discount over the lines in proportion to their amounts', () => {
  const result = run([['A', 1], ['B', 1], ['C', 1]], {
    coupons: [{ code: 'SAVE', type: 'fixed', value: 100 }],
    taxRate: 0.1
  })
  assert.equal(result.subtotal, 2200)
  assert.equal(result.discount, 100)
  assert.deepEqual(result.lines.map((line) => line.discount), [45, 23, 32])
  assert.equal(result.tax, 162)
  assert.deepEqual(result.lines.map((line) => line.tax), [95, 0, 67])
  assert.deepEqual(result.lines.map((line) => line.paid), [1050, 477, 735])
  assert.equal(result.shipping, 500)
  assert.equal(result.total, 2200 - 100 + 162 + 500)
})

test('checkout taxes the amount left after the discount', () => {
  const result = run([['A', 1]], {
    coupons: [{ code: 'HALF', type: 'percent', value: 50 }],
    taxRate: 0.1
  })
  assert.equal(result.discount, 500)
  assert.equal(result.tax, 50)
  assert.deepEqual(result.lines.map((line) => line.paid), [550])
  assert.equal(result.total, 1000 - 500 + 50 + 500)
})

test('checkout quotes shipping on the subtotal after discounts at the free shipping boundary', () => {
  assert.equal(run([['A', 5]]).shipping, 0)
  const below = run([['A', 5]], { coupons: [{ code: 'ONE', type: 'fixed', value: 1 }] })
  assert.equal(below.subtotal, 5000)
  assert.equal(below.discount, 1)
  assert.equal(below.shipping, 500)
  assert.equal(below.total, 5000 - 1 + 500)
})

test('checkout passes member and express choices to shipping', () => {
  assert.equal(run([['B', 7]], { shipping: { weightGrams: 1000, member: true } }).shipping, 0)
  const below = run([['B', 7]], {
    shipping: { weightGrams: 1000, member: true },
    coupons: [{ code: 'ONE', type: 'fixed', value: 1 }]
  })
  assert.equal(below.shipping, 500)
  assert.equal(run([['B', 7]], { shipping: { weightGrams: 1000 } }).shipping, 500)
  assert.equal(run([['A', 6]], { shipping: { weightGrams: 2500, express: true } }).shipping, 1400)
  assert.equal(run([['A', 6]], { shipping: { weightGrams: 2500 } }).shipping, 0)
})

test('checkout ignores a subtotal supplied inside shipping', () => {
  assert.equal(run([['B', 1]], { shipping: { weightGrams: 1000, subtotal: 99999 } }).shipping, 500)
})

test('checkout reserves each line for the checkout time', () => {
  const inventory = stock()
  run([['A', 2], ['B', 3]], { inventory, now: 1000 })
  assert.equal(inventory.available('A', 1000), 8)
  assert.equal(inventory.available('B', 1000), 7)
  assert.equal(inventory.available('C', 1000), 10)
  assert.equal(inventory.available('A', 1000 + 900000), 10)
})

test('checkout of a missing cart or an empty cart is EMPTY_CART and reserves nothing', () => {
  const inventory = stock()
  const base = { id: 'o', catalog, inventory, now: 0, shipping: { weightGrams: 1000 } }
  assert.throws(() => checkout({ ...base, cart: undefined }), { code: 'EMPTY_CART' })
  assert.throws(() => checkout({ ...base, cart: null }), { code: 'EMPTY_CART' })
  assert.throws(() => checkout({ ...base, cart: { lines: [] } }), { code: 'EMPTY_CART' })
  assert.equal(inventory.available('A', 0), 10)
})

test('checkout throws a ShopError with a code for invalid arguments', () => {
  const inventory = stock()
  const good = { id: 'o', cart: cartOf([['A', 1]]), catalog, inventory, now: 0, shipping: { weightGrams: 1000 } }
  const isShopError = (error) => error instanceof ShopError && typeof error.code === 'string' && error.code !== ''
  assert.throws(() => checkout(null), isShopError)
  assert.throws(() => checkout(), isShopError)
  for (const cart of [{}, { lines: 'abc' }, { lines: [null] }]) {
    assert.throws(() => checkout({ ...good, cart }), isShopError)
  }
  for (const key of ['catalog', 'inventory', 'coupons', 'uses']) {
    assert.throws(() => checkout({ ...good, [key]: null }), isShopError, key)
  }
  assert.equal(inventory.available('A', 0), 10)
})

test('checkout throws BAD_CART for sparse cart lines and reserves nothing', () => {
  const inventory = stock()
  const base = { id: 'o', catalog, inventory, now: 0, shipping: { weightGrams: 1000 } }
  assert.throws(() => checkout({ ...base, cart: { lines: [,] } }), { code: 'BAD_CART' })
  assert.throws(() => checkout({ ...base, cart: { lines: [{ sku: 'A', qty: 1 }, ,] } }), {
    code: 'BAD_CART'
  })
  assert.equal(inventory.available('A', 0), 10)
})

test('checkout throws a ShopError for a null or non-object coupon entry and reserves nothing', () => {
  const inventory = stock()
  const good = { id: 'o', cart: cartOf([['A', 1]]), catalog, inventory, now: 0, shipping: { weightGrams: 1000 } }
  const isShopError = (error) => error instanceof ShopError && typeof error.code === 'string' && error.code !== ''
  for (const coupons of [[null], [undefined], ['SAVE'], [,]]) {
    assert.throws(() => checkout({ ...good, coupons }), isShopError)
  }
  assert.equal(inventory.available('A', 0), 10)
})

test('checkout rejects a missing or invalid now and reserves nothing', () => {
  const inventory = createInventory({ A: 10 })
  const base = { id: 'o', cart: { lines: [{ sku: 'A', qty: 4 }] }, catalog, inventory, shipping: { weightGrams: 1000 } }
  for (const now of [undefined, null, NaN, Infinity, '0']) {
    assert.throws(() => checkout({ ...base, now }), { code: 'BAD_TIME' })
  }
  assert.equal(inventory.available('A', 0), 10)
  assert.equal(checkout({ ...base, now: 0 }).createdAt, 0)
  assert.equal(inventory.available('A', 0), 6)
})

test('checkout releases only its own reservation when something fails after reserving', () => {
  const failures = [
    ['BAD_WEIGHT', { shipping: { weightGrams: 0 } }],
    ['BAD_RATE', { taxRate: 2 }],
    ['BAD_COUPON', { coupons: [{ code: 'X', type: 'weird', value: 1 }] }],
    ['BAD_AMOUNT', { coupons: [{ code: 'X', type: 'fixed', value: -1 }] }]
  ]
  for (const [code, extra] of failures) {
    const inventory = stock()
    inventory.reserve('other', [{ sku: 'A', qty: 4 }], 0)
    assert.throws(() => run([['A', 2]], { inventory, id: 'mine', ...extra }), { code })
    assert.equal(inventory.available('A', 0), 6, code)
    const retry = run([['A', 2]], { inventory, id: 'mine' })
    assert.equal(retry.status, 'pending', code)
    assert.equal(inventory.available('A', 0), 4, code)
  }
})

test('checkout failing on reserving keeps an existing reservation', () => {
  const inventory = stock()
  run([['A', 2]], { inventory, id: 'same' })
  assert.throws(() => run([['A', 2]], { inventory, id: 'same' }), { code: 'DUPLICATE_RESERVATION' })
  assert.equal(inventory.available('A', 0), 8)
  assert.throws(() => run([['A', 9]], { inventory, id: 'big' }), { code: 'OUT_OF_STOCK' })
  assert.equal(inventory.available('A', 0), 8)
})

test('transition accepts exactly the lifecycle events', () => {
  const next = {
    pending: { pay: 'paid', cancel: 'cancelled' },
    paid: { ship: 'shipped', cancel: 'cancelled' },
    shipped: { deliver: 'delivered' },
    delivered: {},
    cancelled: {}
  }
  for (const status of Object.keys(next)) {
    for (const event of ['pay', 'ship', 'deliver', 'cancel', 'refund', '']) {
      const order = { id: 'x', status, history: [] }
      const to = next[status][event]
      if (to) {
        assert.equal(transition(order, event, 5).status, to, `${status} ${event}`)
      } else {
        assert.throws(() => transition(order, event, 5), { code: 'BAD_TRANSITION' }, `${status} ${event}`)
      }
    }
  }
  assert.throws(() => transition({ status: 'lost', history: [] }, 'pay', 1), { code: 'BAD_TRANSITION' })
  assert.throws(() => transition({ history: [] }, 'pay', 1), { code: 'BAD_TRANSITION' })
})

test('transition appends to history without changing the original order', () => {
  const order = { id: 'x', status: 'pending', total: 99, history: [{ from: 'a', to: 'b', at: 1 }] }
  const paid = transition(order, 'pay', 10)
  assert.deepEqual(order.history, [{ from: 'a', to: 'b', at: 1 }])
  assert.equal(order.status, 'pending')
  assert.notEqual(paid, order)
  assert.equal(paid.id, 'x')
  assert.equal(paid.total, 99)
  assert.deepEqual(paid.history, [
    { from: 'a', to: 'b', at: 1 },
    { from: 'pending', to: 'paid', at: 10 }
  ])
  const shipped = transition(paid, 'ship', 20)
  assert.deepEqual(shipped.history.slice(1), [
    { from: 'pending', to: 'paid', at: 10 },
    { from: 'paid', to: 'shipped', at: 20 }
  ])
  assert.deepEqual(transition({ status: 'pending' }, 'cancel', 7).history, [
    { from: 'pending', to: 'cancelled', at: 7 }
  ])
})

test('BAD_TRANSITION names the event and the status', () => {
  assert.throws(() => transition({ status: 'paid', history: [] }, 'deliver', 1), {
    code: 'BAD_TRANSITION',
    message: 'cannot deliver an order that is paid'
  })
})
