import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { basename } from 'node:path'
import { hasNestedTernary, prove } from '../src/proof.mjs'

test('demo challenges, revises and releases once across restarts', async t => {
  mkdirSync('runs', { recursive: true })
  const dir = mkdtempSync('runs/demo-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const paused = spawn(process.execPath, ['src/shift.mjs', 'demo', basename(dir)], {
    timeout: 15000, killSignal: 'SIGKILL', env: { PATH: process.env.PATH, PAUSE_AFTER: 'challenge' }
  })
  let output = ''
  paused.stdout.on('data', chunk => {
    output += chunk
    if (output.includes('Paused after challenge')) paused.kill('SIGKILL')
  })
  await new Promise((resolve, reject) => paused.once('error', reject).once('close', resolve))
  assert.match(output, /Paused after challenge/)
  assert.equal(paused.signalCode, 'SIGKILL')
  assert.deepEqual(JSON.parse(readFileSync(dir + '/omega.json', 'utf8')).nextNodeIds, ['appeal'])
  for (let i = 0; i < 2; i++) {
    const child = spawnSync(process.execPath, ['src/shift.mjs', 'demo', basename(dir)], {
      encoding: 'utf8', timeout: 15000, env: { PATH: process.env.PATH }
    })
    assert.equal(child.status, 0, child.stdout + child.stderr)
  }
  const events = readFileSync(dir + '/night-shift.jsonl', 'utf8').trim().split('\n').map(JSON.parse)
  assert.ok(events.every(e => new Date(e.at).toISOString() === e.at))
  const decisions = events.filter(e => ['challenge', 'verify', 'release'].includes(e.role))
  assert.deepEqual(decisions.map(e => e.event), ['rejected', 'equivalent', 'review'])
  assert.equal(decisions[0].data.witness.input.subtotal, 35)
  const candidate = readFileSync(dir + '/candidate.js', 'utf8')
  const contract = JSON.parse(readFileSync('sample/contract.json', 'utf8'))
  assert.equal(hasNestedTernary(candidate, contract), false)
  assert.equal((await prove(readFileSync('sample/pricing.js', 'utf8'), candidate, contract)).ok, true)
})
