import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AGENTS, agentCards, agentOf, ago, clock, compact, describeEvent, duration, feed, heroStats, inline, laneAgent, money, num,
  handoffCounts, handoffRows, isStopped, morningKpis, morningProblems, morningStatus, morningVerdict, omegaFacts, proofRows, when, parseMarkdown, pickCrew, pulse, queueView, routeRows, routerTotals, sha7, shiftClock, stamp
} from '../src/ui/crew-format.js'

const T0 = Date.UTC(2026, 11, 22, 1, 0)
const iso = minutes => new Date(T0 + minutes * 60000).toISOString()
const issue = { key: 'K', rule: 'javascript:S5850', severity: 'MAJOR', file: 'src/console.mjs', line: 126 }
const crew = (extra = {}) => ({
  id: 'night', name: 'night', started: T0, deadline: T0 + 6 * 3600000, ended: null, updated: T0 + 60000, cycle: 4, mainSha: 'abcdef1234'.repeat(4),
  lane: { current: 'sonar', since: T0 }, patrol: { state: 'auditing', batches: 12, checked: 100800, reason: null },
  stats: { resumes: 2, downtimeMs: 180000, maxGapMs: 90000, heartbeats: 250, omegaCheckpoints: 33, omegaResumes: 1, tirionCalls: 9, inputTokens: 1, outputTokens: 2, costUsd: 3, failovers: 1, failoverKinds: ['rate_limit'], mismatches: 0, basketsChecked: 100800 },
  router: { routes: [{ id: 'a', parkedUntil: iso(30), reason: 'rate_limit' }, { id: 'b', parkedUntil: null, reason: null }, { id: 'c', parkedUntil: iso(1), reason: null }],
    usage: { calls: 12, inputTokens: 15624, outputTokens: 1286, costUsd: 0.41 } },
  sonar: { total: 3, pending_approval: 1, held: 1, deferred: 1 }, tests: { total: 2, pending_approval: 2, held: 0 },
  latest: { sentinel: { event: 'suite_passed', data: { pass: 19, fail: 0, sha: 'f'.repeat(40) } }, mutation: { event: 'verified', data: { killed: 9, total: 12 } } },
  timeline: [], lastHeartbeat: iso(10), ...extra
})

test('numbers, durations and clocks read naturally', () => {
  assert.equal(num(1234567), '1,234,567')
  assert.equal(num(undefined), '0')
  assert.deepEqual([compact(999), compact(15624), compact(2000), compact(2_500_000), compact(3_000_000), compact(NaN)], ['999', '15.6k', '2k', '2.5M', '3M', '0'])
  assert.equal(money(0.405), '$0.41')
  assert.equal(money(null), '$0.00')
  assert.deepEqual([sha7('abcdef123'), sha7(null), sha7('')], ['abcdef1', '—', '—'])
  assert.deepEqual([duration(45000), duration(12 * 60000), duration(252 * 60000), duration(6 * 3600000), duration(-5)], ['45s', '12m', '4h 12m', '6h', '0s'])
  assert.deepEqual([clock(6425000), clock(-1)], ['1:47:05', '0:00:00'])
  assert.deepEqual([ago(1000), ago(125000)], ['just now', '2m ago'])
  assert.equal(stamp(iso(5), 'UTC'), '01:05:00')
  assert.equal(stamp('nope'), '')
})

test('shift clock counts elapsed of the full shift and remaining time', () => {
  const live = shiftClock(crew({ lastHeartbeat: iso(251) }), T0 + 252 * 60000)
  assert.equal(live.label, '4h 12m of 6h')
  assert.deepEqual([live.big, live.of, live.left, live.done], ['4h 12m', 'of 6h', '1:48:00 left', false])
  assert.equal(Math.round(live.pct), 70)
  const late = shiftClock(crew({ lastHeartbeat: iso(419) }), T0 + 7 * 3600000)
  assert.deepEqual([late.big, late.left, late.done, late.pct], ['6h', 'Wrapping up', true, 100])
  const ended = shiftClock(crew({ ended: T0 + 3600000 }), T0 + 5 * 3600000)
  assert.deepEqual([ended.big, ended.left, ended.remaining, ended.done], ['1h', 'Shift complete', 0, true])
  const open = shiftClock(crew({ deadline: null }), T0 + 60000)
  assert.deepEqual([open.label, open.of, open.pct], ['1m', '', 0])
})

test('pulse follows heartbeat recency', () => {
  assert.equal(pulse(crew(), T0 + 11 * 60000).tone, 'green')
  assert.equal(pulse(crew(), T0 + 11 * 60000).detail, 'Heartbeat 1m ago')
  assert.equal(pulse(crew(), T0 + 15 * 60000).label, 'Quiet')
  assert.deepEqual([pulse(crew(), T0 + 30 * 60000).tone, pulse(crew(), T0 + 30 * 60000).label], ['red', 'No signal'])
  assert.equal(pulse(crew({ lastHeartbeat: null }), T0 + 90000).tone, 'green')
  assert.equal(pulse(crew({ lastHeartbeat: null, updated: null }), T0).label, 'No signal')
  assert.deepEqual([pulse(crew({ ended: T0 }), T0).tone, pulse(crew({ ended: T0 }), T0).label], ['done', 'Shift complete'])
})

