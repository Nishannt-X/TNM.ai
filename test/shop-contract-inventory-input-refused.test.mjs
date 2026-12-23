import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ShopError } from '../shop/errors.mjs'
import { createInventory } from '../shop/inventory.mjs'

// Rule: the stock book never takes a value it cannot use. A missing, null, text,
// NaN, infinite or otherwise wrong sku, reservation id, time, ttl, item list,
// item line, or count is refused with a ShopError that has a code. It must never
// crash with a raw JavaScript error, and it must never quietly hold, release or
// add stock using the bad value. A refused call leaves the stock as it was.

const NOW = 1000

function label(value) {
  if (typeof value === 'symbol') return 'a symbol'
  if (typeof value === 'bigint') return `the bigint ${value}n`
  if (typeof value === 'function') return 'a function'
  if (typeof value === 'string') return `the string "${value}"`
  if (Array.isArray(value)) return `the array ${JSON.stringify(value)}`
  if (typeof value === 'object' && value !== null) return `the object ${JSON.stringify(value)}`
  return String(value)
}

// Reports how fn ended: 'returned', 'shop-error:<code>' or 'raw:<name>'.
function outcome(fn) {
  try {
    fn()
  } catch (error) {
    if (error instanceof ShopError && typeof error.code === 'string' && error.code !== '') {
      return `shop-error:${error.code}`
    }
    return `raw:${error?.name ?? typeof error}`
  }
  return 'returned'
}

function assertRefused(fn, what) {
  const result = outcome(fn)
  assert.ok(
    result.startsWith('shop-error:'),
    `${what} must be refused with a ShopError that has a code, got ${result}`
  )
}

function fresh() {
  return createInventory({ A: 5, B: 2 })
}

function snapshot(inventory, now = NOW) {
  return { A: inventory.available('A', now), B: inventory.available('B', now), U: inventory.available('U', now) }
}

const NOT_A_STRING = [undefined, null, 0, 1, NaN, Infinity, -1, true, false, [], ['A'], {}, { toString: () => 'A' }, () => 'A', Symbol('s'), 10n]
const BAD_TIMES = [undefined, null, NaN, Infinity, -Infinity, '5', '', 'abc', true, false, [], [5], {}, () => 5, Symbol('t'), 10n]
const BAD_TTLS = [null, NaN, Infinity, -Infinity, -5, -1, '5', '', 'abc', true, false, [], [5], {}, () => 5, Symbol('t'), 10n]
const BAD_COUNTS = [undefined, null, NaN, Infinity, -Infinity, -1, 1.5, 2 ** 53, '1', '', 'abc', true, [], [1], {}, () => 1, Symbol('c'), 10n]
const BAD_ITEM_LISTS = [undefined, null, 0, 1, NaN, 'A', 'abc', true, false, {}, { length: 1, 0: { sku: 'A', qty: 1 } }, () => [], Symbol('i'), 10n]
const BAD_LINES = [
  null,
  undefined,
  0,
  1,
  'A',
  true,
  [],
  () => 1,
  {},
  { qty: 1 },
  { sku: undefined, qty: 1 },
  { sku: null, qty: 1 },
  { sku: 1, qty: 1 },
  { sku: ['A'], qty: 1 },
  { sku: 'A' },
  { sku: 'A', qty: undefined },
  { sku: 'A', qty: null },
  { sku: 'A', qty: NaN },
  { sku: 'A', qty: Infinity },
  { sku: 'A', qty: 0 },
  { sku: 'A', qty: -1 },
  { sku: 'A', qty: 1.5 },
  { sku: 'A', qty: '1' },
  { sku: 'A', qty: true },
  { sku: 'A', qty: [1] }
]

