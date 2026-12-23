import { test } from 'node:test'
import assert from 'node:assert/strict'
import { h, renderCrewPage, renderMarkdown, renderMorningPage, renderQueue, robot, tickCrew, tickMorning } from '../src/ui/crew-view.js'

// Minimal DOM: enough to prove the view only uses createElement/textContent and never parses HTML.
class FakeNode {
  constructor(tag, ns = null) {
    this.tagName = tag
    this.namespaceURI = ns
    this.childNodes = []
    this.attributes = {}
    this.className = ''
  }
  append(...kids) {
    for (const kid of kids) this.childNodes.push(typeof kid === 'string' ? new FakeText(kid) : kid)
  }
  setAttribute(key, value) {
    assert.equal(typeof value, 'string')
    this.attributes[key] = value
  }
  get textContent() {
    return this.childNodes.map(c => c.textContent).join('')
  }
  set textContent(value) {
    this.childNodes = [new FakeText(String(value))]
  }
  set innerHTML(_) {
    throw new Error('innerHTML is not allowed')
  }
  *walk() {
    for (const kid of this.childNodes) {
      if (kid instanceof FakeNode) {
        yield kid
        yield* kid.walk()
      }
    }
  }
  matches(selector) {
    const [base, child] = selector.split(' ')
    if (child) return false
    if (base.startsWith('#')) return this.attributes.id === base.slice(1)
    if (base.startsWith('.')) return this.className.split(' ').includes(base.slice(1))
    if (base.startsWith('[')) {
      const [key, value] = base.slice(1, -1).split('=')
      return value === undefined ? key in this.attributes : this.attributes[key] === value.replaceAll('"', '')
    }
    return this.tagName === base
  }
  querySelectorAll(selector) {
    const [first, second] = selector.split(' ')
    const found = [...this.walk()].filter(n => n.matches(first))
    return second ? found.flatMap(n => n.querySelectorAll(second)) : found
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null
  }
}
class FakeText {
  constructor(text) {
    this.textContent = text
  }
}
const doc = {
  createElement: tag => new FakeNode(tag),
  createElementNS: (ns, tag) => new FakeNode(tag, ns),
  createTextNode: text => new FakeText(text)
}

const T0 = Date.UTC(2026, 11, 22, 1, 0)
const iso = minutes => new Date(T0 + minutes * 60000).toISOString()
const issue = { key: 'K', rule: 'javascript:S5850', severity: 'MAJOR', file: 'src/console.mjs', line: 126 }
const crew = (extra = {}) => ({
  id: 'night', name: 'night', started: T0, deadline: T0 + 6 * 3600000, ended: null, updated: T0, cycle: 4, mainSha: 'a'.repeat(40),
  lane: { current: 'mutation', since: T0 }, patrol: { state: 'auditing', batches: 12, checked: 100800, reason: null },
  stats: { resumes: 1, omegaResumes: 0, omegaCheckpoints: 33, failoverKinds: [], failovers: 2 },
  router: { routes: [{ id: 'tirion-a', parkedUntil: iso(300), reason: 'rate_limit' }, { id: 'tirion-b', parkedUntil: null, reason: null }], usage: { calls: 9, inputTokens: 120000, outputTokens: 9000, costUsd: 0.41 } },
  sonar: { total: 1, pending_approval: 1 }, tests: { total: 1, pending_approval: 1 }, latest: {},
  timeline: [
    { at: iso(1), role: 'review', event: 'request_changes', data: { issue, risk: 'medium' } },
    { at: iso(2), role: 'mutation', event: 'verified', data: { file: '<b>src/a.mjs</b>', killed: 9, total: 12 } }
  ],
  lastHeartbeat: iso(251), report: '# Morning\n- **3** drafts `ready`\n<script>alert(1)</script>', digest: 'digest <b>text</b>', ...extra
})
const queue = [
  { runId: 'other', key: 'S0', kind: 'sonar', issue: { rule: 'S0', file: 'x', line: 1, severity: 'MINOR', message: '' }, status: 'held', verification: { ok: false, stage: 'tests' }, review: null, patch: '' },
  { runId: 'night', key: 'tests:src/a.mjs:0123456789ab', kind: 'tests', file: 'src/a.mjs', testFile: 'a.night.test.mjs', status: 'pending_approval', coverage: 70,
    verification: { ok: true, stage: 'mutation', killed: 10, total: 12, survivors: [{ line: 3, from: '1', to: '2' }] }, patch: 'diff', decision: null },
  { runId: 'night', key: 'S1', kind: 'sonar', issue: { rule: 'S1', file: 'y.mjs', line: 2, severity: 'MAJOR', message: '<img onerror=x>' }, status: 'held',
    verification: { ok: true, stage: 'review' }, review: { verdict: 'request_changes', risk: 'high', notes: 'n' }, patch: '', decision: null }
]