test('a shift silent for over 30 minutes is stopped, not running', () => {
  const beat = T0 + 10 * 60000
  assert.equal(isStopped(crew(), beat + 30 * 60000), false)
  assert.equal(isStopped(crew(), beat + 30 * 60000 + 1), true)
  assert.equal(isStopped(crew({ ended: T0 }), T0 + 9 * 3600000), false)
  assert.equal(isStopped(crew({ lastHeartbeat: null, updated: null }), T0 + 9 * 3600000), false)
  assert.equal(isStopped(null, T0), false)
  const stopped = pulse(crew(), T0 + 60 * 60000)
  assert.deepEqual(stopped, { tone: 'done', label: 'Stopped', detail: 'Stopped early, last heartbeat 50m ago' })
  assert.deepEqual([pulse(crew(), T0 + 17 * 60000).tone, pulse(crew(), T0 + 17 * 60000).label], ['red', 'No signal'])
  assert.deepEqual([pulse(crew(), T0 + 40 * 60000).tone, pulse(crew(), T0 + 40 * 60000).label], ['red', 'No signal'])
  assert.equal(pulse(crew({ ended: T0 }), T0 + 9 * 3600000).label, 'Shift complete')
})

test('a stopped shift freezes at its last heartbeat with no countdown', () => {
  const early = shiftClock(crew(), T0 + 60 * 60000)
  const later = shiftClock(crew(), T0 + 5 * 3600000)
  assert.deepEqual([early.big, early.left, early.remaining, early.done, early.stopped], ['10m', 'Stopped early', 0, true, true])
  assert.deepEqual([later.big, later.left, later.elapsed, later.pct], [early.big, 'Stopped early', early.elapsed, early.pct])
  assert.equal(shiftClock(crew(), T0 + 15 * 60000).stopped, false)
  assert.equal(shiftClock(crew({ ended: T0 + 3600000 }), T0 + 9 * 3600000).left, 'Shift complete')
})

test('agent cards show lane status and key metrics', () => {
  assert.deepEqual(AGENTS.map(a => a.id), ['scout', 'sentinel', 'sonar', 'mutation', 'patrol'])
  assert.deepEqual([laneAgent('patrol:audit'), laneAgent('idle'), laneAgent(undefined)], ['patrol', null, null])
  const cards = Object.fromEntries(agentCards(crew()).map(c => [c.id, c]))
  assert.equal(cards.sonar.status, 'active')
  assert.equal(cards.scout.status, 'idle')
  assert.deepEqual([cards.scout.metric, cards.scout.detail], ['abcdef1', 'Cycle 4 · exact snapshot exported'])
  assert.deepEqual([cards.sentinel.metric, cards.sentinel.detail], ['19', 'Suite green on fffffff'])
  assert.deepEqual([cards.sonar.metric, cards.sonar.unit, cards.sonar.detail], ['1', 'fix ready', '1 held · 1 deferred · 3 triaged'])
  assert.deepEqual([cards.mutation.metric, cards.mutation.unit, cards.mutation.detail], ['9/12', 'mutants killed', '2 test drafts ready · 0 held'])
  assert.deepEqual([cards.patrol.metric, cards.patrol.progress, cards.patrol.detail], ['12/73', 12 / 73, '100,800 baskets · 0 mismatches'])
  assert.equal(cards.scout.progress, null)

  const quiet = Object.fromEntries(agentCards(crew({
    lane: { current: 'patrol:repair' }, mainSha: null, latest: { sentinel: { event: 'suite_failed', data: { pass: 3, fail: 1 } }, sonar: { event: 'stale_scan' }, scout: { event: 'error' } },
    patrol: { state: 'mismatch', batches: 80 }, sonar: { pending_approval: 2 }, tests: null
  })).map(c => [c.id, c]))
  assert.deepEqual([quiet.scout.status, quiet.scout.detail], ['alert', 'Waiting for first fetch'])
  assert.deepEqual([quiet.sentinel.status, quiet.sentinel.detail], ['alert', '1 failing test'])
  assert.deepEqual([quiet.sonar.status, quiet.sonar.unit], ['alert', 'fixes ready'])
  assert.deepEqual([quiet.mutation.metric, quiet.mutation.unit], ['0', 'test drafts'])
  assert.deepEqual([quiet.patrol.status, quiet.patrol.metric], ['active', '73/73'])

  const done = Object.fromEntries(agentCards(crew({ ended: T0, latest: {}, patrol: { state: 'passed', batches: 73, checked: 613200 } })).map(c => [c.id, c]))
  assert.equal(done.sonar.status, 'done')
  assert.deepEqual([done.sentinel.metric, done.sentinel.detail], ['—', 'Waiting for main to move'])
  assert.equal(done.patrol.detail, 'All 73 batches clean · 613,200 baskets')
  const states = ['pending', 'repairing', 'rejected', 'other'].map(state => agentCards(crew({ patrol: { state, batches: 0 }, lane: {} }))[4])
  assert.deepEqual(states.map(c => c.detail), ['Waiting for the Tirion refactor', 'Tirion is refactoring the pricing rule', 'Refactor rejected · contract failed', 'Waiting'])
  assert.equal(states[2].status, 'alert')
  assert.equal(agentCards(crew({ patrol: undefined }))[4].metric, '0/73')
  assert.equal(agentCards(crew({ latest: { mutation: { event: 'rejected', data: { total: 0 } } } }))[3].unit, 'test drafts')
})

