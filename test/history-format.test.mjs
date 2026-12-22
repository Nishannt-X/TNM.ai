import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { TABS, TOOLS_TAB, TRIAL_BELOW, historyRows, isWaiting, labRun, modeName, olderDrafts, pickMorning, plannedMs, resolveRoute, shortId, typeOfRun, typeOfShift } from '../src/ui/history-format.js'
import { HOUR, T0, emptyCrew, finishedCrew, iso, runningCrew } from './night-fixtures.mjs'

const DAY = 24 * HOUR
const NOW = T0 + 252 * 60000

// A version 1 night shift, as the console projects it.
const v1 = (extra = {}) => ({
  id: 'v1-night', name: 'v1-night', started: T0 - 2 * DAY, deadline: T0 - 2 * DAY + 6 * HOUR, ended: T0 - 2 * DAY + 6 * HOUR, updated: T0 - 2 * DAY + 6 * HOUR,
  lastHeartbeat: new Date(T0 - 2 * DAY + 6 * HOUR).toISOString(), stats: { spanMs: 6 * HOUR }, sonar: { total: 3, pending_approval: 2, held: 1 }, tests: { total: 1, pending_approval: 1 },
  patrol: { checked: 0 }, ...extra
})
const single = (extra = {}) => ({ id: 'web-1234567890', mode: 'demo', started: T0 - DAY, events: [], source: '', candidate: null, patch: null, report: null, decision: null, ...extra })
const event = (minutes, role, name, data = {}) => ({ at: iso(minutes), role, event: name, data })
const draft = (extra = {}) => ({ runId: 'v1-night', key: 'S1', kind: 'sonar', status: 'pending_approval', decision: null, ...extra })
const rowOf = (rows, id) => rows.find(row => row.id === id)

test('the bar has exactly four tabs in order, and Tools lives outside it', () => {
  assert.deepEqual(TABS.map(tab => [tab.route, tab.label]), [['crew', 'Night Shift'], ['reports', 'Morning report'], ['contracts', 'Contracts'], ['runs', 'History']])
  assert.deepEqual([TOOLS_TAB.route, TOOLS_TAB.hash, TOOLS_TAB.label], ['branch', 'tools', 'Tools'])
})

test('every old address still resolves, and Overview redirects', () => {
  const crews = [{ id: 'c1' }]
  const runs = [{ id: 'web-1' }]
  const route = (hash, data = { crews, runs }) => resolveRoute(hash, data)
  assert.deepEqual(route('#overview'), { route: 'crew', id: null, agent: null, replace: '#crew' })
  assert.deepEqual(route('#overview', { crews: [], runs }), { route: 'runs', id: null, agent: null, replace: '#runs' })
  assert.deepEqual(route('#overview/anything'), { route: 'crew', id: null, agent: null, replace: '#crew' })
  assert.deepEqual(route('#tools'), { route: 'branch', id: null, agent: null, replace: null })
  assert.deepEqual(route('#crew'), { route: 'crew', id: null, agent: null, replace: null })
  assert.deepEqual(route('#crew/c1/fixer'), { route: 'crew', id: 'c1', agent: 'fixer', replace: null })
  assert.deepEqual(route('#reports'), { route: 'reports', id: null, agent: null, replace: null })
  assert.deepEqual(route('#reports/web-1'), { route: 'reports', id: 'web-1', agent: null, replace: null })
  assert.deepEqual(route('#contracts'), { route: 'contracts', id: null, agent: null, replace: null })
  assert.deepEqual(route('#runs'), { route: 'runs', id: null, agent: null, replace: null })
  assert.deepEqual(route('#runs/web-1'), { route: 'runs', id: 'web-1', agent: null, replace: null })
  // A shift named under History opens in the shift view.
  assert.deepEqual(route('#runs/c1'), { route: 'crew', id: 'c1', agent: null, replace: '#crew/c1' })
  assert.deepEqual(route('#runs/missing'), { route: 'runs', id: 'missing', agent: null, replace: null })
})

