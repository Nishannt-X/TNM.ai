import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspectLog } from '../src/evidence.mjs'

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