test('router, omega and hero facts', () => {
  const routes = routeRows(crew(), T0 + 5 * 60000)
  assert.deepEqual(routes.map(r => [r.id, r.parked, r.label]), [['a', true, 'Parked · rate_limit'], ['b', false, 'Available'], ['c', false, 'Available']])
  assert.equal(routes[0].detail, 'Back in 25m')
  assert.deepEqual(routeRows({}, 0), [])
  assert.deepEqual(routeRows({ router: { routes: [{ id: 'x', parkedUntil: iso(9) }] } }, T0)[0].label, 'Parked · cooldown')
  assert.deepEqual(routerTotals(crew()), { calls: 12, tokensIn: 15624, tokensOut: 1286, cost: 0.41, failovers: 1, kinds: ['rate_limit'] })
  assert.deepEqual(routerTotals({ stats: { tirionCalls: 4 } }), { calls: 4, tokensIn: 0, tokensOut: 0, cost: 0, failovers: 0, kinds: [] })
  assert.deepEqual(omegaFacts(crew()).map(f => f[1]), ['33', '1', '2', '3m', '1m', '250'])
  assert.equal(omegaFacts({})[3][1], '0s')
  const queue = [{ runId: 'night', status: 'pending_approval', decision: null }, { runId: 'night', status: 'pending_approval', decision: { status: 'approved' } }, { runId: 'other', status: 'pending_approval' }]
  assert.deepEqual(heroStats(crew(), queue), [['Restarts survived', '2'], ['Drafts ready', '1'], ['Tirion calls', '12'], ['Baskets audited', '100.8k']])
  assert.equal(heroStats({ id: 'x' }, undefined)[3][1], '0')
})

test('picking a crew prefers the requested, then running, then newest', () => {
  const crews = [{ id: 'new', ended: 1 }, { id: 'live', ended: null }]
  assert.equal(pickCrew(crews, 'new').id, 'new')
  assert.equal(pickCrew(crews, 'missing').id, 'live')
  assert.equal(pickCrew([{ id: 'a', ended: 1 }], null).id, 'a')
  assert.equal(pickCrew([], null), null)
  assert.equal(pickCrew(undefined), null)
})

test('picking skips stopped shifts and prefers the longest finished plan', () => {
  const now = T0 + 10 * 3600000
  const h = hours => T0 + hours * 3600000
  const stopped = { id: 'stopped', started: h(8), deadline: h(14), ended: null, lastHeartbeat: iso(9 * 60) }
  const running = { id: 'running', started: h(1), deadline: h(7), ended: null, lastHeartbeat: new Date(now - 60000).toISOString() }
  const newerRunning = { id: 'newer', started: h(2), deadline: h(8), ended: null, lastHeartbeat: new Date(now - 60000).toISOString() }
  const short = { id: 'short', started: h(9), deadline: h(9.1), ended: h(9.1) }
  const long = { id: 'long', started: h(3), deadline: h(9), ended: h(9) }
  const longNewer = { id: 'long2', started: h(4), deadline: h(10), ended: h(10) }
  assert.equal(pickCrew([stopped, running, newerRunning], null, now).id, 'newer')
  assert.equal(pickCrew([stopped, short, long, longNewer], null, now).id, 'long2')
  assert.equal(pickCrew([stopped, short, long], null, now).id, 'long')
  assert.equal(pickCrew([stopped, short], null, now).id, 'short')
  assert.equal(pickCrew([stopped], null, now).id, 'stopped')
  assert.equal(pickCrew([stopped, running], 'stopped', now).id, 'stopped')
  assert.equal(pickCrew([stopped, long], null).id, 'long')
})

const ev = (role, event, data = {}) => describeEvent({ at: iso(0), role, event, data })