test('an empty or unknown address lands on the shift, or on History when nothing is a shift', () => {
  assert.equal(resolveRoute('', { crews: [{ id: 'c1' }], runs: [] }).route, 'crew')
  assert.equal(resolveRoute('#nonsense', { crews: [{ id: 'c1' }], runs: [] }).route, 'crew')
  assert.equal(resolveRoute('', { crews: [], runs: [] }).route, 'runs')
  assert.equal(resolveRoute(undefined).route, 'runs')
  assert.equal(resolveRoute('#nonsense').replace, null)
})

test('a shift planned for under 3 hours is a trial', () => {
  assert.equal(TRIAL_BELOW, 3 * HOUR)
  assert.equal(typeOfShift({ started: T0, deadline: T0 + 6 * HOUR }), 'Night shift')
  assert.equal(typeOfShift({ started: T0, deadline: T0 + 3 * HOUR }), 'Night shift')
  assert.equal(typeOfShift({ started: T0, deadline: T0 + 3 * HOUR - 1 }), 'Trial')
  assert.equal(typeOfShift({ started: T0, deadline: T0 + HOUR }), 'Trial')
  assert.equal(typeOfShift({ started: T0, deadline: null }), 'Night shift')
  assert.equal(plannedMs({ started: T0, deadline: T0 - 1 }), 0)
})

test('single jobs get a plain type label', () => {
  assert.deepEqual(['demo', 'live', 'patrol', 'night', 'triage', 'other'].map(typeOfRun), ['Demo', 'Single repair', 'Pricing patrol', 'Issue triage', 'Issue triage', 'Single repair'])
  assert.equal(modeName('live'), 'Live repair')
  assert.equal(modeName('x'), 'Single run')
  assert.equal(shortId('web-1234567890abcdef'), 'web-12345678')
  assert.equal(shortId('plain'), 'plain')
})

test('history lists night shifts of both versions and single jobs together, newest first', () => {
  const day2 = runningCrew({ id: 'v2-live', name: 'Corner Shop night' })
  const trial = emptyCrew({ id: 'trial', name: 'trial', started: T0 - 3 * HOUR, deadline: T0 - HOUR, ended: T0 - HOUR })
  const rows = historyRows({ crews: [v1(), trial, day2], runs: [single(), single({ id: 'web-newer', started: T0 + 60000 })], queue: [], now: NOW, timeZone: 'UTC' })
  assert.deepEqual(rows.map(r => r.id), ['web-newer', 'v2-live', 'trial', 'web-1234567890', 'v1-night'])
  assert.deepEqual(rows.map(r => r.kind), ['single', 'shift', 'shift', 'single', 'shift'])
  assert.deepEqual(rows.map(r => r.href), ['#runs/web-newer', '#crew/v2-live', '#crew/trial', '#runs/web-1234567890', '#crew/v1-night'])
  assert.deepEqual(rows.map(r => r.type), ['Demo', 'Night shift', 'Trial', 'Demo', 'Night shift'])
  assert.match(rowOf(rows, 'v2-live').date, /^22 Dec,? 01:00$/)
  assert.equal(rowOf(rows, 'v2-live').name, 'Corner Shop night')
  assert.equal(rowOf(rows, 'web-newer').name, 'web-newer')
  for (const row of rows) {
    assert.deepEqual(Object.keys(row.status).sort(), ['label', 'tone'])
    assert.ok(row.name && row.type && row.date && row.length && row.results, row.id)
    assert.equal(/NaN|undefined/.test(JSON.stringify(row)), false, row.id)
  }
  assert.deepEqual(historyRows(), [])
})

