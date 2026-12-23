import { test } from 'node:test'
import assert from 'node:assert/strict'
import { salesReport } from '../shop/reports.mjs'

const M = 9007199254740991

function order(total, refunds = []) {
  return { status: 'paid', createdAt: 1, total, lines: [], refunds }
}

test('averageOrder is exact beyond 2^53 and rounds the half up', () => {
  const report = salesReport([order(M), order(2)])
  assert.equal(report.averageOrder, 4503599627370497)
})

test('net is exact when totals and refunds pass 2^53', () => {
  const report = salesReport([order(M, [{ amount: M }]), order(M, [{ amount: M }]), order(3)])
  assert.equal(report.net, 3)
  assert.equal(report.refunds, 2 * M)
})

test('averageOrder just below half a cent rounds down', () => {
  const orders = Array.from({ length: 101 }, (_, i) => order(i === 100 ? 2 ** 46 + 50 : 2 ** 46))
  const report = salesReport(orders)
  assert.equal(report.gross, 7107243161944114)
  assert.equal(report.averageOrder, 70368744177664)
})

test('averageOrder of an exact half rounds up and below a half rounds down', () => {
  assert.equal(salesReport([order(1), order(2)]).averageOrder, 2)
  assert.equal(salesReport([order(1), order(1), order(2)]).averageOrder, 1)
  assert.equal(salesReport([order(2), order(2), order(3)]).averageOrder, 2)
})