test('timeline rows become human sentences with crew chips', () => {
  const cases = [
    [ev('review', 'request_changes', { issue, risk: 'medium' }), 'Sonar Fixer', 'Reviewer requested changes on src/console.mjs:126', 'Risk medium', 'red'],
    [ev('review', 'approve', { issue, risk: 'low' }), 'Sonar Fixer', 'Reviewer approved src/console.mjs:126', 'Risk low', 'green'],
    [ev('finalReview', 'started', { issue }), 'Sonar Fixer', 'Final review of src/console.mjs:126', 'Adversarial second opinion', ''],
    [ev('review', 'started', { issue }), 'Sonar Fixer', 'Tirion reviewer inspecting src/console.mjs:126'],
    [ev('omega', 'resume', { next: ['appeal'], issue }), 'Omega', 'Omega resumed at appeal', 'src/console.mjs:126', 'amber'],
    [ev('omega', 'resume', {}), 'Omega', 'Omega resumed at checkpoint', 'sample/pricing.js'],
    [ev('omega', 'finished', { step: 7, file: 'src/a.mjs' }), 'Omega', 'Omega workflow complete', '7 durable steps · src/a.mjs'],
    [ev('omega', 'finished', { step: 1 }), 'Omega', 'Omega workflow complete', '1 durable step'],
    [ev('omega', 'checkpoint_reset', { reason: 'stale' }), 'Omega', 'Omega reset a stale checkpoint', 'stale'],
    [ev('tirion', 'failover', { kind: 'rate_limit', route: 'tirion-a', parkedUntil: iso(30) }), 'Tirion', 'Tirion route parked: rate_limit', null, 'red'],
    [ev('tirion', 'call', { role: 'repair', model: 'claude-sonnet', inputTokens: 15624, outputTokens: 1286, ms: 12722 }), 'Tirion', 'Tirion call · repair', 'claude-sonnet · 15.6k in / 1.3k out · 12.7s'],
    [ev('tirion', 'call', {}), 'Tirion', 'Tirion call · agent', ' · 0 in / 0 out · 0.0s'],
    [ev('mutation', 'verified', { file: 'src/a.mjs', killed: 9, total: 12, score: 0.75 }), 'Mutation Hunter', 'Mutation Hunter: tests killed 9/12 mutants', 'src/a.mjs · score 75%', 'green'],
    [ev('mutation', 'rejected', { file: 'src/a.mjs', stage: 'mutation', killed: 3, total: 12 }), 'Mutation Hunter', 'Mutation Hunter: tests rejected at mutation', 'src/a.mjs · 3/12 killed'],
    [ev('mutation', 'rejected', { file: 'src/a.mjs', stage: 'safety', total: 0 }), 'Mutation Hunter', 'Mutation Hunter: tests rejected at safety', 'src/a.mjs'],
    [ev('mutation', 'coverage', { pct: 81.2, linesHit: 812, linesFound: 1000, files: 1 }), 'Mutation Hunter', 'Coverage measured · 81.2%', '812 of 1,000 lines across 1 file'],
    [ev('mutation', 'target', { file: 'src/a.mjs', uncovered: 7, retry: true }), 'Mutation Hunter', 'Mutation Hunter targeting src/a.mjs', '7 uncovered lines · retry'],
    [ev('mutation', 'skip', { file: 'src/gone.mjs', reason: 'File not present locally' }), 'Mutation Hunter', 'Mutation Hunter skipped src/gone.mjs', 'File not present locally'],
    [ev('write', 'started', { file: 'src/a.mjs' }), 'Mutation Hunter', 'Tirion writing tests for src/a.mjs'],
    [ev('appeal', 'revising', { file: 'src/a.mjs', stage: 'mutation' }), 'Mutation Hunter', 'Tirion revising after failed mutation', 'src/a.mjs'],
    [ev('appeal', 'revising', { issue, verdict: 'request_changes' }), 'Sonar Fixer', 'Tirion revising after reviewer feedback'],
    [ev('appeal', 'revising', {}), 'Counterexample Patrol', 'Tirion revising after failed checks'],
    [ev('appeal', 'started', {}), 'Counterexample Patrol', 'Appeal round on sample/pricing.js'],
    [ev('repair', 'started', { issue }), 'Sonar Fixer', 'Tirion repairing src/console.mjs:126', 'javascript:S5850'],
    [ev('repair', 'started', {}), 'Counterexample Patrol', 'Tirion repairing sample/pricing.js', 'Behavior-preserving refactor'],
    [ev('challenge', 'verified', { issue, stage: 'tests' }), 'Sonar Fixer', 'Isolated checks passed · src/console.mjs:126', 'Stage tests', 'green'],
    [ev('reverify', 'verified', { issue }), 'Sonar Fixer', 'Isolated checks passed · src/console.mjs:126', 'Stage tests'],
    [ev('reverify', 'rejected', { issue, stage: 'syntax' }), 'Sonar Fixer', 'Verification failed at syntax', 'src/console.mjs:126', 'red'],
    [ev('reverify', 'rejected', { issue }), 'Sonar Fixer', 'Verification failed at tests'],
    [ev('challenge', 'equivalent', { checked: 128 }), 'Counterexample Patrol', 'Behavior matched on 128 contract baskets'],
    [ev('verify', 'equivalent', { checked: 1 }), 'Counterexample Patrol', 'Behavior matched on 1 contract baskets'],
    [ev('challenge', 'rejected', { witness: { input: { subtotal: 34.99 }, before: 0, after: 5 } }), 'Counterexample Patrol', 'Counterexample found', '$34.99 basket · $0 became $5'],
    [ev('patrol', 'batch', { index: 11, total: 100800 }), 'Counterexample Patrol', 'Patrol batch 12/73 clean', '100,800 baskets audited'],
    [ev('patrol', 'candidate', { contractBaskets: 128 }), 'Counterexample Patrol', 'Patrol refactor accepted', '128 contract baskets matched'],
    [ev('patrol', 'mismatch', { witness: { input: { subtotal: 50 }, before: 0, after: 5 } }), 'Counterexample Patrol', 'Patrol found a price mismatch', '$50 basket · $0 → $5'],
    [ev('patrol', 'mismatch', {}), 'Counterexample Patrol', 'Patrol found a price mismatch', 'Refactor held'],
    [ev('scout', 'main_moved', { from: null, to: 'abcdef1234' }), 'Scout', 'Scout: main moved to abcdef1', 'First snapshot of the night'],
    [ev('scout', 'main_moved', { from: '1234567890', to: 'abcdef1234' }), 'Scout', 'Scout: main moved to abcdef1', 'from 1234567'],
    [ev('scout', 'started', {}), 'Scout', 'Scout reading pricing boundaries'],
    [ev('scout', 'error', { message: 'fetch failed' }), 'Scout', 'Scout error', 'fetch failed', 'red'],
    [ev('report', 'error', {}), 'Shift', 'Shift error', 'See local log'],
    [ev('sentinel', 'suite_passed', { pass: 19, sha: 'f'.repeat(40) }), 'Sentinel', 'Sentinel: suite green · 19 passed', 'on fffffff', 'green'],
    [ev('sentinel', 'suite_failed', { fail: 2 }), 'Sentinel', 'Sentinel: suite failed · 2 failures', 'on —', 'red'],
    [ev('sonar', 'poll', { total: 10, baseline: 'OK', revision: 'abcdef1234' }), 'Sonar Fixer', 'SonarQube polled · 10 open issues', 'Gate OK · rev abcdef1'],
    [ev('sonar', 'poll', { total: 1 }), 'Sonar Fixer', 'SonarQube polled · 1 open issue', 'Gate ? · rev —'],
    [ev('sonar', 'stale_scan', {}), 'Sonar Fixer', 'Stale SonarQube scan blocked'],
    [ev('sonar', 'other', {}), 'Sonar Fixer', 'sonar · other'],
    [ev('triage', 'plan', { selected: 1, total: 10 }), 'Sonar Fixer', 'Triage ranked 1 of 10 issues', '0 retries · 0 skipped'],
    [ev('triage', 'router_cooldown', { kind: 'rate_limit', skipped: 2 }), 'Sonar Fixer', 'Triage paused for Tirion cooldown', 'rate_limit · 2 issues wait', 'amber'],
    [ev('triage', 'skip', { issue, reason: 'gone' }), 'Sonar Fixer', 'Triage skipped src/console.mjs:126', 'gone'],
    [ev('triage', 'other_thing', {}), 'Sonar Fixer', 'triage · other thing'],
    [ev('shift', 'start', { hours: 6, lanes: ['a', 'b'] }), 'Shift', 'Night shift started', '6h shift · 2 lanes on duty'],
    [ev('shift', 'start', {}), 'Shift', 'Night shift started', '0 lanes on duty'],
    [ev('shift', 'resume', { boot: 2, gapMs: 120000 }), 'Shift', 'Shift restarted (boot 2)', 'Back after 2m offline · Omega resumes in-flight work', 'amber'],
    [ev('shift', 'cycle', { index: 3, remainingMin: 200 }), 'Shift', 'Cycle 3 began', '200 min remaining'],
    [ev('shift', 'handoff', { from: 'sonar', reason: 'no work due' }), 'Shift', 'Sonar Fixer handed off to Mutation Hunter', 'no work due'],
    [ev('shift', 'handoff', { from: 'mutation' }), 'Shift', 'Mutation Hunter handed off to Sonar Fixer', 'No work due'],
    [ev('shift', 'handoff', { from: 'odd' }), 'Shift', 'odd handed off to Sonar Fixer'],
    [ev('shift', 'stopping', { signal: 'SIGTERM' }), 'Shift', 'Shift stopping', 'Signal SIGTERM'],
    [ev('shift', 'stopping', {}), 'Shift', 'Shift stopping', 'Signal received'],
    [ev('shift', 'ended', { cycles: 72, boots: 1 }), 'Shift', 'Shift complete', '72 cycles · 1 boot'],
    [ev('shift', 'finding', { issue, attempt: 2 }), 'Sonar Fixer', 'Sonar Fixer picked javascript:S5850', 'src/console.mjs:126 · MAJOR · attempt 2'],
    [ev('shift', 'finding', {}), 'Shift', 'Sonar Fixer picked an issue', ''],
    [ev('release', 'draft_ready', { issue, verdict: 'approve' }), 'Sonar Fixer', 'Fix ready for review: javascript:S5850 src/console.mjs:126', 'Reviewer approve', 'green'],
    [ev('release', 'draft_ready', { issue }), 'Sonar Fixer', 'Fix ready for review: javascript:S5850 src/console.mjs:126', 'Reviewer approved'],
    [ev('release', 'draft_ready', { file: 'src/a.mjs', killed: 10, total: 12 }), 'Mutation Hunter', 'Test draft ready: src/a.mjs', '10/12 mutants killed'],
    [ev('release', 'held', { issue, stage: 'syntax' }), 'Sonar Fixer', 'Held javascript:S5850 src/console.mjs:126', 'Stopped at syntax', 'red'],
    [ev('release', 'held', { lane: 'patrol', reason: 'counterexample' }), 'Counterexample Patrol', 'Held patrol refactor', 'counterexample'],
    [ev('release', 'held', {}), 'Release', 'Held draft', 'Stopped at review'],
    [ev('release', 'deferred', { file: 'src/a.mjs', kind: 'rate_limit', retryAfter: iso(30) }), 'Mutation Hunter', 'Deferred tests for src/a.mjs', null, 'amber'],
    [ev('release', 'deferred', { issue }), 'Sonar Fixer', 'Deferred javascript:S5850 src/console.mjs:126', 'will retry'],
    [ev('tests', 'whatever', {}), 'Mutation Hunter', 'tests · whatever'],
    [ev('mystery', 'thing', {}), 'Shift', 'mystery · thing']
  ]
  for (const [row, agent, title, detail, status] of cases) {
    assert.equal(row.agent, agent, title)
    assert.equal(row.title, title)
    if (typeof detail === 'string') assert.equal(row.detail, detail, title)
    if (status !== undefined) assert.equal(row.status, status, title)
  }
  assert.match(ev('tirion', 'failover', { kind: 'rate_limit', route: 'tirion-a', parkedUntil: iso(30) }).detail, /^tirion-a · until \d\d:\d\d:\d\d$/)
  assert.equal(ev('tirion', 'failover', {}).title, 'Tirion route parked: error')
  assert.match(ev('release', 'deferred', { file: 'x', kind: 'rate_limit', retryAfter: iso(30) }).detail, /^rate_limit · retry at /)
  assert.equal(agentOf({ role: 'patrol', data: {} }).tone, 'rose')
  assert.equal(agentOf({ role: 'shift' }).name, 'Shift')
})

