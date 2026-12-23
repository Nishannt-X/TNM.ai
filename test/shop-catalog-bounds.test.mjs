import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCatalog } from '../shop/catalog.mjs'

const make = (sku, price, extra = {}) => ({
  sku,
  name: `Item ${sku}`,
  price,
  category: 'misc',
  taxable: true,
  ...extra
})

const skus = (list) => list.map((p) => p.sku)

test('price boundaries: zero and max safe integer are valid', () => {
  const catalog = createCatalog([make('Z', 0), make('M', Number.MAX_SAFE_INTEGER)])
  assert.equal(catalog.get('Z').price, 0)
  assert.equal(catalog.get('M').price, Number.MAX_SAFE_INTEGER)
})

test('price validation rejects every bad kind with BAD_PRICE', () => {
  const bad = [-1, -0.5, 0.5, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, '100', null, undefined, 10n]
  for (const price of bad) {
    assert.throws(() => createCatalog([make('X', price)]), { code: 'BAD_PRICE' }, String(price))
  }
  assert.throws(() => createCatalog([{ sku: 'X', name: 'n' }]), { code: 'BAD_PRICE' })
})

test('sku validation: empty or non-string sku is BAD_PRODUCT', () => {
  for (const sku of ['', undefined, null, 5, {}, ['A']]) {
    assert.throws(() => createCatalog([make('X', 1, { sku })]), { code: 'BAD_PRODUCT' })
  }
  assert.doesNotThrow(() => createCatalog([make(' ', 1)]))
})

test('sku check happens before duplicate and price checks', () => {
  assert.throws(() => createCatalog([make('', -1)]), { code: 'BAD_PRODUCT' })
  assert.throws(() => createCatalog([make('A', 1), make('A', -1)]), { code: 'DUPLICATE_SKU' })
  assert.throws(() => createCatalog([make('A', 1), make('B', -1), make('A', 1)]), { code: 'BAD_PRICE' })
})

test('duplicate sku error names the sku; skus are case-sensitive', () => {
  assert.throws(() => createCatalog([make('A', 1), make('A', 2)]), (err) => {
    assert.equal(err.code, 'DUPLICATE_SKU')
    assert.match(err.message, /A/)
    return true
  })
  const catalog = createCatalog([make('a', 1), make('A', 2)])
  assert.equal(catalog.get('a').price, 1)
  assert.equal(catalog.get('A').price, 2)
})

test('empty catalog is valid', () => {
  const catalog = createCatalog([])
  assert.deepEqual(catalog.search(), [])
  assert.throws(() => catalog.get('A'), { code: 'UNKNOWN_SKU' })
})

test('get returns a full copy, and the catalog is isolated from its input', () => {
  const input = make('A', 100, { name: 'Apple', category: 'food', taxable: false })
  const catalog = createCatalog([input])
  const first = catalog.get('A')
  assert.deepEqual(first, { sku: 'A', name: 'Apple', price: 100, category: 'food', taxable: false })
  assert.notEqual(first, catalog.get('A'))
  first.price = 1
  first.name = 'changed'
  assert.equal(catalog.get('A').price, 100)
  assert.equal(catalog.get('A').name, 'Apple')
  input.price = 7
  input.name = 'mutated'
  assert.equal(catalog.get('A').price, 100)
  assert.equal(catalog.get('A').name, 'Apple')
})

test('get unknown sku throws UNKNOWN_SKU carrying the sku', () => {
  const catalog = createCatalog([make('A', 1)])
  assert.throws(() => catalog.get('B'), (err) => {
    assert.equal(err.code, 'UNKNOWN_SKU')
    assert.equal(err.sku, 'B')
    assert.match(err.message, /B/)
    return true
  })
  assert.throws(() => catalog.get('a'), { code: 'UNKNOWN_SKU' })
  assert.throws(() => catalog.get(undefined), { code: 'UNKNOWN_SKU' })
  assert.throws(() => catalog.get('toString'), { code: 'UNKNOWN_SKU' })
})

test('get returns a product with price zero', () => {
  const catalog = createCatalog([make('Z', 0)])
  assert.equal(catalog.get('Z').sku, 'Z')
})

test('search with no filters returns everything sorted by price then sku', () => {
  const catalog = createCatalog([
    make('d', 300),
    make('c', 100),
    make('a', 200),
    make('b', 100),
    make('e', 200),
    make('Z', 100)
  ])
  const expected = ['Z', 'b', 'c', 'a', 'e', 'd']
  assert.deepEqual(skus(catalog.search()), expected)
  assert.deepEqual(skus(catalog.search({})), expected)
  assert.deepEqual(skus(catalog.search({ text: undefined, category: undefined, maxPrice: undefined })), expected)
})

test('search sorts ascending by price even when sku order disagrees', () => {
  const catalog = createCatalog([make('A', 900), make('B', 100), make('C', 500)])
  assert.deepEqual(skus(catalog.search()), ['B', 'C', 'A'])
})

