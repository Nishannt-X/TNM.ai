import { test } from 'node:test'
import assert from 'node:assert/strict'
import { searchOrders } from '../shop/ordersearch.mjs'
import { ShopError } from '../shop/errors.mjs'

const order = (id, patch = {}) => ({
  id,
  status: 'paid',
  total: 1000,
  createdAt: 1000,
  lines: [{ sku: 'A-1', qty: 1 }],
  ...patch
})
const ids = (result) => result.items.map((item) => item.id)

function refusedWith(call, code) {
  assert.throws(call, (error) => {
    assert.ok(error instanceof ShopError, `expected a ShopError, got ${error?.name}: ${error?.message}`)
    assert.equal(error.code, code)
    return true
  })
}

function refused(call) {
  assert.throws(call, (error) => {
    assert.ok(error instanceof ShopError, `expected a ShopError, got ${error?.name}: ${error?.message}`)
    assert.equal(typeof error.code, 'string')
    assert.notEqual(error.code, '')
    return true
  })
}

test('no filters returns every order with the result shape', () => {
  const orders = [order('a'), order('b', { createdAt: 2000 })]
  const result = searchOrders(orders)
  assert.deepEqual(Object.keys(result).sort(), ['items', 'page', 'pages', 'total'])
  assert.deepEqual(ids(result), ['b', 'a'])
  assert.equal(result.page, 1)
  assert.equal(result.pages, 1)
  assert.equal(result.total, 2)
  assert.deepEqual(searchOrders(orders, undefined).total, 2)
})

test('filter: status keeps only exact matches', () => {
  const orders = [order('a'), order('b', { status: 'shipped' }), order('c', { status: 'Paid' })]
  assert.deepEqual(ids(searchOrders(orders, { status: 'paid' })), ['a'])
  assert.deepEqual(ids(searchOrders(orders, { status: 'shipped' })), ['b'])
  assert.deepEqual(searchOrders(orders, { status: 'cancelled' }).items, [])
})

test('filter: a status that is a built-in object name matches nothing', () => {
  const orders = [order('a'), order('b', { status: 'shipped' })]
  for (const name of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
    const result = searchOrders(orders, { status: name })
    assert.deepEqual(result.items, [])
    assert.equal(result.total, 0)
  }
})

test('filter: minTotal and maxTotal are inclusive', () => {
  const orders = [order('a', { total: 99 }), order('b', { total: 100 }), order('c', { total: 101 }), order('d', { total: 200 }), order('e', { total: 201 })]
  assert.deepEqual(ids(searchOrders(orders, { minTotal: 100 })).sort(), ['b', 'c', 'd', 'e'])
  assert.deepEqual(ids(searchOrders(orders, { maxTotal: 200 })).sort(), ['a', 'b', 'c', 'd'])
  assert.deepEqual(ids(searchOrders(orders, { minTotal: 100, maxTotal: 200 })).sort(), ['b', 'c', 'd'])
  assert.deepEqual(ids(searchOrders(orders, { minTotal: 100, maxTotal: 100 })), ['b'])
  assert.deepEqual(searchOrders(orders, { minTotal: 300 }).items, [])
  assert.deepEqual(searchOrders(orders, { minTotal: 200, maxTotal: 100 }).items, [])
})

test('filter: a zero minTotal and a zero maxTotal still apply', () => {
  const orders = [order('a', { total: 0 }), order('b', { total: 1 })]
  assert.deepEqual(ids(searchOrders(orders, { maxTotal: 0 })), ['a'])
  assert.deepEqual(ids(searchOrders(orders, { minTotal: 0 })).sort(), ['a', 'b'])
  assert.deepEqual(ids(searchOrders(orders, { minTotal: 1 })), ['b'])
})

