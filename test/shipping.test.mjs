import { test } from 'node:test'
import assert from 'node:assert/strict'
import price from '../sample/pricing.js'
import contract from '../sample/contract.json' with { type: 'json' }

test('published shipping policy for every contracted basket', () => {
  for (const subtotal of contract.subtotal) for (const member of contract.member) {
    for (const express of contract.express) for (const weight of contract.weight) {
      const input = { subtotal, member, express, weight }
      let expected = 5 + weight
      if (subtotal >= 50 || (member && subtotal >= 35)) expected = 0
      if (express) expected = 12 + 2 * weight
      assert.equal(price(input), expected, JSON.stringify(input))
    }
  }
})
