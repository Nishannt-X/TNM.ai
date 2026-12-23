// Pure list logic for the four tabs and the History page. No DOM access: everything here is unit-tested in node.
import { draftsReady, duration, isStopped, shiftClock, when } from './crew-format.js'
import { counts, plural } from './night-format.js'

const HOUR = 3600000
const MINUTE = 60000
// A single job with no new event for this long has gone quiet.
const SINGLE_QUIET = 7 * MINUTE
// A shift planned for less than this is a trial, not a night.
export const TRIAL_BELOW = 3 * HOUR

export const TABS = [
  { route: 'crew', label: 'Night Shift' },
  { route: 'reports', label: 'Morning report' },
  { route: 'contracts', label: 'Contracts' },
  { route: 'runs', label: 'History' }
]
export const TOOLS_TAB = { route: 'branch', hash: 'tools', label: 'Tools' }

const SINGLE_TYPES = { demo: 'Demo', live: 'Single repair', patrol: 'Pricing patrol', night: 'Issue triage', triage: 'Issue triage' }
const MODE_NAMES = { demo: 'Scripted demo', live: 'Live repair', patrol: 'Night patrol', night: 'Sonar watch', triage: 'Sonar triage' }

export const modeName = mode => MODE_NAMES[mode] ?? 'Single run'
export const typeOfRun = mode => SINGLE_TYPES[mode] ?? 'Single repair'
export const shortId = id => String(id).startsWith('web-') ? String(id).slice(0, 12) : String(id)

const STATUSES = {
  running: { label: 'Running', tone: 'green' },
  finished: { label: 'Finished', tone: '' },
  stopped: { label: 'Stopped early', tone: 'red' },
  waiting: { label: 'Waiting for review', tone: 'amber' }
}
const statusOf = key => ({ ...STATUSES[key] })

const instant = value => {
  const time = Date.parse(value ?? '')
  return Number.isFinite(time) ? time : 0
}
const lastEvent = (run, role, event) => (run.events ?? []).findLast(e => e.role === role && (!event || e.event === event))

// ---------- Routes ----------

