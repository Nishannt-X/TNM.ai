import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addItem, createCart } from '../shop/cart.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { createInventory } from '../shop/inventory.mjs'
import { checkout, transition } from '../shop/orders.mjs'
import { refund } from '../shop/refunds.mjs'

const catalog = createCatalog([
  { sku: 'A', name: 'Apple', price: 1000, category: 'food', taxable: true },
  { sku: 'B', name: 'Bread', price: 500, category: 'food', taxable: false }
])

function paidOrder() {
  const order = checkout({
    id: 'o1',
    cart: addItem(addItem(createCart(), 'A', 2), 'B', 1),
    catalog,
    inventory: createInventory({ A: 5, B: 5 }),
    coupons: [{ code: 'SAVE', type: 'fixed', value: 100 }],
    now: 0,
    taxRate: 0.1,
    shipping: { weightGrams: 1000 }
  })
  return transition(order, 'pay', 1)
}

test('refunds pay back what was paid, shipping only at the end', () => {
  const order = paidOrder()
  const first = refund(order, [{ sku: 'A', qty: 1 }], 5)
  assert.equal(first.amount, 1056)
  const second = refund(first.order, [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 1 }], 6)
  assert.equal(second.amount, 1056 + 480 + 500)
  assert.equal(order.refunds.length, 0)
  assert.equal(
    second.order.refunds.reduce((sum, r) => sum + r.amount, 0),
    order.total
  )
})

test('refund limits', () => {
  const order = paidOrder()
  assert.throws(() => refund(order, [{ sku: 'A', qty: 3 }], 5), { code: 'BAD_QTY' })
  assert.throws(() => refund({ ...order, status: 'pending' }, [{ sku: 'A', qty: 1 }], 5), {
    code: 'NOT_REFUNDABLE'
  })
})
