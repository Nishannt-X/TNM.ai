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

test('errors are ShopErrors and name the offending sku', () => {
  assert.throws(() => createCatalog([make('X1', -1)]), (err) => {
    assert.ok(err instanceof ShopError)
    assert.equal(err.code, 'BAD_PRICE')
    assert.match(err.message, /X1/)
    return true
  })
  assert.throws(() => createCatalog([make('', 1)]), (err) => {
    assert.ok(err instanceof ShopError)
    assert.equal(err.code, 'BAD_PRODUCT')
    return true
  })
  assert.throws(() => createCatalog([make('D', 1), make('D', 1)]), (err) => {
    assert.ok(err instanceof ShopError)
    assert.equal(err.code, 'DUPLICATE_SKU')
    assert.match(err.message, /D/)
    return true
  })
  assert.throws(() => createCatalog([make('A', 1)]).get('Q9'), (err) => {
    assert.ok(err instanceof ShopError)
    assert.equal(err.code, 'UNKNOWN_SKU')
    assert.equal(err.sku, 'Q9')
    assert.match(err.message, /Q9/)
    return true
  })
})

test('a rejected list builds nothing: the first bad product decides the error', () => {
  assert.throws(() => createCatalog([make('A', 1.5), make('A', 1)]), { code: 'BAD_PRICE' })
  assert.throws(() => createCatalog([make('A', 1), make('A', 1.5)]), { code: 'DUPLICATE_SKU' })
})

test('get and search keep every field of the product, including extras and falsy values', () => {
  const product = { sku: 'A', name: 'Apple', price: 0, category: 'food', taxable: false, note: 'fresh' }
  const catalog = createCatalog([product])
  assert.deepEqual(catalog.get('A'), product)
  assert.deepEqual(catalog.search(), [product])
  assert.deepEqual(catalog.search({ maxPrice: 0 }), [product])
})

test('maxPrice accepts fractions and infinity; negative limits match nothing', () => {
  const catalog = createCatalog([make('A', 0), make('B', 100), make('C', 101)])
  assert.deepEqual(skus(catalog.search({ maxPrice: 100.5 })), ['A', 'B'])
  assert.deepEqual(skus(catalog.search({ maxPrice: 100.999 })), ['A', 'B'])
  assert.deepEqual(skus(catalog.search({ maxPrice: Infinity })), ['A', 'B', 'C'])
  assert.deepEqual(skus(catalog.search({ maxPrice: -1 })), [])
  assert.deepEqual(skus(catalog.search({ maxPrice: Number.MAX_SAFE_INTEGER })), ['A', 'B', 'C'])
})

test('search sorts exactly across the whole safe integer range', () => {
  const max = Number.MAX_SAFE_INTEGER
  const catalog = createCatalog([make('c', max), make('a', max - 1), make('b', max), make('z', 0), make('y', 1)])
  assert.deepEqual(skus(catalog.search()), ['z', 'y', 'a', 'b', 'c'])
  assert.deepEqual(skus(catalog.search({ maxPrice: max - 1 })), ['z', 'y', 'a'])
})

test('search sorts price first, then sku by plain code-unit order', () => {
  const catalog = createCatalog([
    make('b1', 7),
    make('B2', 7),
    make('a', 7),
    make('10', 7),
    make('9', 7),
    make('cheap', 6)
  ])
  assert.deepEqual(skus(catalog.search()), ['cheap', '10', '9', 'B2', 'a', 'b1'])
})

test('search sort applies after every filter and is repeatable', () => {
  const catalog = createCatalog([
    make('3', 30, { name: 'Tea Pot' }),
    make('1', 10, { name: 'tea cup' }),
    make('2', 10, { name: 'Coffee' }),
    make('0', 10, { name: 'TEA SPOON' })
  ])
  const first = catalog.search({ text: 'TEA' })
  assert.deepEqual(skus(first), ['0', '1', '3'])
  first.reverse()
  assert.deepEqual(skus(catalog.search({ text: 'TEA' })), ['0', '1', '3'])
  assert.deepEqual(skus(catalog.search()), ['0', '1', '2', '3'])
})

test('search text matches non-ASCII names case-insensitively and does not trim', () => {
  const catalog = createCatalog([make('1', 1, { name: 'Café Crème' }), make('2', 2, { name: 'Blue Mug' })])
  assert.deepEqual(skus(catalog.search({ text: 'CAFÉ' })), ['1'])
  assert.deepEqual(skus(catalog.search({ text: 'crème' })), ['1'])
  assert.deepEqual(skus(catalog.search({ text: 'mug ' })), [])
  assert.deepEqual(skus(catalog.search({ text: ' mug' })), ['2'])
  assert.deepEqual(skus(catalog.search({ text: 'blue mug' })), ['2'])
  assert.deepEqual(skus(catalog.search({ text: 'blue  mug' })), [])
})

test('search category filter ignores text and price, and an empty category is a real value', () => {
  const catalog = createCatalog([make('1', 1, { category: '' }), make('2', 2, { category: 'x' })])
  assert.deepEqual(skus(catalog.search({ category: '' })), ['1'])
  assert.deepEqual(skus(catalog.search({ category: 'x', text: '', maxPrice: 2 })), ['2'])
  assert.deepEqual(skus(catalog.search({ category: 'x', maxPrice: 1 })), [])
})

test('independent catalogs do not share products', () => {
  const one = createCatalog([make('A', 1)])
  const two = createCatalog([make('B', 2)])
  assert.throws(() => one.get('B'), { code: 'UNKNOWN_SKU' })
  assert.throws(() => two.get('A'), { code: 'UNKNOWN_SKU' })
  assert.deepEqual(skus(one.search()), ['A'])
  assert.deepEqual(skus(two.search()), ['B'])
})