test('feed is newest first and capped', () => {
  const timeline = Array.from({ length: 80 }, (_, i) => ({ at: iso(i), role: 'shift', event: 'cycle', data: { index: i } }))
  const rows = feed({ timeline })
  assert.equal(rows.length, 60)
  assert.equal(rows[0].title, 'Cycle 79 began')
  assert.equal(rows[0].at, iso(79))
  assert.deepEqual(feed({}), [])
  assert.equal(feed({ timeline }, 2).length, 2)
})

test('markdown subset parses headings, bullets, paragraphs and inline marks', () => {
  assert.deepEqual(inline('a **b** `c` _d_ snake_case_name'), [
    { type: 'text', text: 'a ' }, { type: 'strong', text: 'b' }, { type: 'text', text: ' ' }, { type: 'code', text: 'c' },
    { type: 'text', text: ' ' }, { type: 'em', text: 'd' }, { type: 'text', text: ' snake_case_name' }])
  assert.deepEqual(inline('<img src=x onerror=alert(1)>'), [{ type: 'text', text: '<img src=x onerror=alert(1)>' }])
  const blocks = parseMarkdown('# Title\n\nline one\nline **two**\n- a\n* b\n## Sub\n### Deep\ntext\n\n- c\n')
  assert.deepEqual(blocks.map(b => b.type), ['h1', 'p', 'ul', 'h2', 'h3', 'p', 'ul'])
  assert.deepEqual(blocks[1].parts, [{ type: 'text', text: 'line one' }, { type: 'break' }, { type: 'text', text: 'line ' }, { type: 'strong', text: 'two' }])
  assert.deepEqual(blocks[2].items, [[{ type: 'text', text: 'a' }], [{ type: 'text', text: 'b' }]])
  assert.deepEqual(parseMarkdown(null), [])
})

