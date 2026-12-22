import { test } from 'node:test'
import assert from 'node:assert/strict'
import { crewStats, failureLine, laneOrder, paceWaitMs, parseArgs, renderDigest, renderMorningReport, summarizeQueue } from '../src/night-shift.mjs'
import { inspectCrewLog } from '../src/evidence.mjs'

const at = ms => new Date(Date.UTC(2026, 11, 22) + ms).toISOString()

test('parseArgs reads flags and rejects bad input', () => {
  assert.deepEqual(parseArgs(['n1', '--hours', '0.5', '--tick-ms', '2000', '--heartbeat-ms', '1000', '--no-patrol']),
    { name: 'n1', hours: 0.5, tickMs: 2000, heartbeatMs: 1000, paceMs: 0, patrol: false, project: process.env.SONAR_PROJECT_KEY || 'Nishannt-X_TNM.ai' })
  assert.equal(parseArgs(['n2']).hours, 6)
  assert.equal(parseArgs(['n2']).paceMs, 0)
  assert.equal(parseArgs(['n2', '--pace-ms', '900000']).paceMs, 900000)
  assert.equal(parseArgs(['n2', '--pace-ms', '0']).paceMs, 0)
  for (const bad of ['-1', 'abc', 'Infinity', 'NaN']) assert.throws(() => parseArgs(['n2', '--pace-ms', bad]), /Invalid timing flags/)
  assert.throws(() => parseArgs(['n2', '--pace-ms']), /Invalid timing flags/)
  assert.throws(() => parseArgs([]), /Usage/)
  assert.throws(() => parseArgs(['../x']), /Usage/)
  assert.throws(() => parseArgs(['n', '--bogus']), /Unknown flag/)
  assert.throws(() => parseArgs(['n', '--hours', '0']), /Invalid timing/)
})

test('laneOrder alternates model-heavy lanes', () => {
  assert.deepEqual(laneOrder(1), ['sonar', 'mutation'])
  assert.deepEqual(laneOrder(2), ['mutation', 'sonar'])
})

test('paceWaitMs is zero when pacing is off, unset or due', () => {
  assert.equal(paceWaitMs(0, 1000, 1500), 0)
  assert.equal(paceWaitMs(600000, undefined, 1500), 0)
  assert.equal(paceWaitMs(600000, 1000, 1000 + 600000), 0)
  assert.equal(paceWaitMs(600000, 1000, 1000 + 100000), 500000)
})

test('summarizeQueue counts statuses', () => {
  assert.deepEqual(summarizeQueue([{ status: 'held' }, { status: 'held' }, { status: 'pending_approval' }]), { total: 3, held: 2, pending_approval: 1 })
})

test('failureLine skips banners and finds the error', () => {
  assert.equal(failureLine('file.mjs:3\n  ^^^\nSyntaxError: Unexpected token\n\nNode.js v22.14.0'), 'SyntaxError: Unexpected token')
  assert.equal(failureLine('just text'), 'just text')
  assert.equal(failureLine(''), 'no output')
})

function sampleRows() {
  return [
    { at: at(0), role: 'shift', event: 'start', data: { mode: 'crew' } },
    { at: at(1000), role: 'tirion', event: 'call', data: { inputTokens: 100, outputTokens: 10, costUsd: 0.014 } },
    { at: at(2000), role: 'tirion', event: 'failover', data: { kind: 'rate_limit' } },
    { at: at(3000), role: 'omega', event: 'after_superstep', data: {} },
    { at: at(4000), role: 'omega', event: 'resume', data: {} },
    { at: at(5000), role: 'patrol', event: 'batch', data: { total: 8400 } },
    { at: at(6000), role: 'shift', event: 'heartbeat', data: {} },
    { at: at(600000), role: 'shift', event: 'resume', data: { gapMs: 594000 } },
    { at: at(601000), role: 'sonar', event: 'error', data: { message: 'boom' } }
  ]
}

test('crewStats aggregates the log', () => {
  const stats = crewStats(sampleRows())
  assert.equal(stats.spanMs, 601000)
  assert.equal(stats.maxGapMs, 594000)
  assert.equal(stats.heartbeats, 1)
  assert.equal(stats.resumes, 1)
  assert.equal(stats.downtimeMs, 594000)
  assert.equal(stats.tirionCalls, 1)
  assert.equal(stats.costUsd, 0.01)
  assert.deepEqual(stats.failoverKinds, ['rate_limit'])
  assert.equal(stats.basketsChecked, 8400)
  assert.equal(stats.omegaCheckpoints, 1)
  assert.equal(stats.omegaResumes, 1)
  assert.equal(stats.errors[0].message, 'boom')
  assert.equal(crewStats([]).spanMs, 0)
})

