import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderHistoryPage, tickHistory } from '../src/ui/history-view.js'
import { doc } from './fake-dom.mjs'
import { HOUR, T0, emptyCrew, finishedCrew, iso, runningCrew } from './night-fixtures.mjs'

const DAY = 24 * HOUR
const NOW = T0 + 252 * 60000
const v1 = (extra = {}) => ({
  id: 'v1-night', name: 'v1-night', started: T0 - 2 * DAY, deadline: T0 - 2 * DAY + 6 * HOUR, ended: T0 - 2 * DAY + 6 * HOUR, updated: T0 - 2 * DAY + 6 * HOUR,
  lastHeartbeat: new Date(T0 - 2 * DAY + 6 * HOUR).toISOString(), stats: {}, sonar: { total: 1, pending_approval: 1 }, tests: { total: 0 }, patrol: { checked: 0 }, ...extra
})
const run = (extra = {}) => ({ id: 'web-1234567890', mode: 'demo', started: T0 - DAY, events: [{ at: iso(-1400), role: 'shift', event: 'ended', data: {} }], candidate: null, patch: null, decision: null, ...extra })
const queued = (runId, key, extra = {}) => ({
  runId, key, kind: 'sonar', issue: { rule: 'S1', file: '<b>y.mjs</b>', line: 2, severity: 'MAJOR', message: '<img onerror=x>' }, status: 'pending_approval',
  verification: { ok: true, stage: 'review' }, review: { verdict: 'approve', risk: 'low', notes: 'n' }, patch: 'diff', decision: null, ...extra
})
const done = finishedCrew({ contracts: [], started: T0 - 12 * HOUR, deadline: T0 + 6 * HOUR - 12 * HOUR, ended: T0 + 6 * HOUR - 12 * HOUR })
const page = (extra = {}) => renderHistoryPage(doc, { crews: [runningCrew(), done, v1()], runs: [run()], queue: [], now: NOW, timeZone: 'UTC', ...extra })

test('history shows one list with every column for each row, newest first', () => {
  const view = page()
  assert.equal(view.querySelector('h1').textContent, 'History')
  const rows = view.querySelectorAll('.historyRow')
  assert.equal(rows.length, 4)
  assert.deepEqual(rows.map(r => r.attributes.href), ['#crew/night2', '#crew/done2', '#runs/web-1234567890', '#crew/v1-night'])
  assert.deepEqual(rows.map(r => r.querySelector('.hStatusLabel').textContent), ['Running', 'Finished', 'Finished', 'Finished'])
  assert.deepEqual(view.querySelectorAll('.hPlay').map(link => link.attributes.href), ['#replay/night2', '#replay/done2', '#replay/web-1234567890', '#replay/v1-night'])
  const first = rows[0]
  assert.equal(first.querySelector('.hName').textContent, 'Corner Shop night')
  assert.equal(first.querySelector('.hType').textContent, 'Night shift')
  assert.match(first.querySelector('.hDate').textContent, /^22 Dec,? 01:00$/)
  assert.equal(first.querySelector('.hDate').attributes.datetime, iso(0))
  assert.equal(first.querySelector('.hLength').textContent, '4h 12m')
  assert.equal(first.querySelector('.hStatusLabel').textContent, 'Running')
  assert.equal(first.querySelector('.hStatus').className, 'tag hStatus green')
  assert.equal(first.querySelector('.hResults').textContent, '5 changes accepted, 3 bugs found')
  assert.match(first.attributes['aria-label'], /^Night shift Corner Shop night, .*, 4h 12m, Running\. 5 changes accepted/)
  assert.deepEqual(view.querySelectorAll('.historyHead span').map(n => n.textContent), ['Name', 'Date', 'Length', 'Status', 'Results'])
  assert.equal(view.querySelector('.historyHead').attributes['aria-hidden'], 'true')
  assert.equal(view.querySelectorAll('.historyRows li').length, 4)
})

test('rows keep the same order as the list logic and open in the right view', () => {
  const view = page({ crews: [runningCrew(), v1(), emptyCrew({ id: 'trial', name: 'trial', started: T0 - HOUR, deadline: T0 + HOUR })], runs: [run({ started: T0 - 3 * HOUR })] })
  const rows = view.querySelectorAll('.historyRow')
  assert.deepEqual(rows.map(r => r.attributes.href), ['#crew/night2', '#crew/trial', '#runs/web-1234567890', '#crew/v1-night'])
  assert.deepEqual(rows.map(r => r.querySelector('.hType').textContent), ['Night shift', 'Trial', 'Demo', 'Night shift'])
  assert.equal(rows[2].querySelector('.hName').textContent, 'web-12345678')
})