test('shift status is Running, Finished, Stopped early or Waiting for review', () => {
  const live = runningCrew({ id: 'live' })
  const done = finishedCrew({ id: 'done', contracts: [], started: T0 - DAY, deadline: T0 - DAY + 6 * HOUR, ended: T0 - DAY + 6 * HOUR })
  const rule = finishedCrew({ id: 'rule', started: T0 - DAY + 1000, deadline: T0 - DAY + 1000 + 6 * HOUR, ended: T0 - DAY + 6 * HOUR })
  const drafts = v1({ id: 'drafts' })
  const rows = historyRows({ crews: [live, done, rule, drafts], queue: [draft({ runId: 'drafts' })], now: NOW })
  assert.deepEqual(rows.map(r => [r.id, r.status.label, r.status.tone]), [
    ['live', 'Running', 'green'], ['rule', 'Waiting for review', 'amber'], ['done', 'Finished', ''], ['drafts', 'Waiting for review', 'amber']])
  // The same v1 shift is Finished once nothing waits, and a decided draft does not wait.
  assert.equal(rowOf(historyRows({ crews: [drafts], queue: [], now: NOW }), 'drafts').status.label, 'Finished')
  assert.equal(rowOf(historyRows({ crews: [drafts], queue: [draft({ runId: 'drafts', decision: { status: 'approved' } })], now: NOW }), 'drafts').status.label, 'Finished')
  // Silent for over 30 minutes without ending means it stopped early, even if drafts wait.
  const quiet = rowOf(historyRows({ crews: [live, v1({ id: 'cut', ended: null })], queue: [draft({ runId: 'cut' })], now: T0 + 400 * 60000 }), 'live')
  assert.deepEqual(quiet.status, { label: 'Stopped early', tone: 'red' })
  assert.equal(rowOf(historyRows({ crews: [v1({ id: 'cut', ended: null })], queue: [draft({ runId: 'cut' })], now: T0 }), 'cut').status.label, 'Stopped early')
})

test('shift length and results are short and plain', () => {
  const live = runningCrew({ id: 'live' })
  const rows = historyRows({ crews: [live, finishedCrew({ id: 'done', contracts: [], started: T0 - DAY, deadline: T0 - DAY + 6 * HOUR, ended: T0 - DAY + 6 * HOUR }), v1()], now: NOW })
  assert.equal(rowOf(rows, 'live').length, '4h 12m')
  assert.equal(rowOf(rows, 'done').length, '6h')
  assert.equal(rowOf(rows, 'v1-night').length, '6h')
  assert.equal(rowOf(rows, 'live').results, '5 changes accepted, 3 bugs found')
  assert.equal(rowOf(rows, 'done').results, '2 changes accepted, 2 bugs found')
  assert.equal(rowOf(rows, 'v1-night').results, '3 drafts ready, 1 held')
  assert.equal(rowOf(historyRows({ crews: [emptyCrew({ id: 'fresh' })], now: T0 + 60000 }), 'fresh').results, 'No changes yet')
  assert.equal(rowOf(historyRows({ crews: [emptyCrew({ id: 'over', ended: T0 + HOUR })], now: NOW }), 'over').results, 'No changes')
  assert.equal(rowOf(historyRows({ crews: [v1({ id: 'bare', sonar: {}, tests: {} })], now: NOW }), 'bare').results, 'No changes')
})