test('queue rows describe test drafts and reviewed Sonar fixes', () => {
  const tests = queueView({ kind: 'tests', file: 'src/a.mjs', testFile: 'a.night.test.mjs', status: 'pending_approval', coverage: 77.4,
    verification: { ok: true, stage: 'mutation', killed: 10, total: 12, survivors: [{ line: 27, from: '2', to: '3' }, { line: null, from: 'a', to: 'b' }] } })
  assert.deepEqual(tests.badge, { text: 'Killed 10/12 mutants · 83%', tone: 'green' })
  assert.equal(tests.subtitle, 'Tests for src/a.mjs · coverage was 77.4%')
  assert.deepEqual(tests.notes, ['Survivor · line 27: 2 → 3', 'Survivor · line ?: a → b'])
  assert.deepEqual([tests.status.label, tests.canDecide, tests.kind], ['Ready', true, 'Mutation Hunter'])
  const failed = queueView({ kind: 'tests', file: 'f', testFile: 't', status: 'held', coverage: null, verification: { ok: false, stage: 'worker', killed: 0, total: 0 } })
  assert.deepEqual([failed.badge.text, failed.badge.tone, failed.status.label, failed.canDecide, failed.subtitle], ['Stopped at worker', 'red', 'Held', false, 'Tests for f'])
  const sonar = queueView({ kind: 'sonar', issue: { rule: 'S1', file: 'x.mjs', line: 3, severity: 'MAJOR', message: 'msg' }, status: 'pending_approval',
    verification: { ok: true }, review: { verdict: 'approve', risk: 'low', notes: 'clean' }, decision: { status: 'approved' } })
  assert.deepEqual([sonar.title, sonar.subtitle, sonar.badge.text, sonar.badge.tone, sonar.status.label, sonar.notes], ['S1 · x.mjs:3', 'MAJOR · msg', 'Reviewer approved · risk low', 'green', 'Approved', ['clean']])
  const changes = queueView({ issue: { rule: 'S1', file: 'x', line: null, severity: 'MINOR', message: '' }, status: 'deferred', retryAfter: iso(60),
    verification: { ok: false, stage: 'review' }, review: { verdict: 'request_changes' }, decision: { status: 'rejected' } }, T0)
  assert.deepEqual([changes.title, changes.badge.text, changes.badge.tone, changes.status.label, changes.notes], ['S1 · x:?', 'Reviewer requested changes', 'amber', 'Rejected', ['Verification stopped at review']])
  const states = ['held', 'deferred', 'resolved_upstream', 'odd'].map(status => queueView({ issue: { rule: 'r', file: 'f' }, status, verification: { ok: true }, review: null }, T0))
  assert.deepEqual(states.map(s => s.status.label), ['Held', 'Deferred', 'Resolved upstream', 'Held'])
  assert.deepEqual([states[0].badge.text, states[0].badge.tone], ['Reviewer not reached', ''])
  const later = queueView({ issue: { rule: 'r', file: 'f' }, status: 'deferred', retryAfter: iso(60), verification: { ok: true } }, T0)
  assert.match(later.status.label, /^Deferred · retry \d\d:\d\d:\d\d$/)
})

