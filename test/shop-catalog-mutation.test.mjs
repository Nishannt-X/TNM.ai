import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCatalog } from '../shop/catalog.mjs'
import { ShopError } from '../shop/errors.mjs'

const make = (sku, price, extra = {}) => ({
  sku,
  name: `Item ${sku}`,
  price,
  category: 'misc',
  taxable: true,
  ...extra
})

const skus = (list) => list.map((p) => p.sku)

const codeOf = (fn) => {
  try {
    fn()
  } catch (err) {
    assert.ok(err instanceof ShopError, `expected ShopError, got ${err && err.name}: ${err && err.message}`)
    return err.code
  }
  assert.fail('expected a refusal')
}

test('createCatalog refuses a non-array product list with BAD_PRODUCTS', () => {
  for (const bad of [null, undefined, 0, 5, NaN, 'AB', true, {}, { length: 0 }, new Set(), new Map(), () => [], 10n, Symbol('p')]) {
    assert.equal(codeOf(() => createCatalog(bad)), 'BAD_PRODUCTS', String(typeof bad))
  }
  assert.equal(codeOf(() => createCatalog()), 'BAD_PRODUCTS')
})

test('createCatalog refuses a product that is not a plain object with BAD_PRODUCT', () => {
  for (const bad of [null, undefined, 0, 5, 'A', true, [], [make('A', 1)], () => 1, 10n, Symbol('p')]) {
    assert.equal(codeOf(() => createCatalog([bad])), 'BAD_PRODUCT', String(typeof bad))
    assert.equal(codeOf(() => createCatalog([make('A', 1), bad])), 'BAD_PRODUCT', String(typeof bad))
  }
  assert.equal(codeOf(() => createCatalog([, make('A', 1)])), 'BAD_PRODUCT')
})

test('createCatalog refuses a bad or missing sku with BAD_PRODUCT, even for an empty object', () => {
  assert.equal(codeOf(() => createCatalog([{}])), 'BAD_PRODUCT')
  assert.equal(codeOf(() => createCatalog([{ name: 'n', price: 1 }])), 'BAD_PRODUCT')
  for (const sku of [null, 0, 5, true, [], ['A'], {}, () => 'A', 10n, Symbol('s'), '']) {
    assert.equal(codeOf(() => createCatalog([make('A', 1), make('B', 1, { sku })])), 'BAD_PRODUCT')
  }
})

test('a bad name is BAD_PRODUCT and an empty name is allowed', () => {
  for (const name of [undefined, null, 0, 5, true, [], ['n'], {}, () => 'n', 10n, Symbol('n')]) {
    assert.equal(codeOf(() => createCatalog([make('A', 1, { name })])), 'BAD_PRODUCT')
  }
  const catalog = createCatalog([make('A', 1, { name: '' })])
  assert.equal(catalog.get('A').name, '')
  assert.deepEqual(skus(catalog.search({ text: '' })), ['A'])
  assert.deepEqual(skus(catalog.search({ text: 'a' })), [])
})

test('the price is checked before the name, and the error names the sku', () => {
  assert.equal(codeOf(() => createCatalog([make('A', -1, { name: 5 })])), 'BAD_PRICE')
  assert.equal(codeOf(() => createCatalog([make('A', 1, { name: 5 })])), 'BAD_PRODUCT')
  assert.throws(() => createCatalog([make('A', 1, { name: 5 })]), (err) => {
    assert.match(err.message, /A/)
    return true
  })
})

test('the duplicate sku is refused before its price or name are looked at', () => {
  assert.equal(codeOf(() => createCatalog([make('A', 1), make('A', -5, { name: 7 })])), 'DUPLICATE_SKU')
})

test('built-in object names work as ordinary skus and are unknown otherwise', () => {
  const names = ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf']
  const empty = createCatalog([])
  for (const name of names) {
    assert.equal(codeOf(() => empty.get(name)), 'UNKNOWN_SKU', name)
  }
  const catalog = createCatalog([make('A', 1)])
  for (const name of names) {
    assert.equal(codeOf(() => catalog.get(name)), 'UNKNOWN_SKU', name)
  }
  const own = createCatalog(names.map((name, i) => make(name, i + 1)))
  names.forEach((name, i) => assert.equal(own.get(name).price, i + 1))
  assert.deepEqual(skus(own.search()), names)
})