test('single jobs read plainly: running, quiet, waiting, decided and held', () => {
  const now = T0 + 10 * 60000
  const runs = [
    single({ id: 'run', events: [event(8, 'scout', 'started')] }),
    single({ id: 'quiet', events: [event(1, 'scout', 'started')] }),
    single({ id: 'review', mode: 'live', patch: 'diff', events: [event(1, 'release', 'review')] }),
    single({ id: 'nopatch', mode: 'live', events: [event(1, 'release', 'review')] }),
    single({ id: 'approved', mode: 'live', patch: 'diff', decision: { status: 'approved', at: iso(5) }, events: [event(1, 'release', 'review')] }),
    single({ id: 'rejected', mode: 'live', patch: 'diff', decision: { status: 'rejected', at: iso(5) }, events: [event(1, 'release', 'review')] }),
    single({ id: 'held', mode: 'live', events: [event(1, 'release', 'held')] }),
    single({ id: 'mismatch', mode: 'patrol', events: [event(1, 'patrol', 'mismatch')] }),
    single({ id: 'patrol', mode: 'patrol', events: [event(1, 'patrol', 'batch', { total: 8400 }), event(2, 'shift', 'ended')] }),
    single({ id: 'verify', events: [event(1, 'verify', 'equivalent', { checked: 1200 }), event(2, 'shift', 'ended')] }),
    single({ id: 'plain', events: [event(2, 'shift', 'ended')] })
  ].map((run, i) => ({ ...run, started: T0 - i * 1000 }))
  const rows = historyRows({ runs, now })
  const read = id => { const row = rowOf(rows, id); return [row.status.label, row.results] }
  assert.deepEqual(read('run'), ['Running', 'In progress'])
  assert.deepEqual(read('quiet'), ['Stopped early', 'No result'])
  assert.deepEqual(read('review'), ['Waiting for review', 'Patch ready for review'])
  assert.deepEqual(read('nopatch'), ['Finished', 'No patch to review'])
  assert.deepEqual(read('approved'), ['Finished', 'Patch approved'])
  assert.deepEqual(read('rejected'), ['Finished', 'Patch rejected'])
  assert.deepEqual(read('held'), ['Finished', 'Patch held'])
  assert.deepEqual(read('mismatch'), ['Finished', 'Patch held'])
  assert.deepEqual(read('patrol'), ['Finished', '8,400 baskets checked'])
  assert.deepEqual(read('verify'), ['Finished', '1,200 baskets checked'])
  assert.deepEqual(read('plain'), ['Finished', 'No result'])
  assert.equal(rowOf(rows, 'run').length, '10m')
  assert.equal(rowOf(rows, 'plain').type, 'Demo')
  assert.equal(rowOf(rows, 'patrol').type, 'Pricing patrol')
})

test('the Morning report picks the newest version 2 shift, else the newest shift', () => {
  const old2 = finishedCrew({ id: 'old2', started: T0 - DAY })
  const new2 = runningCrew({ id: 'new2' })
  const newer1 = v1({ id: 'newer1', started: T0 + HOUR })
  assert.equal(pickMorning([old2, new2, newer1]).id, 'new2')
  assert.equal(pickMorning([newer1, v1(), old2]).id, 'old2')
  assert.equal(pickMorning([v1({ id: 'a' }), newer1, v1({ id: 'b', started: T0 - DAY })]).id, 'newer1')
  assert.equal(pickMorning([old2, new2], 'old2').id, 'old2')
  assert.equal(pickMorning([old2, new2], 'missing').id, 'new2')
  assert.equal(pickMorning([]), null)
  assert.equal(pickMorning(undefined), null)
})

test('older drafts are the waiting drafts that the Morning report does not show', () => {
  const queue = [
    draft({ runId: 'a', key: '1' }),
    draft({ runId: 'b', key: '2' }),
    draft({ runId: 'a', key: '3', decision: { status: 'rejected' } }),
    draft({ runId: 'b', key: '4', status: 'held' }),
    draft({ runId: 'c', key: '5' })
  ]
  assert.deepEqual(olderDrafts(queue, 'a'), [1, 4])
  assert.deepEqual(olderDrafts(queue, null), [0, 1, 4])
  assert.deepEqual(olderDrafts(queue, 'zzz'), [0, 1, 4])
  assert.deepEqual(olderDrafts([], 'a'), [])
  assert.deepEqual(olderDrafts(undefined), [])
  assert.deepEqual(queue.map(isWaiting), [true, true, false, false, true])
})

test('the Counterexample lab needs a run with a candidate and a rejected patch', () => {
  const rejected = single({ id: 'lab', candidate: 'x', events: [event(1, 'challenge', 'rejected', { witness: {} })] })
  assert.equal(labRun([single(), single({ candidate: 'x' }), rejected]).id, 'lab')
  assert.equal(labRun([single(), single({ events: [event(1, 'challenge', 'rejected')] })]), null)
  assert.equal(labRun([]), null)
  assert.equal(labRun(undefined), null)
})

test('the new modules have no em dashes and never touch innerHTML', () => {
  for (const file of ['history-format.js', 'history-view.js']) {
    const text = readFileSync(new URL('../src/ui/' + file, import.meta.url), 'utf8')
    assert.equal(text.includes('\u2014'), false, file)
    assert.equal(text.includes('innerHTML'), false, file)
  }
})