test('morning verdict summarises hours, silence, restarts and drafts in one line', () => {
  const done = crew({ ended: T0 + 6 * 3600000, stats: { spanMs: 6 * 3600000, maxGapMs: 4 * 60000, resumes: 1 }, sonar: { pending_approval: 5 }, tests: { pending_approval: 3 } })
  assert.equal(morningVerdict(done), '6.0 h unattended, 0 silent gaps over 6 min, 1 restart, 8 drafts ready')
  const rough = crew({ stats: { spanMs: 5400000, maxGapMs: 14.5 * 60000, resumes: 3 }, sonar: { pending_approval: 1 }, tests: {} })
  assert.equal(morningVerdict(rough), '1.5 h unattended, longest silence 14.5 min, 3 restarts, 1 draft ready')
  const edge = crew({ stats: { spanMs: 3600000, maxGapMs: 6 * 60000, resumes: 0 }, sonar: undefined, tests: undefined })
  assert.equal(morningVerdict(edge), '1.0 h unattended, 0 silent gaps over 6 min, 0 restarts, 0 drafts ready')
})

test('morning verdict falls back to the clock when the log span is unknown', () => {
  const noSpan = crew({ ended: T0 + 2 * 3600000, stats: {}, sonar: {}, tests: {} })
  assert.equal(morningVerdict(noSpan), '2.0 h unattended, 0 silent gaps over 6 min, 0 restarts, 0 drafts ready')
  assert.equal(morningVerdict({ id: 'x' }), '0.0 h unattended, 0 silent gaps over 6 min, 0 restarts, 0 drafts ready')
})

test('morning status, kpis, proof and times', () => {
  assert.deepEqual(morningStatus(crew({ ended: T0 + 3600000 }), T0), { tone: 'green', label: 'Shift complete', endLabel: 'Ended', endAt: T0 + 3600000 })
  const running = morningStatus(crew({ lastHeartbeat: iso(251) }), T0 + 252 * 60000)
  assert.deepEqual([running.tone, running.label, running.endLabel], ['amber', 'Running · 1:48:00 left', 'Due'])
  assert.equal(morningStatus(crew({ lastHeartbeat: iso(251), deadline: T0 + 252 * 60000 }), T0 + 253 * 60000).label, 'Running · wrapping up')
  const stopped = morningStatus(crew({ lastHeartbeat: iso(10) }), T0 + 300 * 60000)
  assert.deepEqual([stopped.tone, stopped.label, stopped.endLabel], ['red', 'Stopped early', 'Last heartbeat'])
  const kpis = morningKpis(crew({ stats: { handoffs: { published: 4 }, mismatches: 1, resumes: 2, basketsChecked: 2500, tirionCalls: 3 } }))
  assert.deepEqual(kpis.map(k => k.label), ['Drafts ready', 'Held', 'Handoffs between agents', 'Baskets audited', 'Tirion calls', 'Restarts survived'])
  assert.deepEqual(kpis.map(k => k.value), ['3', '1', '4', '100.8k', '12', '2'])
  assert.equal(kpis[3].note, '1 mismatch')
  assert.deepEqual(proofRows(crew()), [['Observed', '0.2 h'], ['Longest silence', '1.5 min'], ['Heartbeats', '250'], ['Restarts survived', '2'], ['Downtime', '3 min']])
  assert.equal(when(T0, 'UTC'), '22 Dec, 01:00')
  assert.equal(when(0), '—')
})