test('search ties on price are broken by sku in either insertion order', () => {
  const forward = createCatalog([make('a', 5), make('b', 5), make('c', 5)])
  const backward = createCatalog([make('c', 5), make('b', 5), make('a', 5)])
  const shuffled = createCatalog([make('b', 5), make('c', 5), make('a', 5)])
  assert.deepEqual(skus(forward.search()), ['a', 'b', 'c'])
  assert.deepEqual(skus(backward.search()), ['a', 'b', 'c'])
  assert.deepEqual(skus(shuffled.search()), ['a', 'b', 'c'])
})

test('search maxPrice is inclusive: equal, one below and one above', () => {
  const catalog = createCatalog([make('A', 99), make('B', 100), make('C', 101)])
  assert.deepEqual(skus(catalog.search({ maxPrice: 100 })), ['A', 'B'])
  assert.deepEqual(skus(catalog.search({ maxPrice: 99 })), ['A'])
  assert.deepEqual(skus(catalog.search({ maxPrice: 98 })), [])
  assert.deepEqual(skus(catalog.search({ maxPrice: 101 })), ['A', 'B', 'C'])
})

test('search maxPrice of zero is a real limit, not "no limit"', () => {
  const catalog = createCatalog([make('F', 0), make('P', 1)])
  assert.deepEqual(skus(catalog.search({ maxPrice: 0 })), ['F'])
})

test('search text match is case-insensitive in both directions and a substring', () => {
  const catalog = createCatalog([
    make('1', 1, { name: 'Blue Mug' }),
    make('2', 2, { name: 'BIG MUGSHOT' }),
    make('3', 3, { name: 'teapot' })
  ])
  assert.deepEqual(skus(catalog.search({ text: 'mug' })), ['1', '2'])
  assert.deepEqual(skus(catalog.search({ text: 'MUG' })), ['1', '2'])
  assert.deepEqual(skus(catalog.search({ text: 'mUgS' })), ['2'])
  assert.deepEqual(skus(catalog.search({ text: 'TEAPOT' })), ['3'])
  assert.deepEqual(skus(catalog.search({ text: 'e m' })), ['1'])
  assert.deepEqual(skus(catalog.search({ text: 'zzz' })), [])
  assert.deepEqual(skus(catalog.search({ text: '' })), ['1', '2', '3'])
})

test('search text does not match sku or category, only name', () => {
  const catalog = createCatalog([make('mug', 1, { name: 'Cup', category: 'mug' })])
  assert.deepEqual(catalog.search({ text: 'mug' }), [])
})

test('search category is an exact match', () => {
  const catalog = createCatalog([
    make('1', 1, { category: 'food' }),
    make('2', 2, { category: 'Food' }),
    make('3', 3, { category: 'food2' }),
    make('4', 4, { category: undefined })
  ])
  assert.deepEqual(skus(catalog.search({ category: 'food' })), ['1'])
  assert.deepEqual(skus(catalog.search({ category: 'Food' })), ['2'])
  assert.deepEqual(skus(catalog.search({ category: 'none' })), [])
})

test('search combines text, category and maxPrice with AND', () => {
  const catalog = createCatalog([
    make('1', 100, { name: 'Red Mug', category: 'kitchen' }),
    make('2', 200, { name: 'Red Mug', category: 'kitchen' }),
    make('3', 100, { name: 'Red Mug', category: 'home' }),
    make('4', 100, { name: 'Red Plate', category: 'kitchen' })
  ])
  assert.deepEqual(skus(catalog.search({ text: 'mug', category: 'kitchen', maxPrice: 150 })), ['1'])
  assert.deepEqual(skus(catalog.search({ text: 'mug', category: 'kitchen', maxPrice: 200 })), ['1', '2'])
  assert.deepEqual(skus(catalog.search({ text: 'red', category: 'kitchen' })), ['1', '4', '2'])
  assert.deepEqual(skus(catalog.search({ category: 'kitchen', maxPrice: 100 })), ['1', '4'])
  assert.deepEqual(skus(catalog.search({ text: 'mug', maxPrice: 100 })), ['1', '3'])
})

test('search returns copies that cannot alter the catalog', () => {
  const catalog = createCatalog([make('A', 100)])
  const [found] = catalog.search()
  assert.deepEqual(found, { sku: 'A', name: 'Item A', price: 100, category: 'misc', taxable: true })
  found.price = 1
  found.name = 'x'
  assert.equal(catalog.get('A').price, 100)
  assert.equal(catalog.search()[0].price, 100)
  assert.equal(catalog.search()[0].name, 'Item A')
  assert.notEqual(catalog.search()[0], catalog.search()[0])
})

test('search results do not change when the input array is changed later', () => {
  const list = [make('A', 1)]
  const catalog = createCatalog(list)
  list.push(make('B', 2))
  assert.deepEqual(skus(catalog.search()), ['A'])
})