test('filter: from is inclusive and to is exclusive', () => {
  const orders = [order('a', { createdAt: 99 }), order('b', { createdAt: 100 }), order('c', { createdAt: 150 }), order('d', { createdAt: 200 }), order('e', { createdAt: 201 })]
  assert.deepEqual(ids(searchOrders(orders, { from: 100 })), ['e', 'd', 'c', 'b'])
  assert.deepEqual(ids(searchOrders(orders, { to: 200 })), ['c', 'b', 'a'])
  assert.deepEqual(ids(searchOrders(orders, { from: 100, to: 200 })), ['c', 'b'])
  assert.deepEqual(searchOrders(orders, { from: 100, to: 100 }).items, [])
  assert.deepEqual(ids(searchOrders(orders, { from: 0, to: 1 })), [])
})

test('filter: from and to of zero apply', () => {
  const orders = [order('a', { createdAt: 0 }), order('b', { createdAt: 5 })]
  assert.deepEqual(ids(searchOrders(orders, { to: 0 })), [])
  assert.deepEqual(ids(searchOrders(orders, { from: 0, to: 1 })), ['a'])
  assert.deepEqual(ids(searchOrders(orders, { from: 1 })), ['b'])
})

test('text: matches the order id ignoring case, as a part of the id', () => {
  const orders = [order('ORD-100', { lines: [] }), order('ord-200', { lines: [] }), order('x-300', { lines: [] })]
  assert.deepEqual(ids(searchOrders(orders, { text: 'ord' })), ['ORD-100', 'ord-200'])
  assert.deepEqual(ids(searchOrders(orders, { text: 'ORD-2' })), ['ord-200'])
  assert.deepEqual(ids(searchOrders(orders, { text: '300' })), ['x-300'])
  assert.deepEqual(searchOrders(orders, { text: 'nothing' }).items, [])
})

test('text: matches any line sku ignoring case', () => {
  const orders = [
    order('a', { lines: [{ sku: 'APPLE', qty: 1 }, { sku: 'Pear', qty: 2 }] }),
    order('b', { lines: [{ sku: 'plum', qty: 1 }] }),
    order('c', { lines: [] })
  ]
  assert.deepEqual(ids(searchOrders(orders, { text: 'pear' })), ['a'])
  assert.deepEqual(ids(searchOrders(orders, { text: 'APPLE' })), ['a'])
  assert.deepEqual(ids(searchOrders(orders, { text: 'PLU' })), ['b'])
  assert.deepEqual(searchOrders(orders, { text: 'kiwi' }).items, [])
})

test('text: an empty text matches every order, even without lines', () => {
  const orders = [order('a', { lines: [] }), order('b')]
  assert.equal(searchOrders(orders, { text: '' }).total, 2)
})

test('combined: every filter must hold at once', () => {
  const orders = [
    order('o1', { status: 'paid', total: 500, createdAt: 100, lines: [{ sku: 'TEA', qty: 1 }] }),
    order('o2', { status: 'paid', total: 500, createdAt: 100, lines: [{ sku: 'JAM', qty: 1 }] }),
    order('o3', { status: 'shipped', total: 500, createdAt: 100, lines: [{ sku: 'TEA', qty: 1 }] }),
    order('o4', { status: 'paid', total: 499, createdAt: 100, lines: [{ sku: 'TEA', qty: 1 }] }),
    order('o5', { status: 'paid', total: 501, createdAt: 100, lines: [{ sku: 'TEA', qty: 1 }] }),
    order('o6', { status: 'paid', total: 500, createdAt: 99, lines: [{ sku: 'TEA', qty: 1 }] }),
    order('o7', { status: 'paid', total: 500, createdAt: 101, lines: [{ sku: 'TEA', qty: 1 }] }),
    order('o8', { status: 'paid', total: 500, createdAt: 100, lines: [{ sku: 'tea', qty: 1 }] })
  ]
  const all = { status: 'paid', minTotal: 500, maxTotal: 500, from: 100, to: 101, text: 'TEA' }
  assert.deepEqual(ids(searchOrders(orders, all)), ['o1', 'o8'])
  for (const key of Object.keys(all)) {
    const { [key]: removed, ...rest } = all
    assert.notDeepEqual(ids(searchOrders(orders, rest)), ['o1', 'o8'], `dropping ${key} must widen the result`)
  }
})

