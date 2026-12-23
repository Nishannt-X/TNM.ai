import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addItem, createCart, removeItem, setQty, subtotal } from '../shop/cart.mjs'
import { createCatalog } from '../shop/catalog.mjs'
import { ShopError } from '../shop/errors.mjs'

const catalog = createCatalog([
  { sku: 'A', name: 'Apple', price: 100, category: 'food', taxable: false },
  { sku: 'B', name: 'Blue Mug', price: 250, category: 'kitchen', taxable: true }
])

function refused(fn, label) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof ShopError, `${label}: expected a ShopError, got ${err}`)
    assert.equal(typeof err.code, 'string', label)
    return true
  }, label)
}

test('cart functions, subtotal and createCatalog refuse null or missing input with a ShopError', () => {
  const cart = addItem(createCart(), 'A', 1)
  refused(() => addItem(null, 'A', 1), 'addItem null cart')
  refused(() => addItem(undefined, 'A', 1), 'addItem undefined cart')
  refused(() => addItem({}, 'A', 1), 'addItem no lines')
  refused(() => setQty(null, 'A', 1), 'setQty null cart')
  refused(() => setQty({ lines: [null] }, 'A', 1), 'setQty null line')
  refused(() => removeItem(null, 'A'), 'removeItem null cart')
  refused(() => removeItem({ lines: 5 }, 'A'), 'removeItem bad lines')
  refused(() => subtotal(null, catalog), 'subtotal null cart')
  refused(() => subtotal(cart, null), 'subtotal null catalog')
  refused(() => subtotal(cart), 'subtotal missing catalog')
  refused(() => subtotal(cart, {}), 'subtotal catalog without get')
  refused(() => subtotal({ lines: [null] }, catalog), 'subtotal null line')
  refused(() => subtotal({ lines: 5 }, catalog), 'subtotal lines not an array')
  refused(() => createCatalog(null), 'createCatalog null')
  refused(() => createCatalog(), 'createCatalog missing')
  refused(() => createCatalog([null]), 'createCatalog null product')
  refused(() => createCatalog({}), 'createCatalog object')
})

test('addItem, setQty and removeItem refuse a null, undefined, number or empty sku', () => {
  for (const bad of [null, undefined, 5, '', {}, []]) {
    refused(() => addItem(createCart(), bad, 1), `addItem ${String(bad)}`)
    refused(() => setQty(addItem(createCart(), 'A', 1), bad, 1), `setQty ${String(bad)}`)
    refused(() => removeItem(createCart(), bad), `removeItem ${String(bad)}`)
  }
  assert.throws(() => addItem(createCart(), null, 1), { code: 'BAD_SKU' })
})

test('subtotal refuses lines with a bad qty instead of pricing them', () => {
  for (const qty of [-1, NaN, '2', 0, 1.5, Infinity, null, undefined, 100]) {
    assert.throws(
      () => subtotal({ lines: [{ sku: 'B', qty }] }, catalog),
      { code: 'BAD_QTY' },
      `qty ${String(qty)}`
    )
  }
  assert.equal(subtotal({ lines: [{ sku: 'B', qty: 2 }] }, catalog), 500)
})

test('subtotal never returns an inexact total for huge amounts', () => {
  const big = createCatalog([
    { sku: 'A', name: 'Big', price: 9007199254740991, category: 'x', taxable: false },
    { sku: 'B', name: 'One', price: 1, category: 'x', taxable: false }
  ])
  const cart = { lines: [{ sku: 'A', qty: 3 }, { sku: 'B', qty: 1 }] }
  assert.throws(() => subtotal(cart, big), { code: 'BAD_AMOUNT' })
  assert.equal(subtotal({ lines: [{ sku: 'A', qty: 1 }] }, big), 9007199254740991)
  // Exact in the middle of the sum even when a later line brings it back in range is impossible
  // with non-negative prices, so the sum is exact whenever it is returned.
  assert.equal(subtotal({ lines: [{ sku: 'B', qty: 99 }] }, big), 99)
})