test('morning report and digest are honest about failures', () => {
  const stats = crewStats(sampleRows())
  const sonar = [
    { kind: 'sonar', status: 'pending_approval', issue: { rule: 'r1', severity: 'MAJOR', file: 'src/a.mjs', line: 3 }, review: { verdict: 'approve', risk: 'low' }, patchFile: 'drafts/a.patch' },
    { kind: 'sonar', status: 'held', issue: { rule: 'r2', file: 'src/b.mjs', line: 4 }, verification: { stage: 'review' }, review: { notes: 'Too broad' } },
    { kind: 'sonar', status: 'held', issue: { rule: 'r4', file: 'src/d.mjs', line: 1 }, verification: { stage: 'tests', output: 'not ok 1 - x\nNode.js v22' } },
    { kind: 'sonar', status: 'deferred', issue: { rule: 'r3', file: 'src/c.mjs', line: 5 }, attempts: 1, retryAfter: at(9) }
  ]
  const tests = [
    { kind: 'tests', status: 'pending_approval', file: 'src/e.mjs', testFile: 'e.night.test.mjs', verification: { killed: 9, total: 12 }, patchFile: 'drafts/e.patch' },
    { kind: 'tests', status: 'held', file: 'src/f.mjs', verification: { stage: 'mutation', output: 'survivor line 3' } },
    { kind: 'tests', status: 'deferred', file: 'src/g.mjs', attempts: 2, retryAfter: at(10) }
  ]
  const router = { routes: [{ id: 'r', parkedUntil: at(5), reason: 'quota' }, { id: 's', parkedUntil: null }] }
  const state = { started: Date.parse(at(0)) }
  const md = renderMorningReport({ name: 'n', project: 'p', state, stats, sonar, tests, patrol: { state: 'rejected', reason: 'counterexample' }, router, now: Date.parse(at(601000)) })
  assert.match(md, /Shift in progress/)
  assert.match(md, /\*\*2\*\* verified draft/)
  assert.match(md, /killed \*\*9\/12\*\*/)
  assert.match(md, /reviewer requested changes: Too broad/)
  assert.match(md, /tests: not ok 1 - x/)
  assert.match(md, /Deferred tests for `src\/g.mjs`/)
  assert.match(md, /restarted 1 time/)
  assert.match(md, /Refactor rejected: counterexample/)
  assert.match(md, /parked \(quota\)/)
  assert.match(md, /Longest log silence/)
  const done = renderMorningReport({ name: 'n', project: 'p', state: { ...state, ended: Date.parse(at(601000)) }, stats: crewStats([]), sonar: [], tests: [], patrol: null, router: { routes: [] } })
  assert.match(done, /Shift complete/)
  assert.match(done, /Nothing passed every gate/)
  assert.match(done, /Every lane ran on schedule/)
  const digest = renderDigest({ name: 'n', stats, sonar, tests, state })
  assert.match(digest, /2 drafts ready/)
  assert.match(digest, /What went wrong/)
  assert.doesNotMatch(renderDigest({ name: 'n', stats, sonar: [], tests: [], state: { ended: 1 } }), /What went wrong/)
})

test('inspectCrewLog accepts six hours of heartbeats and flags silence', () => {
  const rows = [{ at: at(0), role: 'shift', event: 'start', data: { mode: 'crew' } }]
  for (let m = 1; m <= 360; m++) rows.push({ at: at(m * 60000), role: 'shift', event: 'heartbeat', data: {} })
  rows.splice(5, 0, { at: at(4 * 60000 + 1), role: 'release', event: 'draft_ready', data: {} })
  rows.push({ at: at(360 * 60000 + 1), role: 'shift', event: 'ended', data: {} })
  const ok = inspectCrewLog(rows)
  assert.deepEqual(ok.findings, [])
  assert.equal(ok.heartbeats, 360)

  const gappy = rows.filter((_, i) => i < 100 || i > 120)
  const bad = inspectCrewLog(gappy)
  assert.ok(bad.findings.some(f => f.startsWith('Silent for')))
  const empty = inspectCrewLog([])
  assert.deepEqual(empty.findings.slice(0, 2), ['Invalid timestamp order', 'Expected a crew shift start'])
  assert.ok(empty.findings.includes('No agent work recorded'))
})

