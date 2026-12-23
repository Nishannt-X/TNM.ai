import { test } from 'node:test'
import assert from 'node:assert/strict'
import { unitPrice, lineTotal } from '../shop/pricebreaks.mjs'
import { ShopError } from '../shop/errors.mjs'

const product = {
  sku: 'A',
  price: 100,
  breaks: [
    { minQty: 10, price: 80 },
    { minQty: 5, price: 90 },
    { minQty: 20, price: 70 }
  ]
}

function refused(fn, code) {
  assert.throws(fn, (err) => err instanceof ShopError && err.code === code)
}

test('unitPrice uses breaks given in any order', () => {
  assert.equal(unitPrice(product, 5), 90)
  assert.equal(unitPrice(product, 10), 80)
  assert.equal(unitPrice(product, 20), 70)
  const reversed = { ...product, breaks: [...product.breaks].reverse() }
  for (const qty of [1, 4, 5, 9, 10, 19, 20, 50]) {
    assert.equal(unitPrice(reversed, qty), unitPrice(product, qty))
  }
})

test('best break with minQty <= qty wins: equal, one below, one above', () => {
  assert.equal(unitPrice(product, 4), 100)
  assert.equal(unitPrice(product, 5), 90)
  assert.equal(unitPrice(product, 6), 90)
  assert.equal(unitPrice(product, 9), 90)
  assert.equal(unitPrice(product, 10), 80)
  assert.equal(unitPrice(product, 11), 80)
  assert.equal(unitPrice(product, 19), 80)
  assert.equal(unitPrice(product, 20), 70)
  assert.equal(unitPrice(product, 21), 70)
})

test('best break is the cheapest reached, even when a higher minQty is dearer', () => {
  const odd = { price: 100, breaks: [{ minQty: 2, price: 50 }, { minQty: 5, price: 60 }] }
  assert.equal(unitPrice(odd, 5), 50)
  assert.equal(unitPrice(odd, 1), 100)
})

test('without breaks the normal price applies', () => {
  assert.equal(unitPrice({ price: 250 }, 1), 250)
  assert.equal(unitPrice({ price: 250 }, 99), 250)
  assert.equal(unitPrice({ price: 250, breaks: [] }, 7), 250)
  assert.equal(unitPrice({ price: 0 }, 3), 0)
})

test('a break that is dearer than the normal price is ignored', () => {
  const dear = { price: 100, breaks: [{ minQty: 2, price: 101 }, { minQty: 3, price: 150 }] }
  assert.equal(unitPrice(dear, 2), 100)
  assert.equal(unitPrice(dear, 3), 100)
  const mixed = { price: 100, breaks: [{ minQty: 2, price: 101 }, { minQty: 4, price: 99 }] }
  assert.equal(unitPrice(mixed, 3), 100)
  assert.equal(unitPrice(mixed, 4), 99)
  const same = { price: 100, breaks: [{ minQty: 2, price: 100 }] }
  assert.equal(unitPrice(same, 2), 100)
})

test('free break and repeated minQty pick the cheapest', () => {
  assert.equal(unitPrice({ price: 100, breaks: [{ minQty: 3, price: 0 }] }, 3), 0)
  const twice = { price: 100, breaks: [{ minQty: 3, price: 90 }, { minQty: 3, price: 80 }] }
  assert.equal(unitPrice(twice, 3), 80)
})

test('lineTotal is unitPrice times qty', () => {
  assert.equal(lineTotal(product, 1), 100)
  assert.equal(lineTotal(product, 4), 400)
  assert.equal(lineTotal(product, 5), 450)
  assert.equal(lineTotal(product, 10), 800)
  assert.equal(lineTotal(product, 20), 1400)
  assert.equal(lineTotal({ price: 33 }, 3), 99)
  assert.equal(lineTotal({ price: 0 }, 3), 0)
})

test('lineTotal is exact for large amounts or refused', () => {
  const big = { price: Math.floor(Number.MAX_SAFE_INTEGER / 3) }
  assert.equal(lineTotal(big, 3), big.price * 3)
  refused(() => lineTotal({ price: Number.MAX_SAFE_INTEGER }, 2), 'BAD_AMOUNT')
  assert.equal(lineTotal({ price: Number.MAX_SAFE_INTEGER }, 1), Number.MAX_SAFE_INTEGER)
})

test('unitPrice and lineTotal do not change their arguments', () => {
  const copy = structuredClone(product)
  unitPrice(product, 10)
  lineTotal(product, 10)
  assert.deepEqual(product, copy)
})

test('bad product is refused with a coded ShopError', () => {
  for (const bad of [undefined, null, 'A', 5, [], true]) {
    refused(() => unitPrice(bad, 1), 'BAD_PRODUCT')
    refused(() => lineTotal(bad, 1), 'BAD_PRODUCT')
  }
})

test('bad product price is refused', () => {
  for (const price of [undefined, null, '100', -1, 1.5, NaN, Infinity, 2 ** 53, 10n]) {
    refused(() => unitPrice({ price }, 1), 'BAD_PRICE')
    refused(() => lineTotal({ price }, 1), 'BAD_PRICE')
  }
})

test('bad qty is refused', () => {
  for (const qty of [undefined, null, '2', 0, -1, 1.5, NaN, Infinity, 2n, 2 ** 53]) {
    refused(() => unitPrice(product, qty), 'BAD_QTY')
    refused(() => lineTotal(product, qty), 'BAD_QTY')
  }
})

test('bad breaks are refused', () => {
  const bads = [
    null,
    'x',
    {},
    5,
    [null],
    [5],
    ['x'],
    [[]],
    [{}],
    [{ minQty: 2 }],
    [{ price: 50 }],
    [{ minQty: 0, price: 50 }],
    [{ minQty: -1, price: 50 }],
    [{ minQty: 1.5, price: 50 }],
    [{ minQty: '2', price: 50 }],
    [{ minQty: NaN, price: 50 }],
    [{ minQty: 2, price: -1 }],
    [{ minQty: 2, price: 1.5 }],
    [{ minQty: 2, price: '50' }],
    [{ minQty: 2, price: NaN }],
    [{ minQty: 2, price: null }],
    [{ minQty: 2, price: 50 }, null]
  ]
  for (const breaks of bads) {
    refused(() => unitPrice({ price: 100, breaks }, 1), 'BAD_BREAKS')
    refused(() => lineTotal({ price: 100, breaks }, 1), 'BAD_BREAKS')
  }
})

test('a minQty of 1 break applies to every quantity', () => {
  const p = { price: 100, breaks: [{ minQty: 1, price: 95 }] }
  assert.equal(unitPrice(p, 1), 95)
  assert.equal(lineTotal(p, 2), 190)
})
