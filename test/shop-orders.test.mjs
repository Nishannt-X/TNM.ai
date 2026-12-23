import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addItem, createCart } from '../shop/cart.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { createInventory } from '../shop/inventory.mjs'
import { checkout, transition } from '../shop/orders.mjs'

const catalog = createCatalog([
  { sku: 'A', name: 'Apple', price: 1000, category: 'food', taxable: true },
  { sku: 'B', name: 'Bread', price: 500, category: 'food', taxable: false }
])
const cart = addItem(addItem(createCart(), 'A', 2), 'B', 1)

test('checkout builds a pending order', () => {
  const inventory = createInventory({ A: 5, B: 5 })
  const order = checkout({
    id: 'o1',
    cart,
    catalog,
    inventory,
    coupons: [{ code: 'SAVE', type: 'fixed', value: 100 }],
    now: 1000,
    taxRate: 0.1,
    shipping: { weightGrams: 1000 }
  })
  assert.equal(order.status, 'pending')
  assert.equal(order.subtotal, 2500)
  assert.equal(order.discount, 100)
  assert.equal(order.tax, 192)
  assert.equal(order.shipping, 500)
  assert.equal(order.total, 3092)
  assert.equal(order.createdAt, 1000)
  assert.equal(inventory.available('A', 1000), 3)
})

test('checkout failures leave nothing reserved', () => {
  const inventory = createInventory({ A: 5, B: 5 })
  assert.throws(() => checkout({ id: 'o2', cart: createCart(), catalog, inventory, now: 0 }), {
    code: 'EMPTY_CART'
  })
  assert.throws(
    () => checkout({ id: 'o3', cart, catalog, inventory, now: 0, shipping: { weightGrams: 0 } }),
    { code: 'BAD_WEIGHT' }
  )
  assert.equal(inventory.available('A', 0), 5)
})

test('transition follows the order lifecycle', () => {
  const inventory = createInventory({ A: 5, B: 5 })
  const order = checkout({ id: 'o4', cart, catalog, inventory, now: 0, shipping: { weightGrams: 1000 } })
  const paid = transition(order, 'pay', 10)
  assert.equal(order.status, 'pending')
  assert.equal(paid.status, 'paid')
  assert.deepEqual(paid.history, [{ from: 'pending', to: 'paid', at: 10 }])
  assert.equal(transition(transition(paid, 'ship', 20), 'deliver', 30).status, 'delivered')
  assert.equal(transition(paid, 'cancel', 20).status, 'cancelled')
  assert.throws(() => transition(order, 'ship', 1), { code: 'BAD_TRANSITION' })
  assert.throws(() => transition(transition(paid, 'ship', 20), 'cancel', 30), { code: 'BAD_TRANSITION' })
})
