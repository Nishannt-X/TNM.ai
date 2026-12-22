import { test } from 'node:test'
import assert from 'node:assert/strict'
import { crewStats, failureLine, laneOrder, parseArgs, renderDigest, renderMorningReport, summarizeQueue } from '../src/night-shift.mjs'
import { inspectCrewLog } from '../src/evidence.mjs'

const at = ms => new Date(Date.UTC(2026, 11, 22) + ms).toISOString()

test('parseArgs reads flags and rejects bad input', () => {
  assert.deepEqual(parseArgs(['n1', '--hours', '0.5', '--tick-ms', '2000', '--heartbeat-ms', '1000', '--no-patrol']),
    { name: 'n1', hours: 0.5, tickMs: 2000, heartbeatMs: 1000, patrol: false, project: process.env.SONAR_PROJECT_KEY || 'Nishannt-X_TNM.ai' })
  assert.equal(parseArgs(['n2']).hours, 6)
  assert.throws(() => parseArgs([]), /Usage/)
  assert.throws(() => parseArgs(['../x']), /Usage/)
  assert.throws(() => parseArgs(['n', '--bogus']), /Unknown flag/)
  assert.throws(() => parseArgs(['n', '--hours', '0']), /Invalid timing/)
})

test('laneOrder alternates model-heavy lanes', () => {
  assert.deepEqual(laneOrder(1), ['sonar', 'mutation'])
  assert.deepEqual(laneOrder(2), ['mutation', 'sonar'])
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