test('rule: reserve refuses a missing or unusable now, and a refused reserve holds no stock', () => {
  for (const now of BAD_TIMES) {
    const inventory = fresh()
    assertRefused(() => inventory.reserve('u', [{ sku: 'A', qty: 1 }], now), `reserve('u', items, ${label(now)}) with now = ${label(now)}`)
    assertRefused(() => inventory.reserve('u', [{ sku: 'A', qty: 1 }], now, 100), `reserve('u', items, ${label(now)}, 100) with now = ${label(now)}`)
    assert.deepEqual(snapshot(inventory), { A: 5, B: 2, U: 0 }, `a refused reserve with now = ${label(now)} must leave stock untouched`)
    assert.equal(outcome(() => inventory.commit('u', NOW)), 'shop-error:RESERVATION_GONE', `a refused reserve with now = ${label(now)} must not leave a reservation behind`)
  }
})

test('rule: reserve refuses a missing-or-unusable ttlMs (a given ttl of null, NaN, text, infinite or not above zero)', () => {
  for (const ttlMs of BAD_TTLS) {
    const inventory = fresh()
    assertRefused(() => inventory.reserve('u', [{ sku: 'A', qty: 1 }], NOW, ttlMs), `reserve('u', items, ${NOW}, ${label(ttlMs)}) with ttlMs = ${label(ttlMs)}`)
    assert.deepEqual(snapshot(inventory), { A: 5, B: 2, U: 0 }, `a refused reserve with ttlMs = ${label(ttlMs)} must leave stock untouched`)
  }
})

test('rule: a reserve that is accepted really holds the stock until it expires', () => {
  for (const [now, ttlMs] of [[0, 1], [0, 100], [NOW, 900000], [123456789, 5000], [-50, 100], [1.5, 2.25]]) {
    const inventory = fresh()
    inventory.reserve('ok', [{ sku: 'A', qty: 2 }], now, ttlMs)
    assert.equal(inventory.available('A', now), 3, `reserve at now=${now} ttl=${ttlMs} must hold 2 of A right away`)
    assert.equal(inventory.available('A', now + ttlMs / 2), 3, `reserve at now=${now} ttl=${ttlMs} must still hold stock halfway through`)
    assert.equal(inventory.available('A', now + ttlMs), 5, `reserve at now=${now} ttl=${ttlMs} must be gone exactly at expiry`)
  }
  const inventory = fresh()
  inventory.reserve('default', [{ sku: 'A', qty: 1 }], NOW)
  assert.equal(inventory.available('A', NOW), 4, 'reserve without a ttl uses the default and still holds stock')
})

test('rule: reserve refuses a missing, null or wrong-type item list with a ShopError, never a raw TypeError', () => {
  for (const items of BAD_ITEM_LISTS) {
    const inventory = fresh()
    assertRefused(() => inventory.reserve('r', items, NOW), `reserve('r', ${label(items)}, now) with items = ${label(items)}`)
    assertRefused(() => inventory.reserve('r', items, NOW, 100), `reserve('r', ${label(items)}, now, 100) with items = ${label(items)}`)
    assert.deepEqual(snapshot(inventory), { A: 5, B: 2, U: 0 }, `a refused reserve with items = ${label(items)} must leave stock untouched`)
  }
})

test('rule: reserve refuses any bad item line with a ShopError, and holds nothing from the good lines beside it', () => {
  for (const line of BAD_LINES) {
    for (const items of [[line], [{ sku: 'A', qty: 1 }, line], [line, { sku: 'B', qty: 1 }]]) {
      const inventory = fresh()
      const what = `reserve('r', items containing the line ${label(line)}, now)`
      assertRefused(() => inventory.reserve('r', items, NOW), what)
      assert.deepEqual(snapshot(inventory), { A: 5, B: 2, U: 0 }, `${what} is all or nothing, so no stock may be held`)
      assert.equal(outcome(() => inventory.commit('r', NOW)), 'shop-error:RESERVATION_GONE', `${what} must not leave a reservation behind`)
    }
  }
})

