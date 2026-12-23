import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCatalog } from '../shop/catalog.mjs'
import { ShopError } from '../shop/errors.mjs'

const catalog = () => createCatalog([{ sku: 'A', name: 'n', price: 1, category: 'x', taxable: true }])

const unknownSku = (fn) =>
  assert.throws(fn, (err) => {
    assert.ok(err instanceof ShopError, `expected ShopError, got ${err && err.name}: ${err && err.message}`)
    assert.equal(err.code, 'UNKNOWN_SKU')
    return true
  })

test('get(Symbol) is refused with UNKNOWN_SKU', () => {
  unknownSku(() => catalog().get(Symbol('s')))
})

test('get(Object.create(null)) is refused with UNKNOWN_SKU', () => {
  unknownSku(() => catalog().get(Object.create(null)))
})

test('get with a throwing toString is refused with UNKNOWN_SKU', () => {
  unknownSku(() =>
    catalog().get({
      toString() {
        throw new Error('x')
      }
    })
  )
})

test('get never converts a non-string sku, and other wrong types stay UNKNOWN_SKU', () => {
  let converted = false
  const sneaky = {
    toString() {
      converted = true
      return 'A'
    },
    valueOf() {
      converted = true
      return 'A'
    }
  }
  for (const bad of [sneaky, 10n, () => 'A', [], ['A'], Symbol.iterator]) unknownSku(() => catalog().get(bad))
  assert.equal(converted, false)
  assert.equal(catalog().get('A').price, 1)
})