test('h sets classes, text and attributes and skips empty values', () => {
  const node = h(doc, 'a', { class: 'x', text: 5, href: '#a', hidden: true, title: null, off: false }, null, 'more', [h(doc, 'i')])
  assert.equal(node.className, 'x')
  assert.deepEqual(node.attributes, { href: '#a', hidden: '' })
  assert.equal(node.textContent, '5more')
  assert.equal(node.childNodes.length, 3)
  assert.equal(robot(doc, 'unknown').querySelectorAll('rect').length, robot(doc, 'scout').querySelectorAll('rect').length)
  assert.equal(robot(doc, 'patrol').namespaceURI, 'http://www.w3.org/2000/svg')
})

test('crew page renders hero, crew board, router, omega, timeline, report and queue as text', () => {
  const page = renderCrewPage(doc, { crews: [crew()], queue, now: T0 + 252 * 60000 })
  assert.equal(page.attributes['data-crew'], 'night')
  assert.equal(page.querySelector('.crewPicker'), null)
  assert.equal(page.querySelector('#crewElapsed').textContent, '4h 12m')
  assert.equal(page.querySelector('#crewOf').textContent, 'of 6h')
  assert.equal(page.querySelector('#crewLeft').textContent, '1:48:00 left')
  assert.equal(page.querySelector('#crewPulse').className, 'pulse green')
  assert.equal(page.querySelector('#crewBar').attributes.style, '--p:70.00%')
  const cards = page.querySelectorAll('.crewCard')
  assert.deepEqual(cards.map(c => c.attributes['data-agent']), ['scout', 'sentinel', 'sonar', 'mutation', 'patrol'])
  assert.deepEqual(cards.map(c => c.className.split(' ')[1]), ['s-idle', 's-idle', 's-idle', 's-active', 's-idle'])
  assert.equal(cards[4].querySelectorAll('.meter').length, 1)
  assert.match(page.querySelector('.board').textContent, /Mutation Hunter on shift/)
  const feed = page.querySelectorAll('.feedRow')
  assert.equal(feed.length, 2)
  assert.equal(feed[0].textContent.startsWith('Mutation HunterMutation Hunter: tests killed 9/12 mutants<b>src/a.mjs</b>'), true)
  assert.equal(feed[1].querySelector('.chip').textContent, 'Sonar Fixer')
  assert.equal(feed[1].querySelector('time').attributes.datetime, iso(1))
  assert.match(page.querySelector('.routerCard').textContent, /Parked · rate_limit/)
  assert.match(page.querySelector('.routerCard').textContent, /2 failovers/)
  assert.match(page.querySelector('.routerCard').textContent, /\$0\.41/)
  assert.match(page.querySelector('.omegaCard').textContent, /Recovered/)
  assert.equal(page.querySelector('#digest').textContent, 'digest <b>text</b>')
  assert.equal(page.querySelector('[data-do=copydigest]').textContent, 'Copy')
  assert.equal(page.querySelector('[data-do=crewreport]').textContent, 'Download')
  assert.equal(page.querySelector('.md h3').textContent, 'Morning')
  assert.equal(page.querySelector('.md strong').textContent, '3')
  assert.equal(page.querySelector('.md code').textContent, 'ready')
  assert.equal(page.querySelector('.md p').textContent, '<script>alert(1)</script>')
  const rows = page.querySelectorAll('.qRow')
  assert.equal(rows.length, 2)
  assert.deepEqual(page.querySelectorAll('.qRow button').map(b => b.attributes['data-do']), ['qdiff1', 'qapp1', 'qrej1'])
  assert.match(rows[0].textContent, /Killed 10\/12 mutants/)
  assert.match(rows[0].textContent, /Survivor · line 3: 1 → 2/)
  assert.match(rows[1].textContent, /<img onerror=x>/)
  assert.match(rows[1].textContent, /Reviewer requested changes · risk high/)
  assert.ok([...page.walk()].every(n => n.tagName !== 'script'))
})

