import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quoteShipping } from '../shop/shipping.mjs'

test('very large weights count started kilos exactly', () => {
  assert.equal(quoteShipping({ subtotal: 0, weightGrams: 89133143099319000 }), 8913314309932400)
  assert.equal(quoteShipping({ subtotal: 0, weightGrams: 75729405977495000 }), 7572940597750000)
})

test('tiny and boundary weights still price by started kilos', () => {
  assert.equal(quoteShipping({ subtotal: 0, weightGrams: 5e-324 }), 500)
  assert.equal(quoteShipping({ subtotal: 0, weightGrams: 1000 }), 500)
  assert.equal(quoteShipping({ subtotal: 0, weightGrams: 1000.5 }), 600)
  assert.equal(quoteShipping({ subtotal: 0, weightGrams: 2000, express: true }), 1200)
})
