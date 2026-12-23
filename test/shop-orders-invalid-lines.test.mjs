import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCatalog } from '../shop/catalog.mjs'
import { createInventory } from '../shop/inventory.mjs'
import { ShopError } from '../shop/errors.mjs'
import { checkout } from '../shop/orders.mjs'

const catalog = createCatalog([
  { sku: 'A', name: 'Apple', price: 1000, category: 'food', taxable: true },
  { sku: 'B', name: 'Bread', price: 500, category: 'food', taxable: false }
])

function attempt(over, stockCount = 10) {
  const inventory = createInventory({ A: stockCount, B: stockCount })
  const args = {
    id: 'o',
    cart: { lines: [{ sku: 'A', qty: 1 }] },
    catalog,
    inventory,
    now: 0,
    shipping: { weightGrams: 1000 },
    ...over
  }
  return { inventory, run: () => checkout(args) }
}

const isCoded = (error) => error instanceof ShopError && typeof error.code === 'string' && error.code !== ''

test('checkout refuses a bad line qty with BAD_QTY and reserves nothing', () => {
  for (const qty of [0, -1, 1.5, NaN, Infinity, -Infinity, '2', null, undefined, true, {}, []]) {
    const { inventory, run } = attempt({ cart: { lines: [{ sku: 'B', qty: 1 }, { sku: 'A', qty }] } })
    assert.throws(run, { code: 'BAD_QTY' }, String(qty))
    assert.equal(inventory.available('A', 0), 10, String(qty))
    assert.equal(inventory.available('B', 0), 10, String(qty))
  }
})

test('checkout refuses a bad sku with UNKNOWN_SKU and reserves nothing', () => {
  const names = [null, undefined, 5, '', {}, [], 'toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf']
  for (const sku of names) {
    const { inventory, run } = attempt({ cart: { lines: [{ sku: 'A', qty: 1 }, { sku, qty: 1 }] } })
    assert.throws(run, { code: 'UNKNOWN_SKU' }, String(sku))
    assert.equal(inventory.available('A', 0), 10, String(sku))
  }
})

test('checkout refuses a bad reservation id with a coded error and reserves nothing', () => {
  for (const id of [undefined, null, 5, {}, ['o']]) {
    const { inventory, run } = attempt({ id })
    assert.throws(run, isCoded, String(id))
    assert.equal(inventory.available('A', 0), 10, String(id))
  }
})

test('checkout refuses a bad shipping bundle with a coded error and reserves nothing', () => {
  for (const shipping of [undefined, null, 5, 'x', {}, { weightGrams: 'x' }, { weightGrams: NaN }, { weightGrams: -1 }]) {
    const { inventory, run } = attempt({ shipping })
    assert.throws(run, isCoded, JSON.stringify(shipping))
    assert.equal(inventory.available('A', 0), 10, JSON.stringify(shipping))
  }
})

test('checkout refuses a bad tax rate or uses with a coded error and reserves nothing', () => {
  for (const taxRate of [null, 'x', NaN, -0.1, 1.5, Infinity]) {
    const { inventory, run } = attempt({ taxRate })
    assert.throws(run, { code: 'BAD_RATE' }, String(taxRate))
    assert.equal(inventory.available('A', 0), 10, String(taxRate))
  }
  for (const uses of ['x', 5, true]) {
    const { inventory, run } = attempt({ uses })
    assert.throws(run, { code: 'BAD_USES' }, String(uses))
    assert.equal(inventory.available('A', 0), 10, String(uses))
  }
})

test('checkout refuses non-array coupons and a non-array cart with coded errors', () => {
  for (const coupons of ['abc', {}, 5, true]) {
    const { inventory, run } = attempt({ coupons })
    assert.throws(run, { code: 'BAD_COUPONS' }, String(coupons))
    assert.equal(inventory.available('A', 0), 10)
  }
  for (const cart of ['abc', 5, [], { lines: {} }, { lines: 'A' }, { lines: ['A'] }, { lines: [5] }]) {
    const { inventory, run } = attempt({ cart })
    assert.throws(run, { code: 'BAD_CART' }, JSON.stringify(cart))
    assert.equal(inventory.available('A', 0), 10)
  }
})

test('checkout refuses lines that together exceed stock and keeps stock untouched', () => {
  const { inventory, run } = attempt({ cart: { lines: [{ sku: 'A', qty: 6 }, { sku: 'A', qty: 6 }] } })
  assert.throws(run, { code: 'OUT_OF_STOCK' })
  assert.equal(inventory.available('A', 0), 10)
})

test('checkout accepts the largest valid quantity when stock allows', () => {
  const { inventory, run } = attempt({ cart: { lines: [{ sku: 'A', qty: 99 }] } }, 99)
  const order = run()
  assert.equal(order.subtotal, 99000)
  assert.equal(order.total, 99000)
  assert.equal(inventory.available('A', 0), 0)
})
