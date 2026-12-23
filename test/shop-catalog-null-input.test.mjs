import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCatalog } from '../shop/catalog.mjs'
import { ShopError } from '../shop/errors.mjs'

const refused = (fn) =>
  assert.throws(fn, (err) => {
    assert.ok(err instanceof ShopError, `expected ShopError, got ${err && err.name}: ${err && err.message}`)
    assert.equal(typeof err.code, 'string')
    assert.notEqual(err.code, '')
    return true
  })

const apple = { sku: 'A', name: 'Apple', price: 1, category: 'x', taxable: false }

test('a product without a name is refused by createCatalog', () => {
  refused(() => createCatalog([{ sku: 'A', price: 1, category: 'x', taxable: false }]))
})

test('a product with a non-string name is refused by createCatalog', () => {
  for (const name of [null, 5, {}, ['a'], true]) {
    refused(() => createCatalog([{ ...apple, name }]))
  }
})

test('search(null) is refused with a ShopError', () => {
  refused(() => createCatalog([apple]).search(null))
})

test('search refuses other unusable arguments with a ShopError', () => {
  const catalog = createCatalog([apple])
  for (const bad of [5, 'apple', [], true]) refused(() => catalog.search(bad))
  refused(() => catalog.search({ text: null }))
  refused(() => catalog.search({ text: 5 }))
  refused(() => catalog.search({ maxPrice: NaN }))
  refused(() => catalog.search({ maxPrice: '5' }))
})

test('search still works with no argument or a normal query', () => {
  const catalog = createCatalog([apple])
  assert.equal(catalog.search().length, 1)
  assert.equal(catalog.search({ text: 'APP' }).length, 1)
})
