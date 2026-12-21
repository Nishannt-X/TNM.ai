import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { hasNestedTernary, prove } from '../src/proof.mjs'

const source = readFileSync('test/fixtures/original-pricing.txt', 'utf8')
const contract = JSON.parse(readFileSync('sample/contract.json', 'utf8'))
const price = body => `export default function price(input) { ${body} }`

test('first witness follows contract field and value order', async () => {
  assert.deepEqual(await prove(source, source.replace('>=', '>'), contract), {
    ok: false, checked: 41,
    witness: { input: { subtotal: 35, member: true, express: false, weight: 0 }, before: 0, after: 5 }
  })
})

test('equivalence and structural repair are separate checks', async () => {
  const fixed = price(`if (!input.express) {
    if (input.subtotal >= (input.member ? 35 : 50)) return 0
    else return input.weight + 5
  } return 2 * input.weight + 12`)
  assert.equal(hasNestedTernary(source, contract), true)
  assert.equal(hasNestedTernary(fixed, contract), false)
  assert.deepEqual(await prove(source, fixed, contract), { ok: true, checked: 128, witness: null })
})

test('rejects unsafe or partial code even in dead branches', async () => {
  for (const body of ['return 0; globalThis.untrusted()', 'return input.constructor', 'return input.missing',
    'return input.weight++', 'return true ? 0 : process.exit()', 'while(true) {}', 'return 1/0',
    'if (input.member) return 1', 'return (']) {
    await assert.rejects(prove(source, price(body), contract))
  }
  await assert.rejects(prove(source, source + '\nthrow 1', contract))
})

test('invalid, empty or oversized domains cannot pass vacuously', async () => {
  const many = Array.from({ length: 101 }, (_, i) => i)
  for (const bad of [null, {}, { a: [] }, { a: [null] }, { a: [1, 1] }, { a: many, b: many }]) {
    await assert.rejects(prove(source, source, bad), /contract|domain|inputs/i)
  }
})
