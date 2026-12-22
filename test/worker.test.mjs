import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RouterError, ask, classify, configureRouter, isToolAttempt, parseReset, parseUsage, repair, routerStatus, scout, summarizeUsage } from '../src/worker.mjs'

const NOW = Date.parse('2026-12-22T08:00:00Z')
const QUOTA = 'tirion: provider retry 1, rate limited, retrying in 1m 00s\nerror: quota exhausted; resets in 3d 0h (2026-12-25 13:31)'
const DONE = 'tirion: completed in 2s, no tool calls, claude-sonnet-5-5, 7,149 input and 5 output tokens, $0.03, session s'
const routes = [{ id: 'a', env: {}, args: [] }, { id: 'b', env: {}, args: [] }]

function setup(script) {
  const dir = mkdtempSync(join(tmpdir(), 'tnm-router-'))
  const calls = []
  const events = []
  let clock = NOW
  configureRouter({
    routes, stateFile: join(dir, 'router.json'), now: () => clock,
    onEvent: (event, data) => events.push({ event, ...data }),
    run: async (prompt, route) => { calls.push({ prompt, route: route.id }); clock += 1000; return script(route.id, calls.length, prompt) }
  })
  return { dir, calls, events, advance: ms => { clock += ms }, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('classify distinguishes outcomes', () => {
  assert.equal(classify({ stdout: 'x', stderr: DONE }).kind, 'ok')
  assert.equal(classify({ killed: true }).kind, 'timeout')
  assert.equal(classify({ stderr: QUOTA, code: 1 }, NOW).kind, 'quota')
  assert.equal(classify({ stderr: 'rate limited', code: 1 }).kind, 'rate_limit')
  assert.equal(classify({ stderr: 'boom', code: 2 }).kind, 'failed')
  assert.equal(classify({ stdout: '  ' }).kind, 'empty')
})

test('parseReset reads absolute, relative and default resets', () => {
  assert.equal(parseReset('resets in 3d 0h (2026-12-25 13:31)', NOW), Date.parse('2026-12-25T13:31:00'))
  assert.equal(parseReset('resets in 2h 30m', NOW), NOW + 150 * 60000)
  assert.equal(parseReset('resets in 9d', NOW), NOW + 4 * 24 * 3600000)
  assert.equal(parseReset('no info', NOW), NOW + 6 * 3600000)
})

test('parseUsage extracts model, tokens and cost', () => {
  assert.deepEqual(parseUsage(DONE), { model: 'claude-sonnet-5-5', inputTokens: 7149, outputTokens: 5, costUsd: 0.03 })
  assert.equal(parseUsage('nothing'), null)
  assert.deepEqual(summarizeUsage([{ model: 'm', inputTokens: 1, outputTokens: 2, costUsd: 0.014 }, {}]),
    { calls: 2, inputTokens: 1, outputTokens: 2, costUsd: 0.01, byModel: { m: 1, unknown: 1 } })
})

test('isToolAttempt spots pseudo tool calls', () => {
  assert.equal(isToolAttempt('<invoke name="glob">'), true)
  assert.equal(isToolAttempt('export default 1'), false)
})

test('ask fails over, parks exhausted routes and persists the park', async () => {
  const env = setup(id => id === 'a' ? { stdout: '', stderr: QUOTA, code: 1 } : { stdout: 'PONG\n', stderr: DONE, code: 0 })
  try {
    assert.equal(await ask('hi', { role: 'probe' }), 'PONG')
    assert.match(env.calls[0].prompt, /no tools/)
    assert.deepEqual(env.events.map(e => e.event), ['failover', 'call'])
    assert.equal(env.events[1].model, 'claude-sonnet-5-5')
    const saved = JSON.parse(readFileSync(join(env.dir, 'router.json'), 'utf8'))
    assert.equal(saved.parked.a.kind, 'quota')
    assert.equal(routerStatus().routes[0].reason, 'quota')
    // Parked route is skipped on the next call.
    await ask('again')
    assert.equal(env.calls.at(-1).route, 'b')
    assert.equal(env.calls.filter(c => c.route === 'a').length, 1)
    // A fresh router loading the same state file keeps the park.
    configureRouter({ stateFile: join(env.dir, 'router.json') })
    assert.equal(routerStatus().routes[0].reason, 'quota')
  } finally { env.cleanup() }
})

test('ask retries once when the model tries to call tools', async () => {
  const env = setup((id, n) => n === 1 ? { stdout: '<invoke name="glob">', stderr: DONE, code: 0 } : { stdout: 'ok', stderr: DONE, code: 0 })
  try {
    assert.equal(await ask('write tests'), 'ok')
    assert.match(env.calls[1].prompt, /tried to call tools/)
    assert.ok(env.events.some(e => e.event === 'tool_attempt'))
  } finally { env.cleanup() }
})

test('ask throws RouterError with a kind when every route fails', async () => {
  const env = setup(() => ({ stdout: '<invoke name="x">', stderr: '', code: 0 }))
  try {
    await assert.rejects(ask('x'), error => error instanceof RouterError && error.kind === 'empty' && error.attempts.length === 2)
  } finally { env.cleanup() }
  const env2 = setup(id => id === 'a' ? { stderr: QUOTA, code: 1 } : { stderr: 'rate limited', code: 1 })
  try {
    await assert.rejects(ask('x'), error => error.kind === 'quota')
    await assert.rejects(ask('x'), error => error.kind === 'quota' && error.attempts.every(a => a.kind === 'parked'))
    env2.advance(11 * 60000)
    await assert.rejects(ask('x'), error => error.attempts.some(a => a.route === 'b' && a.kind === 'rate_limit'))
  } finally { env2.cleanup() }
  const env3 = setup(id => id === 'a' ? { killed: true } : { stderr: 'boom', code: 1 })
  try {
    await assert.rejects(ask('x'), error => error.kind === 'failed')
  } finally { env3.cleanup() }
})

test('pricing scout and repair route through ask', async () => {
  const env = setup((id, n) => n === 1 ? { stdout: 'brief', stderr: DONE, code: 0 } : { stdout: 'export default function price(input) { return 1 }', stderr: DONE, code: 0 })
  try {
    assert.equal(await scout('src'), 'brief')
    assert.match(await repair('src', {}, 'b'), /price\(input\)/)
    await assert.rejects(repair('export default function price(input) { return 1 }', {}, 'b'), /Unchanged/)
  } finally {
    env.cleanup()
    configureRouter({ routes: [{ id: 'tirion-claude-sonnet', env: { TIRION_BUILD_PROVIDER_PROFILE: 'claude_code' }, args: ['--build-base-model', 'claude-sonnet-5-5'] }], stateFile: '', now: () => Date.now() })
  }
})

test('tirionBinary resolves an absolute path', async () => {
  const { tirionBinary } = await import('../src/worker.mjs')
  assert.equal(tirionBinary(['/nonexistent-tnm']), '/nonexistent-tnm/tirion')
  assert.equal(tirionBinary(['/nonexistent-tnm', '/usr/bin']).startsWith('/'), true)
})
