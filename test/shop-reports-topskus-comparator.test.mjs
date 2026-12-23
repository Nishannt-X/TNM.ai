import { test } from 'node:test'
import assert from 'node:assert/strict'
import { salesReport } from '../shop/reports.mjs'

// Captures the comparator salesReport hands to Array.prototype.sort for topSkus.
function captureComparator() {
  const original = Array.prototype.sort
  let captured = null
  Array.prototype.sort = function (compare) {
    if (typeof compare === 'function') captured = compare
    return original.call(this, compare)
  }
  try {
    salesReport([
      {
        id: 'o1',
        status: 'paid',
        total: 100,
        createdAt: 1,
        lines: [
          { sku: 'A', qty: 1 },
          { sku: 'B', qty: 1 }
        ],
        refunds: []
      }
    ])
  } finally {
    Array.prototype.sort = original
  }
  assert.equal(typeof captured, 'function')
  return captured
}

const entry = (sku, units) => ({ sku, units })

test('topSkus comparator returns exactly -1, 0 or 1 for equal-unit skus', () => {
  const compare = captureComparator()
  assert.equal(compare(entry('A', 2), entry('B', 2)), -1)
  assert.equal(compare(entry('B', 2), entry('A', 2)), 1)
  assert.equal(compare(entry('A', 2), entry('A', 2)), 0)
  assert.equal(compare(entry('S10', 3), entry('S9', 3)), -1)
  assert.equal(compare(entry('S9', 3), entry('S10', 3)), 1)
})

test('topSkus comparator is antisymmetric and reports skus that compare equal as a tie', () => {
  const compare = captureComparator()
  assert.equal(compare(entry('1', 2), entry(1, 2)), 0)
  assert.equal(compare(entry(1, 2), entry('1', 2)), 0)
  assert.equal(compare(entry('7', 1), entry(7, 1)), 0)
  assert.equal(compare(entry(7, 1), entry('7', 1)), 0)
})

test('topSkus comparator puts more units first before looking at the sku', () => {
  const compare = captureComparator()
  assert.ok(compare(entry('Z', 3), entry('A', 2)) < 0)
  assert.ok(compare(entry('A', 2), entry('Z', 3)) > 0)
})