test('rule: every function that takes a sku refuses a missing or non-string sku and never uses it as a name', () => {
  for (const sku of NOT_A_STRING) {
    const inventory = fresh()
    assertRefused(() => inventory.available(sku, NOW), `available(${label(sku)}, now)`)
    assertRefused(() => inventory.restock(sku, 2), `restock(${label(sku)}, 2)`)
    assertRefused(() => inventory.reserve('p', [{ sku, qty: 1 }], NOW, 100), `reserve('p', [{ sku: ${label(sku)}, qty: 1 }], now, 100)`)
    assertRefused(() => inventory.reserve('p', [{ sku: 'A', qty: 1 }, { sku, qty: 1 }], NOW), `reserve with a second line whose sku is ${label(sku)}`)
    assert.deepEqual(snapshot(inventory), { A: 5, B: 2, U: 0 }, `a refused sku ${label(sku)} must not add or hold any stock`)
    assert.equal(outcome(() => inventory.commit('p', NOW)), 'shop-error:RESERVATION_GONE', `a refused sku ${label(sku)} must not leave a reservation behind`)
  }
})

test('rule: every function that takes a reservation id refuses a missing or non-string id', () => {
  for (const id of NOT_A_STRING) {
    const inventory = fresh()
    assertRefused(() => inventory.reserve(id, [{ sku: 'A', qty: 1 }], NOW), `reserve(${label(id)}, items, now)`)
    assertRefused(() => inventory.commit(id, NOW), `commit(${label(id)}, now)`)
    assertRefused(() => inventory.release(id), `release(${label(id)})`)
    assert.deepEqual(snapshot(inventory), { A: 5, B: 2, U: 0 }, `a refused id ${label(id)} must not hold any stock`)
  }
})

test('rule: commit refuses a missing or unusable now and keeps the reservation intact', () => {
  for (const now of BAD_TIMES) {
    const inventory = fresh()
    inventory.reserve('c', [{ sku: 'A', qty: 2 }], NOW, 1000)
    assertRefused(() => inventory.commit('c', now), `commit('c', ${label(now)}) with now = ${label(now)}`)
    assert.equal(inventory.available('A', NOW), 3, `a refused commit with now = ${label(now)} must keep the reservation holding stock`)
    inventory.commit('c', NOW + 1)
    assert.equal(inventory.available('A', NOW + 5000), 3, `after a good commit the 2 units of A are gone for good (earlier bad now = ${label(now)})`)
  }
})

test('rule: available refuses a missing or unusable now', () => {
  for (const now of BAD_TIMES) {
    assertRefused(() => fresh().available('A', now), `available('A', ${label(now)}) with now = ${label(now)}`)
  }
})

test('rule: restock refuses a missing or unusable count and leaves the stock as it was', () => {
  for (const count of BAD_COUNTS) {
    const inventory = fresh()
    assertRefused(() => inventory.restock('A', count), `restock('A', ${label(count)}) with count = ${label(count)}`)
    assertRefused(() => inventory.restock('NEW', count), `restock('NEW', ${label(count)}) with count = ${label(count)}`)
    assert.deepEqual(snapshot(inventory), { A: 5, B: 2, U: 0 }, `a refused restock count ${label(count)} must not change stock`)
    assert.equal(inventory.available('NEW', NOW), 0, `a refused restock count ${label(count)} must not create the sku`)
  }
})

test('rule: a good restock still adds stock', () => {
  const inventory = fresh()
  inventory.restock('A', 3)
  inventory.restock('NEW', 4)
  assert.equal(inventory.available('A', NOW), 8, 'restock(A, 3) must add to the existing stock')
  assert.equal(inventory.available('NEW', NOW), 4, 'restock of a new sku must create it')
})

test('rule: createInventory refuses a starting stock that is not an object of good counts', () => {
  for (const initial of [null, 0, 1, NaN, 'A', 'abc', true, false, [], [1], ['A'], () => ({}), Symbol('s'), 10n]) {
    assertRefused(() => createInventory(initial), `createInventory(${label(initial)})`)
  }
  for (const count of BAD_COUNTS) {
    assertRefused(() => createInventory({ A: count }), `createInventory({ A: ${label(count)} })`)
  }
  assert.equal(createInventory().available('A', NOW), 0, 'createInventory() with nothing starts empty')
})
