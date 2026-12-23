import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ShopError } from '../shop/errors.mjs'

test('ShopError carries a code and extra details', () => {
  const error = new ShopError('OUT_OF_STOCK', 'short', { sku: 'A' })
  assert.ok(error instanceof Error)
  assert.equal(error.code, 'OUT_OF_STOCK')
  assert.equal(error.sku, 'A')
  assert.equal(error.message, 'short')
})