test('crew page handles the older shift banner, empty and ended shifts', () => {
  const empty = renderCrewPage(doc, { crews: [] })
  assert.match(empty.textContent, /No night shift yet/)
  const ended = crew({ id: 'old', name: 'old', ended: T0 + 3600000, timeline: [], report: null, digest: null, router: { routes: [], usage: {} },
    stats: { omegaResumes: 0, resumes: 0, failovers: 0 }, lane: { current: 'idle' } })
  const page = renderCrewPage(doc, { crews: [crew(), ended], id: 'old', now: T0 })
  // The page shows one shift: no run picker and no "Past runs", only a slim banner when an older shift was opened from History.
  const banner = page.querySelector('.olderBanner')
  assert.equal(banner.attributes.role, 'status')
  assert.equal(banner.querySelector('span').textContent, 'You are viewing an older shift')
  const back = banner.querySelector('a')
  assert.deepEqual([back.textContent, back.attributes.href], ['Back to the latest', '#crew'])
  assert.equal(page.querySelector('.crewPicker'), null)
  assert.equal(page.querySelector('.pastRuns'), null)
  assert.equal([...page.walk()].some(n => n.tagName === 'details'), false)
  assert.equal(page.childNodes[0], banner)
  assert.equal(renderCrewPage(doc, { crews: [crew(), ended], now: T0 }).querySelector('.olderBanner'), null)
  assert.equal(renderCrewPage(doc, { crews: [crew(), ended], id: 'night', now: T0 }).querySelector('.olderBanner'), null)
  assert.equal(renderCrewPage(doc, { crews: [crew(), ended], id: 'missing', now: T0 }).querySelector('.olderBanner'), null)
  const third = renderCrewPage(doc, { crews: [crew(), ended, crew({ id: 'mid', name: 'mid' })], id: 'mid', now: T0 })
  assert.equal(third.querySelectorAll('.olderBanner a').length, 1)
  assert.equal(page.querySelector('#crewPulse').className, 'pulse done')
  assert.equal(page.querySelector('#crewLeft').textContent, 'Shift complete')
  assert.match(page.querySelector('.board').textContent, /Shift ended/)
  assert.match(page.querySelector('.crewFeed').textContent, /Waiting for the first crew event/)
  assert.match(page.querySelector('.routerCard').textContent, /No routes reported yet/)
  assert.match(page.querySelector('.routerCard').textContent, /No failovers/)
  assert.match(page.querySelector('.omegaCard').textContent, /Unbroken/)
  assert.match(page.querySelector('.reportPanel').textContent, /writes the report after its first cycle/)
  assert.equal(page.querySelector('[data-do=copydigest]'), null)
  assert.equal(page.querySelector('#digest').textContent, 'No digest yet.')
  assert.match(page.querySelector('.queuePanel').textContent, /No drafts yet/)
  const between = renderCrewPage(doc, { crews: [crew({ lane: { current: 'idle' } })], now: T0 })
  assert.match(between.querySelector('.board').textContent, /Between lanes/)
})