test('runShift drives every lane, survives errors, resumes and reports', async () => {
  const { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { runShift } = await import('../src/night-shift.mjs')
  const runsDir = mkdtempSync(join(tmpdir(), 'tnm-shift-'))
  const calls = { triage: 0, tests: 0, audit: 0, suite: 0 }
  const candidate = `export default function price(input) {
  if (input.express) return 12 + input.weight * 2
  if (input.subtotal >= (input.member ? 35 : 50)) return 0
  return 5 + input.weight
}
`
  const deps = {
    runsDir,
    signals: false,
    git: async args => args[0] === 'rev-parse' ? 'a'.repeat(40) : '',
    snapshot: async () => runsDir,
    runSuite: async () => { calls.suite++; return { ok: true, pass: 3, fail: 0 } },
    runTriageCycle: async () => {
      calls.triage++
      if (calls.triage === 1) throw Object.assign(new Error('quota'), { kind: 'quota' })
      return { processed: 0 }
    },
    runTestGapCycle: async () => { calls.tests++; return { processed: 1 } },
    runCrew: async () => ({ ok: true, candidate, checked: 128 }),
    auditBatch: async () => { calls.audit++; return { ok: true, checked: 8400, witness: null } }
  }
  try {
    await runShift(['t1', '--hours', '0.0009', '--tick-ms', '1000', '--heartbeat-ms', '1000'], deps)
    const dir = join(runsDir, 't1')
    const rows = readFileSync(join(dir, 'night-shift.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
    const events = rows.map(r => `${r.role}:${r.event}`)
    assert.equal(events[0], 'shift:start')
    assert.equal(events.at(-1), 'shift:ended')
    assert.ok(events.includes('scout:main_moved'))
    assert.ok(events.includes('sentinel:suite_passed'))
    assert.ok(events.includes('sonar:error'))
    assert.ok(events.includes('patrol:candidate'))
    assert.ok(events.includes('patrol:batch'))
    assert.equal(calls.suite, 1)
    assert.ok(calls.tests >= 1)
    const crew = JSON.parse(readFileSync(join(dir, 'crew.json'), 'utf8'))
    assert.equal(crew.patrol.state, 'auditing')
    assert.ok(crew.ended)
    assert.match(readFileSync(join(dir, 'morning-report.md'), 'utf8'), /Shift complete/)
    assert.match(readFileSync(join(dir, 'morning-digest.txt'), 'utf8'), /done/)

    // A finished shift refuses to restart; an unfinished one logs a resume.
    await runShift(['t1', '--hours', '0.0009', '--tick-ms', '1000', '--heartbeat-ms', '1000'], deps)
    const state = JSON.parse(readFileSync(join(dir, 'shift.json'), 'utf8'))
    delete state.ended
    writeFileSync(join(dir, 'shift.json'), JSON.stringify(state))
    await runShift(['t1', '--hours', '0.0009', '--tick-ms', '1000', '--heartbeat-ms', '1000'], deps)
    const after = readFileSync(join(dir, 'night-shift.jsonl'), 'utf8')
    assert.match(after, /"event":"resume"/)
    await assert.rejects(runShift(['t1', '--hours', '1'], deps), /settings changed/)

    // A rejected refactor holds the patrol instead of auditing.
    await runShift(['t2', '--hours', '0.0004', '--tick-ms', '1000', '--heartbeat-ms', '1000'], { ...deps, runCrew: async () => ({ ok: false, candidate: '', witness: { input: { subtotal: 35 } } }) })
    const crew2 = JSON.parse(readFileSync(join(runsDir, 't2', 'crew.json'), 'utf8'))
    assert.equal(crew2.patrol.state, 'rejected')
    assert.match(crew2.patrol.reason, /counterexample/)
    assert.ok(existsSync(join(runsDir, 't2', 'night-shift.log')))
  } finally {
    rmSync(runsDir, { recursive: true, force: true })
  }
})

const shiftArgs = (name, hours) => [name, '--hours', String(hours), '--tick-ms', '1000', '--heartbeat-ms', '1000']
const CANDIDATE = `export default function price(input) {
  if (input.express) return 12 + input.weight * 2
  if (input.subtotal >= (input.member ? 35 : 50)) return 0
  return 5 + input.weight
}
`

async function shiftFixture() {
  const fs = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { runShift, parseArgs } = await import('../src/night-shift.mjs')
  const runsDir = fs.mkdtempSync(join(tmpdir(), 'tnm-bus-shift-'))
  const read = (name, file) => JSON.parse(fs.readFileSync(join(runsDir, name, file), 'utf8'))
  const rows = name => fs.readFileSync(join(runsDir, name, 'night-shift.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
  return { fs, join, runShift, parseArgs, runsDir, read, rows }
}

test('runShift closes the loop: held fix → tests.request → mutation draft → suite.extend → sonar.retry → draft ready', async () => {
  const { fs, join, runShift, runsDir, read, rows } = await shiftFixture()
  const { reopenItem } = await import('../src/triage.mjs')
  const seen = { prefer: [], hints: [], reopened: [], verify: [] }
  const TEST_SOURCE = "import { test } from 'node:test'\ntest('guards proof', () => {})\n"
  const deps = {
    runsDir,
    signals: false,
    git: async args => args[0] === 'rev-parse' ? 'b'.repeat(40) : '',
    snapshot: async () => runsDir,
    runSuite: async () => ({ ok: true, pass: 3, fail: 0 }),
    runTriageCycle: async ({ dir, workers }) => {
      seen.verify.push(typeof workers.verify)
      const file = join(dir, 'queue.json')
      const queue = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []
      if (!queue.length) {
        queue.push({ key: 'AX1', status: 'held', reopened: 0, attempts: 1, updatedAt: 'a', issue: { key: 'AX1', file: 'src/proof.mjs', line: 12, rule: 'javascript:S3776', severity: 'MAJOR' }, verification: { ok: true, stage: 'review', output: '' }, review: { verdict: 'request_changes', risk: 'medium', notes: 'Rounding changes for negative subtotals' } })
      } else if (queue[0].status === 'deferred') {
        seen.hints.push(queue[0].hint)
        Object.assign(queue[0], { status: 'pending_approval', updatedAt: 'b', attempts: 2, review: { verdict: 'approve', risk: 'low', notes: 'ok' }, patchFile: 'drafts/AX1.patch' })
      } else return { processed: 0 }
      fs.writeFileSync(file, JSON.stringify(queue))
      return { processed: 1 }
    },
    runTestGapCycle: async ({ dir, prefer = [], preferOnly = false }) => {
      seen.prefer.push({ prefer, preferOnly })
      if (!preferOnly) return { processed: 0 }
      fs.writeFileSync(join(dir, 'tests-queue.json'), JSON.stringify([{ key: 'tests:src/proof.mjs:0123456789ab', kind: 'tests', file: prefer[0], testFile: 'proof.night.test.mjs', status: 'pending_approval', updatedAt: 'c', verification: { ok: true, stage: 'mutation', killed: 9, total: 12 }, testSource: TEST_SOURCE, patchFile: 'drafts/p.patch' }]))
      return { processed: 1 }
    },
    reopenItem: (dir, key, options) => { seen.reopened.push({ key, hint: options.hint }); return reopenItem(dir, key, options) },
    runCrew: async () => ({ ok: true, candidate: CANDIDATE, checked: 128 }),
    auditBatch: async () => ({ ok: true, checked: 8400, witness: null })
  }
  fs.mkdirSync(join(runsDir, 'loop'), { recursive: true })
  // A low-priority R2 request for a file the Mutation Hunter must not touch: settled without a model call.
  fs.writeFileSync(join(runsDir, 'loop', 'bus.json'), JSON.stringify({ version: 1, tasks: [{ id: 't1', type: 'tests.request', key: 'file:src/console.mjs', from: 'sonar', to: 'mutation', payload: { file: 'src/console.mjs', reason: 'harden the fixed area' }, priority: 3, cause: 'R2 seed', status: 'open', attempts: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), result: null }] }))
  try {
    await runShift(shiftArgs('loop', 0.0012), deps)
    const tasks = read('loop', 'bus.json').tasks
    const byType = type => tasks.filter(t => t.type === type)
    const request = tasks.find(t => t.key === 'sonar:AX1')
    assert.equal(request.status, 'done')
    assert.deepEqual(request.result, { testFile: 'proof.night.test.mjs', killed: 9, total: 12, itemKey: 'tests:src/proof.mjs:0123456789ab' })
    assert.deepEqual(seen.prefer[0], { prefer: ['src/proof.mjs'], preferOnly: true })
    assert.equal(byType('suite.extend')[0].status, 'done')
    assert.equal(fs.readFileSync(join(runsDir, 'loop', 'extra-tests', 'proof.night.test.mjs'), 'utf8'), TEST_SOURCE)
    const retry = byType('sonar.retry')[0]
    assert.equal(retry.status, 'done')
    assert.deepEqual(retry.result, { status: 'pending_approval', stage: 'review' })
    assert.equal(seen.reopened.length, 1)
    assert.match(seen.reopened[0].hint, /Rounding changes for negative subtotals/)
    assert.match(seen.hints[0], /New mutation-verified tests now guard src\/proof\.mjs: proof\.night\.test\.mjs \(killed 9\/12 mutants\)/)
    const sonar = read('loop', 'queue.json')
    assert.equal(sonar[0].reopened, 1)
    assert.equal(sonar[0].status, 'pending_approval')
    const seeded = tasks.find(t => t.id === 't1')
    assert.equal(seeded.status, 'failed')
    assert.match(seeded.result.reason, /not a testable target/)
    assert.ok(seen.verify.every(kind => kind === 'function'))

    const events = rows('loop').filter(r => r.role === 'bus').map(r => r.event)
    for (const event of ['published', 'claimed', 'completed', 'failed']) assert.ok(events.includes(event), event)
    const published = rows('loop').find(r => r.role === 'bus' && r.event === 'published')
    assert.deepEqual(Object.keys(published.data).sort(), ['cause', 'from', 'id', 'key', 'to', 'type'])
    const crew = read('loop', 'crew.json')
    assert.equal(crew.bus.done, 3)
    assert.equal(crew.bus.failed, 1)
    assert.equal(crew.bus.byType['tests.request'], 2)
    assert.ok(crew.bus.recent.length >= 4)
    assert.equal(crew.interlock, null)
    assert.equal(crew.stats.handoffs.published, 3)
    const md = fs.readFileSync(join(runsDir, 'loop', 'morning-report.md'), 'utf8')
    assert.match(md, /## Handoffs/)
    assert.match(md, /Reviewer rejected fix for src\/proof\.mjs:12 → Mutation Hunter wrote tests \(killed 9\/12\) → Sonar Fixer retried with stronger suite → draft ready/)
    assert.match(md, /after a bus retry/)
    assert.match(md, /Handoff tests\.request `file:src\/console\.mjs` failed/)
    assert.match(md, /1\*\* loop\(s\) closed/)
    assert.match(fs.readFileSync(join(runsDir, 'loop', 'morning-digest.txt'), 'utf8'), /🤝 3 handoffs between agents \(1 failed\)/)
  } finally {
    fs.rmSync(runsDir, { recursive: true, force: true })
  }
})

test('runShift interlocks model lanes while main is red, drafts a patrol regression test and re-runs reclaimed tasks', async () => {
  const { fs, join, runShift, runsDir, read, rows } = await shiftFixture()
  const calls = { triage: 0, tests: 0, fetch: 0 }
  const witness = { input: { subtotal: 35, member: true, express: false, weight: 0 }, before: 0, after: 5 }
  const deps = {
    runsDir,
    signals: false,
    git: async args => {
      if (args[0] === 'fetch') calls.fetch++
      return args[0] === 'rev-parse' ? (calls.fetch <= 2 ? 'a' : 'c').repeat(40) : ''
    },
    snapshot: async () => runsDir,
    runSuite: async () => ({ ok: calls.fetch > 2, pass: 3, fail: calls.fetch > 2 ? 0 : 1 }),
    runTriageCycle: async () => { calls.triage++; return { processed: 0 } },
    runTestGapCycle: async () => {
      calls.tests++
      if (calls.tests === 1) throw new Error('coverage run crashed')
      return { processed: 0 }
    },
    runCrew: async () => ({ ok: true, candidate: CANDIDATE, checked: 128 }),
    auditBatch: async () => ({ ok: false, checked: 1200, witness })
  }
  // A tests.request claimed by a shift that crashed: it must be re-run after boot.
  fs.mkdirSync(join(runsDir, 'red'), { recursive: true })
  const stamp = new Date().toISOString()
  fs.writeFileSync(join(runsDir, 'red', 'bus.json'), JSON.stringify({ version: 1, tasks: [{ id: 't1', type: 'tests.request', key: 'sonar:ZZ', from: 'sonar', to: 'mutation', payload: { file: 'src/proof.mjs', line: 3, issueKey: 'ZZ', reason: 'fix broke tests', notes: 'not ok 1' }, priority: 1, cause: 'R1 seed', status: 'claimed', attempts: 1, createdAt: stamp, updatedAt: stamp, result: null },
    { id: 't2', type: 'suite.extend', key: 'tests:gone', from: 'mutation', to: 'sonar', payload: { itemKey: 'tests:gone', file: 'src/gone.mjs', testFile: 'gone.night.test.mjs' }, priority: 1, cause: 'R3 seed', status: 'open', attempts: 0, createdAt: stamp, updatedAt: stamp, result: null },
    { id: 't3', type: 'interlock', key: 'interlock:' + 'd'.repeat(40), from: 'sentinel', to: 'supervisor', payload: { sha: 'd'.repeat(40) }, priority: 1, cause: 'R4 seed', status: 'claimed', attempts: 1, createdAt: stamp, updatedAt: stamp, result: null }] }))
  try {
    await runShift(shiftArgs('red', 0.0015), deps)
    const log = rows('red')
    const events = log.map(r => `${r.role}:${r.event}`)
    assert.ok(events.includes('bus:reclaimed'))
    assert.ok(events.includes('bus:interlock_on'))
    assert.ok(events.includes('bus:interlock_off'))
    assert.ok(events.includes('bus:released'))
    const firstOff = events.indexOf('bus:interlock_off')
    assert.ok(log.slice(0, firstOff).some(r => r.event === 'handoff' && /interlock/.test(r.data.reason)))
    assert.equal(log.slice(0, firstOff).filter(r => r.role === 'bus' && r.event === 'claimed' && ['tests.request', 'sonar.retry'].includes(r.data.type)).length, 0, 'no model task runs under the interlock')

    const tasks = read('red', 'bus.json').tasks
    assert.equal(tasks.find(t => t.id === 't2').status, 'failed')
    assert.match(tasks.find(t => t.id === 't2').result.reason, /not found/)
    assert.deepEqual(tasks.find(t => t.id === 't3').result, { supersededBy: 'a'.repeat(40) })
    const lock = tasks.find(t => t.type === 'interlock' && t.id !== 't3')
    assert.equal(lock.status, 'done')
    assert.equal(lock.result.liftedBy, 'c'.repeat(40))
    const request = tasks.find(t => t.id === 't1')
    assert.equal(request.status, 'failed')
    assert.equal(request.result.reason, 'Mutation Hunter produced no tests')
    const retry = tasks.find(t => t.type === 'sonar.retry')
    assert.equal(retry.priority, 2)
    assert.equal(retry.status, 'failed')
    assert.match(retry.result.reason, /not found/)

    const regression = tasks.find(t => t.type === 'regression')
    assert.equal(regression.status, 'done')
    const testsQueue = read('red', 'tests-queue.json')
    assert.equal(testsQueue[0].status, 'pending_approval')
    assert.equal(testsQueue[0].testFile, 'pricing-regression.night.test.mjs')
    assert.match(testsQueue[0].key, /^tests:sample\/pricing\.js:[0-9a-f]{12}$/)
    assert.match(testsQueue[0].patch, /^diff --git a\/test\/pricing-regression\.night\.test\.mjs/)
    const extra = fs.readFileSync(join(runsDir, 'red', 'extra-tests', 'pricing-regression.night.test.mjs'), 'utf8')
    assert.equal(extra, testsQueue[0].testSource)
    assert.match(extra, /assert\.equal\(price\(\{"subtotal":35,"member":true,"express":false,"weight":0\}\), 0\)/)
    assert.ok(fs.existsSync(join(runsDir, 'red', testsQueue[0].patchFile)))
    const md = fs.readFileSync(join(runsDir, 'red', 'morning-report.md'), 'utf8')
    assert.match(md, /regression test for `sample\/pricing\.js`/)
    assert.match(md, /suite failed on main aaaaaaa → Sonar Fixer and Mutation Hunter paused → lifted when ccccccc passed/)
    assert.ok(calls.triage + calls.tests >= 2)
  } finally {
    fs.rmSync(runsDir, { recursive: true, force: true })
  }
})

function pacedDeps(runsDir, calls) {
  return {
    runsDir,
    signals: false,
    git: async args => args[0] === 'rev-parse' ? 'e'.repeat(40) : '',
    snapshot: async () => runsDir,
    runSuite: async () => ({ ok: true, pass: 3, fail: 0 }),
    runTriageCycle: async () => { calls.triage++; return { processed: 1 } },
    runTestGapCycle: async ({ prefer = [], preferOnly = false }) => { calls.tests.push({ prefer, preferOnly }); return { processed: 0 } }
  }
}

test('runShift paces routine jobs and saves the pacing state', async () => {
  const { fs, join, runShift, runsDir, read, rows } = await shiftFixture()
  const calls = { triage: 0, tests: [] }
  const args = [...shiftArgs('pace', 0.0012), '--no-patrol', '--pace-ms', '3600000']
  try {
    const before = Date.now()
    await runShift(args, pacedDeps(runsDir, calls))
    const state = read('pace', 'shift.json')
    assert.equal(calls.triage, 1, 'only the first tick runs a routine job')
    assert.deepEqual(calls.tests, [])
    assert.equal(state.config.paceMs, 3600000)
    assert.ok(state.lastRoutineJobAt >= before && state.lastRoutineJobAt <= Date.now())
    const paced = rows('pace').filter(r => r.role === 'shift' && r.event === 'paced')
    assert.ok(paced.length >= 1)
    assert.deepEqual(paced[0].data, { nextInMin: 60 })

    // Pacing survives a restart: the resumed shift still waits.
    const stamp = state.lastRoutineJobAt
    delete state.ended
    fs.writeFileSync(join(runsDir, 'pace', 'shift.json'), JSON.stringify(state))
    await runShift(args, pacedDeps(runsDir, calls))
    assert.equal(calls.triage, 1)
    assert.equal(read('pace', 'shift.json').lastRoutineJobAt, stamp)
  } finally {
    fs.rmSync(runsDir, { recursive: true, force: true })
  }
})

test('runShift without pacing keeps the old config and does not record job times', async () => {
  const { fs, runShift, runsDir, read } = await shiftFixture()
  const calls = { triage: 0, tests: [] }
  try {
    await runShift([...shiftArgs('nopace', 0.0012), '--no-patrol'], pacedDeps(runsDir, calls))
    assert.ok(calls.triage >= 2, 'every tick runs a routine job')
    assert.ok(!('paceMs' in read('nopace', 'shift.json').config))
  } finally {
    fs.rmSync(runsDir, { recursive: true, force: true })
  }
})

test('runShift does not move lastRoutineJobAt when the lanes find no work', async () => {
  const { fs, runShift, runsDir, read } = await shiftFixture()
  const calls = { triage: 0, tests: [] }
  const deps = { ...pacedDeps(runsDir, calls), runTriageCycle: async () => { calls.triage++; return { processed: 0 } } }
  try {
    await runShift([...shiftArgs('idle', 0.0012), '--no-patrol', '--pace-ms', '3600000'], deps)
    assert.ok(calls.triage >= 2, 'idle lanes are never paced')
    assert.equal(read('idle', 'shift.json').lastRoutineJobAt, undefined)
  } finally {
    fs.rmSync(runsDir, { recursive: true, force: true })
  }
})

test('runShift never paces bus tasks', async () => {
  const { fs, join, parseArgs, runShift, runsDir, rows } = await shiftFixture()
  const calls = { triage: 0, tests: [] }
  const args = [...shiftArgs('bus-pace', 0.0012), '--no-patrol', '--pace-ms', '3600000']
  const opts = parseArgs(args)
  const config = { mode: 'crew', project: opts.project, hours: opts.hours, tickMs: opts.tickMs, patrol: false, paceMs: 3600000 }
  const stamp = new Date().toISOString()
  fs.mkdirSync(join(runsDir, 'bus-pace'), { recursive: true })
  fs.writeFileSync(join(runsDir, 'bus-pace', 'shift.json'), JSON.stringify({ config, started: Date.now(), cycle: 0, mainSha: null, patrol: { state: 'pending', batches: 0 }, boots: 0, lastRoutineJobAt: Date.now() }))
  fs.writeFileSync(join(runsDir, 'bus-pace', 'bus.json'), JSON.stringify({ version: 1, tasks: [{ id: 't1', type: 'tests.request', key: 'file:src/proof.mjs', from: 'sonar', to: 'mutation', payload: { file: 'src/proof.mjs', reason: 'harden' }, priority: 1, cause: 'seed', status: 'open', attempts: 0, createdAt: stamp, updatedAt: stamp, result: null }] }))
  try {
    await runShift(args, pacedDeps(runsDir, calls))
    assert.deepEqual(calls.tests[0], { prefer: ['src/proof.mjs'], preferOnly: true })
    assert.equal(calls.triage, 0, 'routine lanes stay paced')
    assert.ok(rows('bus-pace').some(r => r.role === 'shift' && r.event === 'paced'))
  } finally {
    fs.rmSync(runsDir, { recursive: true, force: true })
  }
})

test('extra tests handed over the bus run inside the Sonar Fixer workspace', async () => {
  const fs = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { copyExtraTests, extraTestsRunner } = await import('../src/night-shift.mjs')
  const root = fs.mkdtempSync(join(tmpdir(), 'tnm-extra-'))
  const work = join(root, 'work')
  const extra = join(root, 'extra')
  try {
    assert.deepEqual(copyExtraTests(join(root, 'missing'), join(work, 'test')), [])
    fs.mkdirSync(join(work, 'test'), { recursive: true })
    fs.mkdirSync(extra)
    fs.writeFileSync(join(work, 'test', 'base.test.mjs'), "import { test } from 'node:test'\ntest('base', () => {})\n")
    fs.writeFileSync(join(extra, 'guard.night.test.mjs'), "import { test } from 'node:test'\ntest('guard', () => {})\n")
    fs.writeFileSync(join(extra, 'notes.txt'), 'ignored')
    const pass = await extraTestsRunner(extra)(work)
    assert.deepEqual(pass, { ok: true, stage: 'tests', output: 'All tests passed in isolated workspace (+1 handed-over test file(s))' })
    assert.ok(fs.existsSync(join(work, 'test', 'guard.night.test.mjs')))
    assert.ok(!fs.existsSync(join(work, 'test', 'notes.txt')))
    fs.writeFileSync(join(extra, 'guard.night.test.mjs'), "import { test } from 'node:test'\nimport assert from 'node:assert'\ntest('guard', () => assert.equal(1, 2))\n")
    const failed = await extraTestsRunner(extra)(work)
    assert.equal(failed.ok, false)
    assert.equal(failed.stage, 'tests')
    assert.match(failed.output, /1 == 2/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('morning report shows an active interlock and handoff counts without a bus file', () => {
  const stats = crewStats([
    { at: at(0), role: 'bus', event: 'published', data: { type: 'interlock' } },
    { at: at(1), role: 'bus', event: 'interlock_on', data: {} }
  ])
  assert.deepEqual(stats.handoffs, { published: 1, completed: 0, failed: 0, reclaimed: 0, interlocks: 1, byType: { interlock: 1 } })
  const state = { started: Date.parse(at(0)), interlock: { sha: 'f'.repeat(40), since: Date.parse(at(0)) } }
  const input = { name: 'n', project: 'p', state, stats, sonar: [], tests: [], patrol: null, router: { routes: [] } }
  const md = renderMorningReport(input)
  assert.match(md, /Interlock on\*\* since .*fffffff/)
  assert.match(md, /\*\*1\*\* handoff\(s\) published \(interlock 1\)/)
  assert.match(renderDigest(input), /interlock on: main is red/)
  const quiet = renderMorningReport({ ...input, state: { started: 0 }, stats: crewStats([]) })
  assert.match(quiet, /No agent handed work to another tonight/)
  const fromBus = renderMorningReport({ ...input, state: { started: 0 }, stats: crewStats([]), bus: [{ type: 'suite.extend', status: 'open', payload: { file: 'src/a.mjs', testFile: 'a.night.test.mjs' } }] })
  assert.match(fromBus, /\*\*1\*\* handoff\(s\) published \(suite\.extend 1\) · 0 completed · 0 failed · 1 open/)
})
