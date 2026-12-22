import { test } from 'node:test'
import assert from 'node:assert/strict'
import { h, renderCrewPage, renderMarkdown, renderQueue, robot, tickCrew } from '../src/ui/crew-view.js'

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

test('crew page handles picker, empty and ended shifts', () => {
  const empty = renderCrewPage(doc, { crews: [] })
  assert.match(empty.textContent, /No night shift yet/)
  const ended = crew({ id: 'old', name: 'old', ended: T0 + 3600000, timeline: [], report: null, digest: null, router: { routes: [], usage: {} },
    stats: { omegaResumes: 0, resumes: 0, failovers: 0 }, lane: { current: 'idle' } })
  const page = renderCrewPage(doc, { crews: [crew(), ended], id: 'old', now: T0 })
  const links = page.querySelectorAll('.crewPicker a')
  assert.deepEqual(links.map(a => [a.attributes.href, a.attributes['aria-current'] ?? null]), [['#crew/night', null], ['#crew/old', 'page']])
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