test('order: newest first, then by id', () => {
  const orders = [order('b', { createdAt: 10 }), order('a', { createdAt: 10 }), order('z', { createdAt: 20 }), order('c', { createdAt: 5 }), order('B', { createdAt: 10 })]
  assert.deepEqual(ids(searchOrders(orders)), ['z', 'B', 'a', 'b', 'c'])
})

test('order: ids break ties the same way whatever the input order', () => {
  const orders = ['d', 'a', 'c', 'b', 'e'].map((id) => order(id))
  assert.deepEqual(ids(searchOrders(orders)), ['a', 'b', 'c', 'd', 'e'])
  assert.deepEqual(ids(searchOrders([...orders].reverse())), ['a', 'b', 'c', 'd', 'e'])
})

test('order: a large createdAt gap sorts correctly', () => {
  const orders = [order('a', { createdAt: -5 }), order('b', { createdAt: 1e15 }), order('c', { createdAt: 0 })]
  assert.deepEqual(ids(searchOrders(orders)), ['b', 'c', 'a'])
})

test('paging: pageSize defaults to 20', () => {
  const orders = Array.from({ length: 45 }, (_, i) => order(`o${String(i).padStart(2, '0')}`, { createdAt: i }))
  const first = searchOrders(orders)
  assert.equal(first.items.length, 20)
  assert.equal(first.pages, 3)
  assert.equal(first.total, 45)
  assert.equal(first.page, 1)
  assert.equal(first.items[0].id, 'o44')
  const last = searchOrders(orders, { page: 3 })
  assert.equal(last.items.length, 5)
  assert.equal(last.items[4].id, 'o00')
})

test('paging: pages are consecutive slices that cover every order once', () => {
  const orders = Array.from({ length: 7 }, (_, i) => order(`o${i}`, { createdAt: i }))
  const seen = []
  for (let page = 1; page <= 3; page++) {
    const result = searchOrders(orders, { page, pageSize: 3 })
    assert.equal(result.page, page)
    assert.equal(result.pages, 3)
    assert.equal(result.total, 7)
    seen.push(ids(result))
  }
  assert.deepEqual(seen, [['o6', 'o5', 'o4'], ['o3', 'o2', 'o1'], ['o0']])
})

test('paging: pages rounds up and an exact multiple adds no extra page', () => {
  const orders = Array.from({ length: 6 }, (_, i) => order(`o${i}`, { createdAt: i }))
  assert.equal(searchOrders(orders, { pageSize: 3 }).pages, 2)
  assert.equal(searchOrders(orders, { pageSize: 2 }).pages, 3)
  assert.equal(searchOrders(orders, { pageSize: 4 }).pages, 2)
  assert.equal(searchOrders(orders, { pageSize: 6 }).pages, 1)
  assert.equal(searchOrders(orders, { pageSize: 5 }).pages, 2)
})

test('paging: total and pages count the filtered orders, not the input', () => {
  const orders = [order('a'), order('b', { status: 'shipped' }), order('c', { status: 'shipped' })]
  const result = searchOrders(orders, { status: 'shipped', pageSize: 1 })
  assert.equal(result.total, 2)
  assert.equal(result.pages, 2)
  assert.equal(result.items.length, 1)
})

test('paging: pageSize 1 and pageSize 100 are accepted', () => {
  const orders = Array.from({ length: 150 }, (_, i) => order(`o${String(i).padStart(3, '0')}`, { createdAt: i }))
  assert.equal(searchOrders(orders, { pageSize: 1 }).items.length, 1)
  assert.equal(searchOrders(orders, { pageSize: 1 }).pages, 150)
  const big = searchOrders(orders, { pageSize: 100 })
  assert.equal(big.items.length, 100)
  assert.equal(big.pages, 2)
  assert.equal(searchOrders(orders, { pageSize: 100, page: 2 }).items.length, 50)
})

