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

// ---------- agent(): Tirion with real tools in a workspace ----------

import { chmodSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { agent, agentArgs, agentEnv, defaultRun, parseResult } from '../src/worker.mjs'

const RESULT_LINE = 'RESULT: {"summary": "done", "bugs": []}'

function restoreRouter() {
  configureRouter({ routes: [{ id: 'tirion-claude-sonnet', env: { TIRION_BUILD_PROVIDER_PROFILE: 'claude_code' }, args: ['--build-base-model', 'claude-sonnet-5-5'] }], stateFile: '', now: () => Date.now() })
}

test('agent runs through the router and parses the RESULT line', async () => {
  const seen = []
  const env = setup((id, n, prompt) => { seen.push(prompt); return { stdout: `All done.\n${RESULT_LINE}\n`, stderr: DONE, code: 0 } })
  try {
    const out = await agent('fix the bug', { cwd: env.dir, role: 'fixer', mode: 'edit' })
    assert.deepEqual(out.result, { summary: 'done', bugs: [] })
    assert.match(out.text, /All done/)
    // no NO_TOOLS preamble: the agent has tools
    assert.equal(seen[0], 'fix the bug')
    assert.deepEqual(env.events.map(e => e.event), ['call'])
    assert.equal(env.events[0].role, 'fixer')
    assert.equal(env.events[0].model, 'claude-sonnet-5-5')
    assert.equal(routerStatus().usage.calls >= 1, true)
  } finally { env.cleanup(); restoreRouter() }
})

test('agent passes cwd, mode and the 12 minute default timeout to the runner', async () => {
  const opts = []
  const dir = mkdtempSync(join(tmpdir(), 'tnm-agent-'))
  configureRouter({ routes, stateFile: '', run: async (prompt, route, o) => { opts.push(o); return { stdout: 'ok', stderr: DONE, code: 0 } } })
  try {
    await agent('x', { cwd: dir, mode: 'read' })
    await agent('y', { cwd: dir, timeoutMs: 5000 })
    assert.equal(opts[0].cwd, dir)
    assert.equal(opts[0].mode, 'read')
    assert.equal(opts[0].agent, true)
    assert.equal(opts[0].timeoutMs, 12 * 60 * 1000)
    assert.equal(opts[1].mode, 'edit')
    assert.equal(opts[1].timeoutMs, 5000)
  } finally { rmSync(dir, { recursive: true, force: true }); restoreRouter() }
})

test('agent shares failover and parking with ask, without tool retries', async () => {
  const env = setup((id, n, prompt) => id === 'a' ? { stdout: '', stderr: QUOTA, code: 1 } : { stdout: prompt.startsWith('You have no tools') ? 'fine' : '<invoke name="glob">\nRESULT: {"summary": "s"}', stderr: DONE, code: 0 })
  try {
    const out = await agent('work', { cwd: env.dir })
    assert.equal(out.result.summary, 's')
    assert.deepEqual(env.events.map(e => e.event), ['failover', 'call'])
    // a pseudo tool call in the answer is not retried for agents
    assert.equal(env.calls.length, 2)
    // the park written by agent() is honoured by ask()
    await ask('again')
    assert.equal(env.calls.filter(c => c.route === 'a').length, 1)
    assert.equal(routerStatus().routes[0].reason, 'quota')
  } finally { env.cleanup(); restoreRouter() }
})

test('agent throws RouterError with its kind when every route fails', async () => {
  const env = setup(() => ({ stdout: '', stderr: QUOTA, code: 1 }))
  try {
    await assert.rejects(agent('x', { cwd: env.dir }), error => error instanceof RouterError && error.kind === 'quota')
    await assert.rejects(agent('x', { cwd: env.dir }), error => error.kind === 'quota' && error.attempts.every(a => a.kind === 'parked'))
  } finally { env.cleanup(); restoreRouter() }
  const env2 = setup(() => ({ killed: true }))
  try {
    await assert.rejects(agent('x', { cwd: env2.dir }), error => error.kind === 'timeout')
  } finally { env2.cleanup(); restoreRouter() }
})

test('agentArgs builds the Tirion command line for edit and read modes', () => {
  const route = { args: ['--build-base-model', 'm'] }
  assert.deepEqual(agentArgs('P', route, 'edit'), [
    '--prompt', 'P', '--no-subagents', '--ephemeral', '--access', 'workspace', '--shell-sandbox', 'required',
    '--prompt-permission-mode', 'fail-on-ask', '--max-model-requests', '45', '--build-base-model', 'm'
  ])
  const read = agentArgs('P', route, 'read')
  assert.deepEqual(read.slice(-6), ['--deny-tool', 'Edit', '--deny-tool', 'Bash', '--build-base-model', 'm'])
  assert.equal(agentArgs('P', route).includes('--deny-tool'), false)
})

test('agentEnv puts this Node first on PATH', () => {
  const env = agentEnv({ env: { X: '1' } }, { HOME: '/h', USER: 'u', LOGNAME: 'l' })
  assert.equal(env.PATH.split(':')[0], dirname(process.execPath))
  assert.equal(env.HOME, '/h')
  assert.equal(env.X, '1')
  assert.equal(env.PATH.includes('/usr/bin'), true)
})

test('defaultRun launches the agent in cwd with the agent arguments and Node first on PATH', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tnm-fake-tirion-'))
  try {
    const work = join(dir, 'work')
    mkdirSync(work)
    const binary = join(dir, 'tirion')
    writeFileSync(binary, '#!/bin/sh\nprintf "PWD:%s\\n" "$PWD"\nprintf "PATH:%s\\n" "$PATH"\nfor a in "$@"; do printf "ARG:%s\\n" "$a"; done\n')
    chmodSync(binary, 0o755)
    const out = await defaultRun('hello', { args: ['--route-flag'], env: { ROUTE_ENV: 'yes' } }, { agent: true, cwd: work, mode: 'read', timeoutMs: 10000, maxBuffer: 1 << 20, binary })
    assert.equal(out.code, 0)
    const lines = out.stdout.split('\n')
    assert.equal(realpathSync(lines.find(l => l.startsWith('PWD:')).slice(4)), realpathSync(work))
    assert.equal(lines.find(l => l.startsWith('PATH:')).slice(5).split(':')[0], dirname(process.execPath))
    const args = lines.filter(l => l.startsWith('ARG:')).map(l => l.slice(4))
    assert.deepEqual(args, agentArgs('hello', { args: ['--route-flag'] }, 'read'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('parseResult takes the last RESULT line and never throws', () => {
  assert.deepEqual(parseResult('x\nRESULT: {"a": 1}\nmore\nRESULT: {"a": 2}\n'), { a: 2 })
  assert.deepEqual(parseResult('RESULT: {"a": {"b": [1, 2]}} trailing text'), { a: { b: [1, 2] } })
  // fenced
  assert.deepEqual(parseResult('done\nRESULT:\n```json\n{"summary": "s", "bugs": []}\n```\n'), { summary: 's', bugs: [] })
  assert.deepEqual(parseResult('RESULT: ```json\n{"a": 1}\n```'), { a: 1 })
  // spans lines, braces inside strings
  assert.deepEqual(parseResult('RESULT: {\n  "summary": "has } and { braces",\n  "bugs": [\n    {"title": "t"}\n  ]\n}\n'), { summary: 'has } and { braces', bugs: [{ title: 't' }] })
  assert.deepEqual(parseResult('  RESULT: {"indented": true}'), { indented: true })
  // the last RESULT line wins even when it is broken
  assert.equal(parseResult('RESULT: {"a": 1}\nRESULT: {broken'), null)
  for (const bad of ['', 'no result here', 'RESULT:', 'RESULT: not json', 'RESULT: {"a": ', 'RESULT: 42', 'RESULT: "s"', 'the RESULT: {"a": 1} is inline', null, undefined, 7]) {
    assert.equal(parseResult(bad), null)
  }
})

test('an agent session stopped by a refused command continues in its workspace, and one failure does not park the route', async () => {
  const refused = { stdout: '', stderr: 'permission: shell, denied under fail-on-ask: This destructive action needs your approval', code: 1 }
  const env = setup((id, n) => n === 1 ? refused : { stdout: 'done\nRESULT: {"summary":"ok"}', stderr: DONE, code: 0 })
  try {
    const { agent } = await import('../src/worker.mjs')
    assert.equal((await agent('job', { cwd: '/tmp', role: 'builder' })).result.summary, 'ok')
    assert.match(env.calls[1].prompt, /^You are continuing this job/)
    assert.ok(env.events.some(e => e.event === 'continued' && /destructive/.test(e.message)))
  } finally { env.cleanup() }
  const env2 = setup(() => ({ stderr: 'error: boom', code: 1 }))
  try {
    const { agent } = await import('../src/worker.mjs')
    await assert.rejects(agent('job', { cwd: '/tmp' }), error => error.kind === 'failed')
    assert.ok(routerStatus().routes.every(route => route.parkedUntil === null))
    assert.match(env2.events[0].message, /boom/)
  } finally { env2.cleanup() }
})

test('a session that Tirion ends early because tests still fail counts when it has an answer', async () => {
  const { agent } = await import('../src/worker.mjs')
  const early = { stdout: 'RESULT: {"summary":"found one"}', stderr: 'warning: stopped early because the check still fails', code: 1 }
  const env = setup(() => early)
  try { assert.equal((await agent('hunt', { cwd: '/tmp' })).result.summary, 'found one') } finally { env.cleanup() }
  const env2 = setup(() => ({ ...early, stderr: early.stderr + '\nerror: quota exhausted; resets in 1h' }))
  try { await assert.rejects(agent('hunt', { cwd: '/tmp' }), error => error.kind === 'quota') } finally { env2.cleanup() }
})

test('a leftover agent is stopped before a new one starts, and unrelated processes are left alone', async () => {
  const { stopLeftover } = await import('../src/worker.mjs')
  const { spawn } = await import('node:child_process')
  const { writeFileSync, existsSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'tnm-pid-'))
  const file = join(dir, 'ws.agent.pid')
  const start = tag => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', tag])
  const old = start('tirion-fake')
  const other = start('something-else')
  try {
    assert.equal(await stopLeftover(file), false)
    const gone = new Promise(resolve => old.on('exit', (_code, signal) => resolve(signal)))
    writeFileSync(file, String(old.pid))
    assert.equal(await stopLeftover(file), true)
    assert.equal(await gone, 'SIGKILL')
    assert.equal(existsSync(file), false)
    writeFileSync(file, String(other.pid))
    assert.equal(await stopLeftover(file), false)
    assert.equal(other.killed || other.exitCode !== null, false)
    writeFileSync(file, 'nonsense')
    assert.equal(await stopLeftover(file), false)
  } finally { other.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }) }
})