test('a stopped past run shows a frozen clock and no countdown, even while ticking', () => {
  const stopped = crew()
  const page = renderCrewPage(doc, { crews: [stopped], now: T0 + 300 * 60000 })
  assert.equal(page.querySelector('#crewPulse').className, 'pulse done')
  assert.equal(page.querySelector('#crewPulse b').textContent, 'Stopped')
  assert.match(page.querySelector('#crewPulse').attributes.title, /^Stopped early, last heartbeat 49m ago$/)
  assert.equal(page.querySelector('#crewElapsed').textContent, '4h 11m')
  assert.equal(page.querySelector('#crewLeft').textContent, 'Stopped early')
  tickCrew(page, stopped, T0 + 400 * 60000)
  assert.equal(page.querySelector('#crewElapsed').textContent, '4h 11m')
  assert.equal(page.querySelector('#crewLeft').textContent, 'Stopped early')
  assert.equal(page.querySelector('#crewPulse').className, 'pulse done')
  assert.equal(page.querySelector('#crewBar').attributes.style, '--p:69.72%')
})

test('a live page that goes silent switches to stopped on the next tick', () => {
  const live = crew()
  const page = renderCrewPage(doc, { crews: [live], now: T0 + 252 * 60000 })
  tickCrew(page, live, T0 + 252 * 60000 + 31 * 60000)
  assert.equal(page.querySelector('#crewLeft').textContent, 'Stopped early')
  assert.equal(page.querySelector('#crewElapsed').textContent, '4h 11m')
})

test('queue renders all runs with global indexes and pending counts', () => {
  const panel = renderQueue(doc, queue)
  assert.equal(panel.querySelectorAll('.qRow').length, 3)
  assert.match(panel.querySelector('.panelHead').textContent, /Morning review queue1 pending/)
  assert.deepEqual(panel.querySelectorAll('.qRow button').map(b => b.attributes['data-do']), ['qdiff1', 'qapp1', 'qrej1'])
  assert.match(renderQueue(doc, undefined).textContent, /0 pending/)
})

test('markdown renders as element nodes only', () => {
  const md = renderMarkdown(doc, '## Ready\n### Deep\n_none_\nnext line')
  assert.deepEqual([...md.walk()].map(n => n.tagName), ['h4', 'h5', 'p', 'em', 'br'])
})

test('tick advances the clock and pulse in place', () => {
  const live = crew()
  const page = renderCrewPage(doc, { crews: [live], now: T0 + 252 * 60000 })
  tickCrew(page, live, T0 + 255 * 60000)
  assert.equal(page.querySelector('#crewElapsed').textContent, '4h 15m')
  assert.equal(page.querySelector('#crewLeft').textContent, '1:45:00 left')
  assert.equal(page.querySelector('#crewPulse').className, 'pulse amber')
  assert.equal(page.querySelector('#crewPulse').querySelector('b').textContent, 'Quiet')
  assert.equal(page.querySelector('#crewBar').attributes.style, '--p:70.83%')
  tickCrew(page, null, 0)
  const bare = h(doc, 'div')
  tickCrew(bare, live, T0)
  assert.equal(bare.childNodes.length, 0)
})

const calm = (extra = {}) => crew({
  ended: T0 + 6 * 3600000, lastHeartbeat: iso(359), patrol: { state: 'passed', batches: 73, checked: 613200, reason: null },
  stats: { resumes: 0, spanMs: 6 * 3600000, maxGapMs: 60000, heartbeats: 360, downtimeMs: 0, tirionCalls: 9, mismatches: 0, failovers: 0, failoverKinds: [], errors: [], handoffs: { published: 0 } },
  sonar: { total: 2, pending_approval: 2 }, tests: { total: 0 }, bus: { total: 0, recent: [], byType: {} }, ...extra
})
const busy = {
  total: 3, byType: { 'tests.request': 2, regression: 1 },
  recent: [
    { id: 't1', type: 'tests.request', from: 'sonar', to: 'mutation', cause: 'reviewer <b>wanted</b> tests', status: 'done', key: 'k1' },
    { id: 't2', type: 'regression', from: 'patrol', to: 'mutation', status: 'failed', result: { reason: 'no draft' }, key: 'k2' }
  ]
}
const sections = page => page.querySelectorAll('.morningSection h2').map(n => n.textContent)