test('paging: a bad page or pageSize throws BAD_PAGE', () => {
  const orders = [order('a')]
  for (const page of [0, -1, 1.5, NaN, Infinity, '1', null, true, {}, [], 2 ** 53]) {
    refusedWith(() => searchOrders(orders, { page }), 'BAD_PAGE')
  }
  for (const pageSize of [0, -1, 101, 1000, 1.5, NaN, Infinity, '10', null, false, {}, []]) {
    refusedWith(() => searchOrders(orders, { pageSize }), 'BAD_PAGE')
  }
})

test('paging: a bad page is refused even when no order matches', () => {
  refusedWith(() => searchOrders([], { page: 0 }), 'BAD_PAGE')
  refusedWith(() => searchOrders([], { pageSize: 101 }), 'BAD_PAGE')
})

test('paging: a page past the end returns no items but keeps the counts', () => {
  const orders = [order('a'), order('b'), order('c')]
  const result = searchOrders(orders, { page: 3, pageSize: 2 })
  assert.deepEqual(result.items, [])
  assert.equal(result.page, 3)
  assert.equal(result.pages, 2)
  assert.equal(result.total, 3)
  assert.deepEqual(searchOrders(orders, { page: 2, pageSize: 3 }).items, [])
  assert.deepEqual(searchOrders(orders, { page: Number.MAX_SAFE_INTEGER }).items, [])
  assert.equal(searchOrders(orders, { page: 2, pageSize: 2 }).items.length, 1)
})

test('paging: no matching orders gives an empty first page', () => {
  const result = searchOrders([], {})
  assert.deepEqual(result, { items: [], page: 1, pages: 0, total: 0 })
  assert.deepEqual(searchOrders([order('a')], { status: 'nope' }), { items: [], page: 1, pages: 0, total: 0 })
  assert.deepEqual(searchOrders([], { page: 4 }).items, [])
})

test('input is not mutated and items are the given orders', () => {
  const orders = [order('b', { createdAt: 1 }), order('a', { createdAt: 2 })]
  const copy = structuredClone(orders)
  const result = searchOrders(orders, { status: 'paid' })
  assert.deepEqual(orders, copy)
  assert.equal(result.items[0], orders[1])
})

test('bad input: orders must be a list of usable orders', () => {
  for (const bad of [undefined, null, 'abc', 5, {}]) refused(() => searchOrders(bad))
  refused(() => searchOrders([null]))
  refused(() => searchOrders([undefined]))
  refused(() => searchOrders(new Array(1)))
  refused(() => searchOrders(['x']))
  refused(() => searchOrders([[]]))
  refused(() => searchOrders([order('a', { id: undefined })]))
  refused(() => searchOrders([order('a', { id: 5 })]))
  refused(() => searchOrders([order('a', { status: null })]))
  refused(() => searchOrders([order('a', { total: 1.5 })]))
  refused(() => searchOrders([order('a', { total: NaN })]))
  refused(() => searchOrders([order('a', { total: '5' })]))
  refused(() => searchOrders([order('a', { createdAt: NaN })]))
  refused(() => searchOrders([order('a', { createdAt: '5' })]))
  refused(() => searchOrders([order('a', { lines: null })]))
  refused(() => searchOrders([order('a', { lines: undefined })]))
  refused(() => searchOrders([order('a', { lines: [null] })]))
  refused(() => searchOrders([order('a', { lines: [{ qty: 1 }] })]))
  refused(() => searchOrders([order('a', { lines: [{ sku: 7 }] })]))
})

test('bad input: options and filters must be usable', () => {
  const orders = [order('a')]
  for (const bad of [null, 'abc', 5, [], true]) refused(() => searchOrders(orders, bad))
  for (const status of [null, 5, {}, []]) refused(() => searchOrders(orders, { status }))
  for (const key of ['minTotal', 'maxTotal', 'from', 'to']) {
    for (const value of [null, NaN, Infinity, -Infinity, '5', {}, true]) {
      refused(() => searchOrders(orders, { [key]: value }))
    }
  }
  for (const text of [null, 5, {}, []]) refused(() => searchOrders(orders, { text }))
})
