import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { auditBatch, patrol } from '../src/patrol.mjs'
import { prove } from '../src/proof.mjs'

const source = readFileSync('test/fixtures/original-pricing.txt', 'utf8')
const contract = JSON.parse(readFileSync('sample/contract.json', 'utf8'))
const passing = { ok: true, checked: 8400, witness: null }
function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'patrol-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('integer contract misses a member discount at $34.99', async t => {
  const dir = directory(t)
  const candidate = source.replace('? 35', '? 34.99')
  assert.equal((await prove(source, candidate, contract)).ok, true)
  assert.deepEqual(await auditBatch(dir, source, candidate, 33), passing)
  assert.deepEqual(await auditBatch(dir, source, candidate, 34), {
    ok: false, checked: 8359,
    witness: { input: { subtotal: 34.99, member: true, express: false, weight: 0 }, before: 5, after: 0 }
  })
})

test('all 73 slices reach the last basket at $72.99 without an earlier hit', async t => {
  const dir = directory(t)
  const candidate = source.replace('12 +',
    '(input.subtotal === 72.99 && input.member && input.weight === 20 ? 13 : 12) +')
  for (let i = 0; i < 72; i++) assert.deepEqual(await auditBatch(dir, source, candidate, i), passing)
  assert.deepEqual(await auditBatch(dir, source, candidate, 72), {
    ok: false, checked: 8400,
    witness: { input: { subtotal: 72.99, member: true, express: true, weight: 20 }, before: 52, after: 53 }
  })
})

test('full slice is journaled and memoized only for identical inputs', async t => {
  const dir = directory(t)
  const run = () => auditBatch(dir, source, source, 72)
  assert.deepEqual(await run(), passing)
  const journal = join(dir, 'batch-72.jsonl')
  assert.ok(statSync(journal).size > 0)
  const file = join(dir, 'batch-72.json')
  const original = statSync(file).ino
  assert.deepEqual(await run(), passing)
  assert.equal(statSync(file).ino, original)
  await assert.rejects(auditBatch(dir, source + ' ', source, 72), /changed/)
  await assert.rejects(auditBatch(dir, source, source + ' ', 72), /changed/)
  const receipt = JSON.parse(readFileSync(file, 'utf8'))
  receipt.data.checked = 1
  writeFileSync(file, JSON.stringify(receipt))
  await assert.rejects(run(), /damaged/)
  for (const index of [-1, 0.5, 73, '1']) await assert.rejects(auditBatch(dir, source, source, index), RangeError)
})

test('restart records the gap and resumes at the next slice', async t => {
  const dir = directory(t)
  await assert.rejects(patrol(dir, source, source, (_, event, data) => {
    assert.equal(event, 'batch')
    assert.equal(data.total, 8400)
    throw new Error('interrupt')
  }), /interrupt/)
  await assert.rejects(patrol(dir, source, source + ' ', assert.fail), /changed/)
  await assert.rejects(patrol(dir, source, source, (_, event, data) => {
    assert.equal(event, 'resume')
    assert.equal(data.next, 1)
    assert.ok(data.resumed >= data.lastUpdate)
    throw new Error('stop before wait')
  }), /stop before wait/)
})

test('patrol stops on the first mismatch and keeps the cumulative summary on restart', async t => {
  const dir = directory(t)
  const candidate = source.replace('12 +', '13 +')
  const events = []
  const summary = await patrol(dir, source, candidate, (_, event, data) => events.push({ event, data }))
  assert.deepEqual(events.map(e => e.event), ['mismatch', 'summary'])
  assert.equal(summary.ok, false)
  assert.equal(summary.batches, 1)
  assert.equal(summary.checked, 22)
  assert.deepEqual(events[0].data.witness.input, { subtotal: 0, express: true, member: false, weight: 0 })
  assert.deepEqual(await patrol(dir, source, candidate, assert.fail), summary)
})