test('morning page for a finished crew shows every section in order', () => {
  const finished = calm({ stats: { ...calm().stats, resumes: 1, downtimeMs: 180000, heartbeats: 358, handoffs: { published: 3, byType: { regression: 1 } } }, bus: busy,
    sonar: { total: 3, pending_approval: 1, held: 1 }, tests: { total: 1, pending_approval: 1 } })
  const page = renderMorningPage(doc, { crews: [finished], queue, now: T0 + 7 * 3600000 })
  assert.equal(page.attributes['data-crew'], 'night')
  assert.equal(page.querySelector('h1').textContent, 'Morning report')
  assert.equal(page.querySelector('#morningStatus').textContent, 'Shift complete')
  assert.equal(page.querySelector('#morningStatus').className, 'tag green')
  assert.equal(page.querySelector('.verdict').textContent, '6.0 h unattended, 0 silent gaps over 6 min, 1 restart, 2 drafts ready')
  assert.match(page.querySelector('.whenRow').textContent, /^Started.*Ended/)
  assert.deepEqual(page.querySelectorAll('.kpi span').map(n => n.textContent), ['Drafts ready', 'Held', 'Handoffs between agents', 'Baskets audited', 'Tirion calls', 'Restarts survived'])
  assert.deepEqual(page.querySelectorAll('.kpi strong').map(n => n.textContent), ['2', '1', '3', '613.2k', '9', '1'])
  assert.match(page.querySelector('.kpis .green').textContent, /0 mismatches/)
  const queuePanel = page.querySelector('.queuePanel')
  assert.match(queuePanel.querySelector('.panelHead').textContent, /Ready for your approval1 pending/)
  assert.equal(queuePanel.querySelectorAll('.qRow').length, 1)
  assert.deepEqual(queuePanel.querySelectorAll('button').map(b => b.attributes['data-do']), ['qdiff1', 'qapp1', 'qrej1'])
  assert.deepEqual(sections(page), ['What went wrong', 'How the agents handed off work', 'Proof it ran unattended'])
  const problems = page.querySelectorAll('.problem')
  assert.match(problems.map(p => p.textContent).join('|'), /Held · S1 · y\.mjs:2n/)
  assert.match(page.querySelector('.problems').textContent, /Handoff failed · regressionno draft/)
  assert.match(page.querySelector('.problems').textContent, /Shift restarted 1 time3m offline/)
  assert.deepEqual(page.querySelectorAll('.typeCounts .chip').map(n => n.textContent), ['tests.request 2', 'regression 1'])
  const loops = page.querySelectorAll('.loop')
  assert.equal(loops.length, 2)
  assert.match(loops[0].textContent, /Sonar Fixer → Mutation Huntertests\.request · reviewer <b>wanted<\/b> testsdone/)
  assert.match(page.querySelector('.proof').textContent, /Observed6\.0 hLongest silence1 minHeartbeats358Restarts survived1Downtime3 min/)
  assert.deepEqual(page.querySelectorAll('.morningActions button').map(b => [b.attributes['data-do'], b.textContent]),
    [['copydigest', 'Copy digest'], ['crewreport', 'Download morning-report.md']])
  const full = page.querySelector('.fullReport')
  assert.equal(full.tagName, 'details')
  assert.equal('open' in full.attributes, false)
  assert.equal(full.querySelector('summary').textContent, 'Full morning report')
  assert.equal(full.querySelector('.md p').textContent, '<script>alert(1)</script>')
  const order = ['.morningHead', '.kpis', '.queuePanel', '.problems', '.handoffs', '.proof', '.morningActions', '.fullReport']
  const kids = page.childNodes.map(n => n.className.split(' ').find(c => order.includes('.' + c)))
  assert.deepEqual(kids.map(c => '.' + c), order)
  assert.ok([...page.walk()].every(n => n.tagName !== 'script'))
})