// Turns an address into one of the four tabs (or Tools). `replace` names an address the page should swap in so the bar and the address agree.
export function resolveRoute(hash, { crews = [], runs = [] } = {}) {
  const [raw = '', id, agent] = String(hash ?? '').replace(/^#/, '').split('/')
  const home = crews.length ? 'crew' : 'runs'
  const route = { id: id || null, agent: agent || null, replace: null }
  if (raw === 'tools') return { ...route, route: 'branch' }
  if (raw === 'replay' && route.id) return { ...route, route: 'replay' }
  if (raw === 'overview') return { route: home, id: null, agent: null, replace: '#' + home }
  if (!TABS.some(tab => tab.route === raw)) return { route: home, id: null, agent: null, replace: null }
  // An old link may name a night shift under History: open it in the shift view.
  if (raw === 'runs' && route.id && !runs.some(r => r.id === route.id) && crews.some(c => c.id === route.id)) {
    return { route: 'crew', id: route.id, agent: null, replace: '#crew/' + route.id }
  }
  return { ...route, route: raw }
}

// ---------- Which shift the Morning report shows ----------

const newest = list => list.reduce((top, crew) => (!top || crew.started > top.started ? crew : top), null)

// An address that names a shift wins. Otherwise the newest version 2 shift, otherwise the newest shift.
export function pickMorning(crews, id = null) {
  const all = crews ?? []
  return all.find(c => c.id === id) ?? newest(all.filter(c => c.version === 2)) ?? newest(all)
}

// ---------- Drafts ----------

export const isWaiting = item => item?.status === 'pending_approval' && !item.decision

// Positions in the queue of drafts that still wait for review and do not belong to the shift named `keepRunId`.
export function olderDrafts(queue, keepRunId = null) {
  const out = []
  ;(queue ?? []).forEach((item, index) => {
    if (isWaiting(item) && item.runId !== keepRunId) out.push(index)
  })
  return out
}

const waitingFor = (queue, runId) => (queue ?? []).filter(item => item.runId === runId && isWaiting(item)).length

// ---------- Rows ----------

export const plannedMs = crew => (crew.deadline > crew.started ? crew.deadline - crew.started : 0)

export function typeOfShift(crew) {
  const planned = plannedMs(crew)
  return planned > 0 && planned < TRIAL_BELOW ? 'Trial' : 'Night shift'
}

function shiftStatus(crew, queue, now) {
  if (isStopped(crew, now)) return statusOf('stopped')
  if (!crew.ended) return statusOf('running')
  const rules = crew.version === 2 ? (crew.contracts ?? []).filter(c => c.status === 'proposed').length : 0
  return statusOf(rules + waitingFor(queue, crew.id) > 0 ? 'waiting' : 'finished')
}

function shiftResults(crew, running) {
  const parts = []
  if (crew.version === 2) {
    const c = counts(crew)
    if (c.accepted) parts.push(plural(c.accepted, 'change') + ' accepted')
    if (c.bugs) parts.push(plural(c.bugs, 'bug') + ' found')
  } else {
    const ready = draftsReady(crew)
    if (ready) parts.push(plural(ready, 'draft') + ' ready')
    const held = (crew.sonar?.held ?? 0) + (crew.tests?.held ?? 0)
    if (held) parts.push(held + ' held')
  }
  return parts.length ? parts.join(', ') : running ? 'No changes yet' : 'No changes'
}

function shiftRow(crew, queue, now) {
  const status = shiftStatus(crew, queue, now)
  return {
    kind: 'shift',
    id: crew.id,
    href: '#crew/' + crew.id,
    name: crew.name || crew.id,
    type: typeOfShift(crew),
    started: crew.started,
    length: duration(shiftClock(crew, now).elapsed),
    status,
    results: shiftResults(crew, status.label === 'Running')
  }
}

function singleStatus(run, now) {
  const release = lastEvent(run, 'release')
  if (run.decision) return statusOf('finished')
  if (release?.event === 'review') return statusOf(run.patch ? 'waiting' : 'finished')
  if (release || lastEvent(run, 'patrol', 'mismatch') || lastEvent(run, 'shift', 'ended')) return statusOf('finished')
  const lastAt = instant(run.events?.at(-1)?.at) || run.started
  return statusOf(now - lastAt > SINGLE_QUIET ? 'stopped' : 'running')
}

function singleResults(run, status) {
  if (run.decision) return run.decision.status === 'approved' ? 'Patch approved' : 'Patch rejected'
  const release = lastEvent(run, 'release')
  if (release?.event === 'review') return run.patch ? 'Patch ready for review' : 'No patch to review'
  if (release || lastEvent(run, 'patrol', 'mismatch')) return 'Patch held'
  const checked = lastEvent(run, 'patrol', 'batch')?.data?.total ?? lastEvent(run, 'verify')?.data?.checked ?? 0
  if (checked) return checked.toLocaleString('en-US') + ' baskets checked'
  return status.label === 'Running' ? 'In progress' : 'No result'
}

function singleRow(run, now) {
  const status = singleStatus(run, now)
  const end = status.label === 'Running' ? now : instant(run.events?.at(-1)?.at) || run.started
  return {
    kind: 'single',
    id: run.id,
    href: '#runs/' + run.id,
    name: shortId(run.id),
    type: typeOfRun(run.mode),
    started: run.started,
    length: duration(end - run.started),
    status,
    results: singleResults(run, status)
  }
}

// Everything that ever ran, newest first: night shifts of both versions, then single jobs.
export function historyRows({ crews = [], runs = [], queue = [], now = Date.now(), timeZone = undefined } = {}) {
  const rows = [...crews.map(crew => shiftRow(crew, queue, now)), ...runs.map(run => singleRow(run, now))]
  for (const row of rows) row.date = Number.isFinite(row.started) && row.started > 0 ? when(row.started, timeZone) : 'Unknown date'
  return rows.sort((a, b) => b.started - a.started || a.id.localeCompare(b.id))
}

// The first single job that has a rejected patch to try baskets against. The Counterexample demo opens from History.
export const labRun = runs => (runs ?? []).find(run => run.candidate && lastEvent(run, 'challenge', 'rejected')) ?? null
