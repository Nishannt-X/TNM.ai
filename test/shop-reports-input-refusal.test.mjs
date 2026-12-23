import { test } from 'node:test'
import assert from 'node:assert/strict'
import { salesReport, toCsv } from '../shop/reports.mjs'
import { ShopError } from '../shop/errors.mjs'

function refused(call) {
  assert.throws(call, (error) => {
    assert.ok(error instanceof ShopError, `expected a ShopError, got ${error?.name}: ${error?.message}`)
    assert.equal(typeof error.code, 'string')
    assert.notEqual(error.code, '')
    return true
  })
}

const good = { id: 'a', status: 'paid', createdAt: 1, total: 1, lines: [], refunds: [] }
const withOrder = (patch) => ({ ...good, ...patch })

test('salesReport and toCsv refuse a null, missing or wrong-type orders argument', () => {
  refused(() => salesReport(null))
  refused(() => salesReport())
  refused(() => salesReport('abc'))
  refused(() => salesReport({}))
  refused(() => toCsv(null))
  refused(() => toCsv())
  refused(() => toCsv('abc'))
})

test('salesReport and toCsv refuse bad entries, bad lines and refunds, bad options, bad totals and dates', () => {
  refused(() => salesReport([null]))
  refused(() => salesReport([undefined]))
  refused(() => salesReport(new Array(1)))
  refused(() => salesReport([{ status: 'paid', createdAt: 1, total: 1, lines: null }]))
  refused(() => salesReport([{ status: 'paid', createdAt: 1, total: 1 }]))
  refused(() => salesReport([{ status: 'paid', createdAt: 1, total: 1, lines: [], refunds: 'x' }]))
  refused(() => salesReport([{ status: 'paid', createdAt: 1, total: 1, lines: [], refunds: [null] }]))
  refused(() => salesReport([{ status: 'paid', createdAt: 1, total: 1, lines: [null] }]))
  refused(() => salesReport([], null))
  refused(() => salesReport([], 'x'))
  refused(() => salesReport([{ status: 'paid', createdAt: 1, total: 1.5, lines: [] }]))
  refused(() => salesReport([{ status: 'paid', createdAt: 1, total: NaN, lines: [] }]))
  refused(() => salesReport([{ status: 'paid', createdAt: 1, lines: [] }]))
  refused(() => salesReport([withOrder({ createdAt: NaN })]))
  refused(() => salesReport([withOrder({ refunds: [{ amount: 1.5 }] })]))
  refused(() => salesReport([withOrder({ refunds: [{}] })]))
  refused(() => toCsv([null]))
  refused(() => toCsv([{ id: 'a', status: 'p', total: 1, createdAt: NaN }]))
  refused(() => toCsv([{ id: 'a', status: 'p', total: 1, createdAt: 'x' }]))
  refused(() => toCsv([{ id: 'a', status: 'p', total: 1, createdAt: 1e20 }]))
  refused(() => toCsv([{ id: 'a', status: 'p', total: 1.5, createdAt: 0 }]))
  refused(() => toCsv([{ id: 'a', status: 'p', createdAt: 0 }]))
})

test('salesReport and toCsv refuse bad values instead of quietly using them', () => {
  refused(() => salesReport([{ status: 'paid', createdAt: 1, total: '12', lines: [] }]))
  refused(() => salesReport([{ status: 'paid', createdAt: 1, total: 1, lines: [{ sku: 'A', qty: NaN }] }]))
  refused(() => salesReport([{ status: 'paid', createdAt: 1, total: 1, lines: [{ sku: 'A', qty: -1 }] }]))
  refused(() => salesReport([{ status: 'paid', createdAt: 1, total: 1, lines: [{ qty: 1 }] }]))
  refused(() => salesReport([], { from: 'x' }))
  refused(() => salesReport([], { to: 'x' }))
  refused(() => salesReport([], { from: NaN }))
  refused(() => salesReport([], { to: null }))
  refused(() => toCsv([{ status: 'p', total: 1, createdAt: 0 }]))
  refused(() => toCsv([{ id: 'a', status: 'p', total: '1', createdAt: 0 }]))
})

test('valid input still works after the checks', () => {
  assert.equal(salesReport([good], { from: 0, to: 2 }).orders, 1)
  assert.equal(salesReport([withOrder({ refunds: undefined })]).gross, 1)
  assert.equal(toCsv([{ id: 'a', status: 'p', total: 1, createdAt: 0 }]), 'id,status,total,createdAt\na,p,1,1970-01-01T00:00:00.000Z')
})