test('morning page for a running crew shows time left and ticks it', () => {
  const live = crew({ lastHeartbeat: iso(251), bus: { total: 0, recent: [], byType: {} } })
  const page = renderMorningPage(doc, { crews: [live, calm({ id: 'old', name: 'old' })], queue: [], now: T0 + 252 * 60000 })
  assert.equal(page.attributes['data-crew'], 'night')
  assert.equal(page.querySelector('#morningStatus').textContent, 'Running · 1:48:00 left')
  assert.equal(page.querySelector('#morningStatus').className, 'tag amber')
  assert.match(page.querySelector('.whenRow').textContent, /Due/)
  assert.match(page.querySelector('.queuePanel').textContent, /No drafts are waiting for approval/)
  assert.match(page.querySelector('.handoffs').textContent, /No agent handed work to another tonight/)
  tickMorning(page, live, T0 + 255 * 60000)
  assert.equal(page.querySelector('#morningStatus').textContent, 'Running · 1:45:00 left')
  tickMorning(page, null, 0)
  tickMorning(h(doc, 'div'), live, 0)
})

test('morning page for a stopped crew says it stopped early', () => {
  const page = renderMorningPage(doc, { crews: [crew({ lastHeartbeat: iso(251) })], queue: [], now: T0 + 400 * 60000 })
  assert.equal(page.querySelector('#morningStatus').textContent, 'Stopped early')
  assert.equal(page.querySelector('#morningStatus').className, 'tag red')
  assert.match(page.querySelector('.whenRow').textContent, /Last heartbeat/)
  assert.match(page.querySelector('.verdict').textContent, /1 restart, 2 drafts ready$/)
})

test('morning page with no crews explains how to start one', () => {
  const page = renderMorningPage(doc, { crews: [], queue: [] })
  assert.match(page.textContent, /No night shift yet/)
  assert.equal(page.querySelector('.kpis'), null)
  assert.equal(renderMorningPage(doc, { crews: undefined }).querySelector('.morningHead'), null)
})

test('morning page for a crew with no problems says so', () => {
  const page = renderMorningPage(doc, { crews: [calm()], queue: [], now: T0 + 7 * 3600000 })
  assert.equal(page.querySelector('.problems .calm').textContent, 'Nothing went wrong tonight.')
  assert.equal(page.querySelectorAll('.problem').length, 0)
  assert.match(page.querySelector('.handoffs').textContent, /No agent handed work/)
  const bare = calm({ digest: null, report: null })
  const plain = renderMorningPage(doc, { crews: [bare], queue: [], now: T0 + 7 * 3600000 })
  assert.equal(plain.querySelectorAll('.morningActions button').length, 0)
  assert.match(plain.querySelector('.fullReport').textContent, /writes the report after its first cycle/)
})

test('queue can show only pending drafts with a custom empty message', () => {
  const panel = renderQueue(doc, queue, { runId: 'night', pendingOnly: true })
  assert.equal(panel.querySelectorAll('.qRow').length, 1)
  assert.match(renderQueue(doc, [], { empty: 'Nothing here' }).textContent, /Nothing here/)
})

test('queue can show only the drafts at the given positions', () => {
  const panel = renderQueue(doc, queue, { only: [1], title: 'Only one' })
  assert.equal(panel.querySelectorAll('.qRow').length, 1)
  assert.deepEqual(panel.querySelectorAll('.qRow button').map(b => b.attributes['data-do']), ['qdiff1', 'qapp1', 'qrej1'])
  assert.equal(renderQueue(doc, queue, { only: [] }).querySelectorAll('.qRow').length, 0)
})

test('morning page shows the newest shift, never a picker or old single-run reports', () => {
  const older = calm({ id: 'old', name: 'old', started: T0 - 86400000, deadline: T0 - 86400000 + 6 * 3600000, ended: T0 - 86400000 + 6 * 3600000 })
  const live = crew({ lastHeartbeat: iso(251), bus: { total: 0, recent: [], byType: {} } })
  assert.equal(renderMorningPage(doc, { crews: [older, live], queue: [], now: T0 + 252 * 60000 }).attributes['data-crew'], 'night')
  assert.equal(renderMorningPage(doc, { crews: [live, older], queue: [], now: T0 + 252 * 60000 }).attributes['data-crew'], 'night')
  const named = renderMorningPage(doc, { crews: [live, older], id: 'old', queue: [], now: T0 + 252 * 60000 })
  assert.equal(named.attributes['data-crew'], 'old')
  assert.equal(named.querySelector('.crewPicker'), null)
  assert.equal(named.querySelector('.earlierRuns'), null)
})