test('get refuses non-string skus as UNKNOWN_SKU carrying the sku', () => {
  const catalog = createCatalog([make('1', 1), make('null', 2), make('undefined', 3)])
  for (const bad of [1, null, undefined, true, ['1'], 0, -1, NaN]) {
    assert.equal(codeOf(() => catalog.get(bad)), 'UNKNOWN_SKU', String(bad))
  }
  assert.throws(() => catalog.get(7), (err) => {
    assert.equal(err.sku, 7)
    return true
  })
})

test('search refuses non-object queries with BAD_QUERY', () => {
  const catalog = createCatalog([make('A', 1)])
  for (const bad of [null, 0, 1, NaN, true, false, '', 'A', [], [{}], () => ({}), 10n, Symbol('q')]) {
    assert.equal(codeOf(() => catalog.search(bad)), 'BAD_QUERY', String(typeof bad))
  }
})

test('search refuses a bad text or maxPrice with BAD_QUERY and accepts the good ones', () => {
  const catalog = createCatalog([make('A', 1), make('B', 2)])
  for (const text of [null, 0, 5, NaN, true, false, [], ['a'], {}, () => 'a', 10n, Symbol('t')]) {
    assert.equal(codeOf(() => catalog.search({ text })), 'BAD_QUERY', String(typeof text))
  }
  for (const maxPrice of [null, NaN, '1', '', true, false, [], [1], {}, () => 1, 10n, Symbol('m')]) {
    assert.equal(codeOf(() => catalog.search({ maxPrice })), 'BAD_QUERY', String(typeof maxPrice))
  }
  assert.deepEqual(skus(catalog.search({ maxPrice: 1 })), ['A'])
  assert.deepEqual(skus(catalog.search({ text: 'item' })), ['A', 'B'])
})

test('a refused search leaves the catalog usable and unchanged', () => {
  const catalog = createCatalog([make('A', 1)])
  assert.equal(codeOf(() => catalog.search(null)), 'BAD_QUERY')
  assert.equal(codeOf(() => catalog.search({ text: 5 })), 'BAD_QUERY')
  assert.deepEqual(catalog.search(), [make('A', 1)])
  assert.deepEqual(catalog.get('A'), make('A', 1))
})

test('search treats an undefined category as no filter but matches an undefined product category only then', () => {
  const catalog = createCatalog([make('A', 1, { category: undefined }), make('B', 2, { category: 'x' })])
  assert.deepEqual(skus(catalog.search({ category: undefined })), ['A', 'B'])
  assert.deepEqual(skus(catalog.search({ category: 'x' })), ['B'])
  assert.deepEqual(skus(catalog.search({ category: null })), [])
})

test('search uses the exact maxPrice for fractions just above and below a price', () => {
  const catalog = createCatalog([make('A', 100)])
  assert.equal(catalog.search({ maxPrice: 100 }).length, 1)
  assert.equal(catalog.search({ maxPrice: 99.99999999 }).length, 0)
  assert.equal(catalog.search({ maxPrice: 100.00000001 }).length, 1)
  assert.equal(catalog.search({ maxPrice: -Infinity }).length, 0)
})

test('search ignores unknown query keys', () => {
  const catalog = createCatalog([make('A', 1), make('B', 2)])
  assert.deepEqual(skus(catalog.search({ colour: 'red', limit: 1 })), ['A', 'B'])
})

test('products are stored as shallow copies: extra fields survive, the order of insertion does not matter for get', () => {
  const catalog = createCatalog([make('B', 2, { extra: { deep: 1 } }), make('A', 1)])
  assert.deepEqual(catalog.get('B').extra, { deep: 1 })
  assert.equal(catalog.get('A').price, 1)
  assert.deepEqual(skus(catalog.search()), ['A', 'B'])
})
