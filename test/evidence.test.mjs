import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { inspectLog, readPatrolLog } from '../src/evidence.mjs'

test('patrol evidence distinguishes active time, gaps and duplicate work', () => {
  const at = n => new Date(n * 300000).toISOString()
  const rows = [{ at: at(0), data: { mode: 'patrol' } }]
  for (let i = 0; i <= 72; i++) {
    rows.push({ at: at(i), role: 'patrol', event: 'batch', data: { index: i, ok: true, checked: 8400, total: (i + 1) * 8400 } })
  }
  rows.push({ at: at(72), role: 'patrol', event: 'summary', data: { ok: true, activeMs: 21600000, interruptions: [] } },
    { at: at(72), event: 'review' })
  assert.deepEqual(inspectLog(rows).findings, [])
  assert.ok(inspectLog(rows.slice(0, 4)).findings.length)
  rows[15] = rows[14]
  rows.at(-2).data.activeMs = 500
  assert.deepEqual(inspectLog(rows).findings, ['Invalid batch 14', 'Gap before batch 15', 'Six active hours unconfirmed'])
})

test('the evidence CLI reads only regular logs from local patrol directories', t => {
  mkdirSync('runs', { recursive: true })
  const dir = mkdtempSync('runs/evidence-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = dir + '/night-shift.jsonl'
  assert.throws(() => readPatrolLog('runs/../night-shift.jsonl'), /Expected/)
  assert.throws(() => readPatrolLog('/tmp/night-shift.jsonl'), /Expected/)
  writeFileSync(path, 'test log')
  assert.equal(readPatrolLog(path), 'test log')
  symlinkSync('..', dir + '-link')
  t.after(() => rmSync(dir + '-link'))
  assert.throws(() => readPatrolLog(dir + '-link/night-shift.jsonl'), /Unknown/)
  writeFileSync(dir + '/target', 'another file')
  rmSync(path)
  symlinkSync('target', path)
  assert.throws(() => readPatrolLog(path), { code: 'ELOOP' })
})