test('morning problems list held, deferred, failed handoffs, errors and restarts', () => {
  const queue = [
    { runId: 'night', key: 'S1', kind: 'sonar', issue: { rule: 'S1', file: 'y.mjs', line: 2, severity: 'MAJOR', message: 'm' }, status: 'held', verification: { ok: false, stage: 'tests' }, review: null },
    { runId: 'night', key: 'S2', kind: 'sonar', issue: { rule: 'S2', file: 'z.mjs', line: 3, severity: 'MINOR', message: 'm' }, status: 'deferred', verification: { ok: false, stage: 'tests' }, review: null },
    { runId: 'night', key: 'S3', kind: 'sonar', issue: { rule: 'S3', file: 'w.mjs', line: 4, severity: 'MINOR', message: 'm' }, status: 'pending_approval', verification: { ok: true }, review: null },
    { runId: 'other', key: 'S4', kind: 'sonar', issue: { rule: 'S4', file: 'v.mjs', line: 5, severity: 'MINOR', message: 'm' }, status: 'held', verification: { ok: false, stage: 'tests' }, review: null }
  ]
  const bus = { total: 2, recent: [{ id: 't1', type: 'sonar.retry', status: 'failed', result: { reason: 'no draft' } }, { id: 't2', type: 'x', status: 'done' }] }
  const problems = morningProblems(crew({ bus, failovers: 0, stats: { resumes: 1, downtimeMs: 180000, errors: [{ at: iso(5), role: 'scout', message: 'boom' }], failovers: 1, failoverKinds: ['rate_limit'] },
    patrol: { state: 'mismatch', reason: 'price differs' } }), queue)
  assert.deepEqual(problems.map(p => p.title), ['Held · S1 · y.mjs:2', 'Deferred · S2 · z.mjs:3', 'Handoff failed · sonar.retry', 'Error · scout', 'Shift restarted 1 time', 'Tirion failed over 1 time', 'Patrol mismatch'])
  assert.equal(problems[0].detail, 'Verification stopped at tests')
  assert.equal(problems[2].detail, 'no draft')
  assert.match(problems[3].detail, /boom$/)
  assert.equal(problems[4].detail, '3m offline · Omega resumed in-flight work')
  const counted = morningProblems(crew({ stats: {} }), [])
  assert.deepEqual(counted.map(p => p.title), ['1 item held', '1 item deferred'])
  assert.deepEqual(morningProblems(crew({ stats: {}, sonar: {}, tests: {} })), [])
})

test('handoff rows and counts come from the bus summary', () => {
  const bus = { total: 3, byType: { 'tests.request': 2, regression: 1 }, recent: [
    { id: 't1', type: 'tests.request', from: 'sonar', to: 'mutation', cause: 'reviewer wanted tests', status: 'done', key: 'k' },
    { id: 't2', type: 'regression', from: null, to: 'supervisor', status: 'failed', result: { reason: 'nope' }, key: 'k2' },
    { id: 't3', type: 'suite.extend', from: 'supervisor', to: 'sentinel', status: 'open', payload: { file: 'a.mjs' }, key: 'k3' }
  ] }
  const rows = handoffRows(crew({ bus }))
  assert.deepEqual(rows.map(r => [r.route, r.detail, r.status, r.tone]), [
    ['Sonar Fixer → Mutation Hunter', 'reviewer wanted tests', 'done', 'green'],
    ['supervisor → supervisor', 'nope', 'failed', 'red'],
    ['supervisor → Sentinel', 'a.mjs', 'open', 'amber']
  ])
  assert.deepEqual(handoffCounts(crew({ bus })), [{ type: 'tests.request', count: 2 }, { type: 'regression', count: 1 }])
  assert.deepEqual(handoffCounts(crew({ stats: { handoffs: { byType: { interlock: 1 } } } })), [{ type: 'interlock', count: 1 }])
  assert.deepEqual([handoffRows(crew()), handoffCounts(crew())], [[], []])
})

test('queueView labels issues merged into a combined draft', async () => {
  const { queueView } = await import('../src/ui/crew-format.js')
  const view = queueView({ kind: 'sonar', status: 'merged', issue: { rule: 'javascript:S8786', file: 'src/a.mjs', line: 3, message: 'm' }, verification: {} }, Date.now())
  assert.equal(view.status.label, 'Fixed in a combined draft')
  assert.equal(view.status.tone, 'green')
})