test('New run and the Counterexample lab entry live here', () => {
  const view = page()
  const launch = view.querySelector('[data-do=launch]')
  assert.equal(launch.textContent, 'New run')
  assert.equal(launch.className, 'primary')
  assert.equal(launch.querySelector('svg').namespaceURI, 'http://www.w3.org/2000/svg')
  assert.equal(view.querySelector('[data-do=lab]'), null)
  const withLab = page({ runs: [run({ mode: 'live', candidate: 'x', events: [{ at: iso(1), role: 'challenge', event: 'rejected', data: {} }] })] })
  assert.equal(withLab.querySelector('.historyLab h2').textContent, 'Counterexample lab')
  assert.match(withLab.querySelector('.historyLab p').textContent, /in the live repair\.$/)
  assert.equal(withLab.querySelector('[data-do=lab]').textContent, 'Test a basket')
})

test('older drafts sit in a closed details with a count, apart from the Morning report shift', () => {
  const queue = [queued('v1-night', 'A'), queued('night2', 'B'), queued('v1-night', 'C', { decision: { status: 'approved' } }), queued('gone', 'D')]
  const view = page({ queue, morningId: 'night2' })
  const drafts = view.querySelector('.olderDrafts')
  assert.equal(drafts.tagName, 'details')
  assert.equal('open' in drafts.attributes, false)
  assert.equal(drafts.querySelector('summary').textContent, 'Older drafts (2)')
  assert.equal(drafts.querySelectorAll('.qRow').length, 2)
  assert.deepEqual(drafts.querySelectorAll('.qRow button').map(b => b.attributes['data-do']), ['qdiff0', 'qapp0', 'qrej0', 'qdiff3', 'qapp3', 'qrej3'])
  assert.match(drafts.textContent, /<img onerror=x>/)
  assert.equal([...view.walk()].some(n => n.tagName === 'script'), false)
  assert.equal(page({ queue: [queued('night2', 'B')], morningId: 'night2' }).querySelector('.olderDrafts'), null)
  assert.equal(page().querySelector('.olderDrafts'), null)
  // The details comes after the list.
  assert.deepEqual(view.childNodes.map(n => n.className), ['heading', 'panel list historyList', 'panel earlierRuns olderDrafts'])
})

test('an empty history explains how to start', () => {
  const view = renderHistoryPage(doc, {})
  assert.equal(view.querySelector('.historyRow'), null)
  assert.equal(view.querySelector('h2').textContent, 'Nothing has run yet')
  assert.ok(view.querySelector('[data-do=launch]'))
  assert.equal(view.textContent.includes('NaN'), false)
})

test('run names are shown as text, never parsed', () => {
  const view = page({ crews: [runningCrew({ name: '<b>x</b>' })], runs: [] })
  assert.equal(view.querySelector('.hName').textContent, '<b>x</b>')
  assert.equal(view.querySelector('.hName').childNodes.length, 1)
})

test('ticking keeps the length and status honest without rebuilding the page', () => {
  const crews = [runningCrew()]
  const view = renderHistoryPage(doc, { crews, runs: [], queue: [], now: NOW })
  const row = view.querySelector('.historyRow')
  tickHistory(view, { crews, runs: [], queue: [], now: NOW + 3 * 60000 })
  assert.equal(row.querySelector('.hLength').textContent, '4h 15m')
  assert.equal(row.querySelector('.hStatusLabel').textContent, 'Running')
  tickHistory(view, { crews, runs: [], queue: [], now: T0 + 400 * 60000 })
  assert.equal(row.querySelector('.hStatusLabel').textContent, 'Stopped early')
  assert.equal(row.querySelector('.hStatus').className, 'tag hStatus red')
  assert.equal(row.querySelector('.hLength').textContent, '4h 11m')
  assert.equal(view.querySelector('.historyRow'), row)
  tickHistory(view, { crews: [], runs: [], now: NOW })
  tickHistory(view)
  assert.equal(row.querySelector('.hStatusLabel').textContent, 'Stopped early')
})
