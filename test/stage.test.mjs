import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { doc } from './fake-dom.mjs'
import { T0, emptyCrew, finishedCrew, runningCrew } from './night-fixtures.mjs'
import { PLACES, activeRoute, activeRoutes, journey, litArrows, renderStage, rulesNote, stageCaption, stageKey, tileNote, zoomTo } from '../src/ui/stage.js'
import { PURPOSE, drawerKey, renderDrawer } from '../src/ui/drawer.js'
import { dropdown, nextIndex } from '../src/ui/dropdown.js'

const NOW = T0 + 252 * 60000
const having = (node, name) => node.querySelectorAll('g').filter(g => (g.attributes.class ?? '').split(' ').includes(name))

test('every agent stands on its own tile and can be opened with the keyboard', () => {
  const scene = renderStage(doc, { crew: runningCrew(), selected: 'keeper' })
  const tiles = scene.querySelectorAll('[role=button]')
  assert.equal(tiles.length, 9)
  assert.ok(tiles.every(tile => tile.attributes.tabindex === '0' && /Open details\.$/.test(tile.attributes['aria-label']) && tile.querySelectorAll('rect').length > 20))
  assert.deepEqual(having(scene, 'is-selected').map(t => t.attributes['data-agent']), ['keeper'])
  assert.deepEqual(having(scene, 'is-working').map(t => t.attributes['data-agent']), ['fixer'])
  assert.match(scene.textContent, /Contract Keeper/)
  assert.equal(having(scene, 'change').length, 5)
  assert.deepEqual(having(scene, 'island').map(g => g.attributes['data-island']), ['plan', 'make', 'check', 'repair', 'save', 'rules'])
  assert.equal(having(scene, 'arrow').length, 18)
  assert.match(scene.textContent, /real bug[\s\S]*fixed, check it again[\s\S]*new rule/)
  assert.match(scene.textContent, /1 rule to approve/)
  assert.equal(scene.querySelector('a').attributes.href, '#contracts')
  assert.ok(having(scene, 'arrow').every(g => g.querySelectorAll('path').length >= 2))
  assert.match(scene.textContent, /sent back/)
  assert.equal(having(scene, 'parcel').length, 1)
  const spots = Object.values(PLACES)
  for (const [i, a] of spots.entries()) for (const b of spots.slice(i + 1)) assert.ok(Math.abs(a[0] - b[0]) >= 100 || Math.abs(a[1] - b[1]) >= 100, `${a} and ${b} are too close`)
})

test('a quiet or finished shift has no parcel on the road', () => {
  for (const crew of [emptyCrew(), finishedCrew()]) {
    const now = crew.ended ? NOW : T0 + 60000
    assert.equal(having(renderStage(doc, { crew }), 'parcel').length, 0)
    assert.equal(stageCaption(crew, now).length > 5, true)
  }
})

test('the parcel follows the stops that the job really made', () => {
  const crew = runningCrew()
  const at = (agents, extra = {}) => activeRoute({ ...crew.active[0], trail: agents.map(agent => ({ agent })), ...extra })
  assert.deepEqual(activeRoutes(crew), [['reviewer', 'fixer']])
  assert.deepEqual(at(['scout', 'builder']), ['scout', 'builder'])
  assert.deepEqual(at(['scout', 'keeper']), ['fixer', 'keeper'])
  assert.deepEqual(at(['builder', 'sentinel'], { step: 'commit' }), ['reviewer', 'branch'])
  for (const none of [['scout'], [], ['reviewer', 'reviewer'], ['scout', '__proto__']]) assert.equal(at(none), null)
  assert.deepEqual(activeRoutes({ ...crew, ended: 1 }), [])
  assert.deepEqual(activeRoutes({ ...crew, active: [] }), [])
  assert.deepEqual(activeRoutes({ ...crew, routes: [['keeper', 'you']] }), [['keeper', 'you']])
  assert.match(stageCaption(crew, NOW), /refunds\.mjs: Reviewer to Fixer\.$/)
})

test('several packages travel at once, and the ones in line stand in front of the agent', () => {
  const crew = runningCrew()
  const item = (trail, waiting = null) => ({ ...crew.active[0], waiting, trail: trail.map(agent => ({ agent })) })
  const scene = renderStage(doc, { crew: { ...crew, active: [item(['scout', 'builder']), item(['sentinel', 'hunter']), item(['hunter', 'reviewer'], 'reviewer'), item(['mutation', 'sentinel'], 'reviewer')] } })
  assert.equal(having(scene, 'parcel').length, 2)
  assert.equal(having(scene, 'inLine').length, 2)
  assert.match(scene.textContent, /2 in line/)
  assert.deepEqual(having(scene, 'is-active').map(g => g.attributes['data-arrow']), ['plan-make', 'sentinel-hunter'])
})

test('every stretch of the journey lights its arrows and goes through the doors', () => {
  const lit = [['scout', 'builder', ['plan-make']], ['scout', 'hunter', ['plan-make', 'make-check']], ['scout', 'fixer', ['plan-make', 'make-check', 'check-repair']], ['builder', 'mutation', ['builder-mutation']],
    ['sonar', 'sentinel', ['make-check']], ['sentinel', 'hunter', ['sentinel-hunter']], ['reviewer', 'fixer', ['check-repair']], ['fixer', 'sentinel', ['repair-check']], ['fixer', 'keeper', ['repair-rules']],
    ['keeper', 'sentinel', ['repair-check']], ['reviewer', 'keeper', ['check-repair', 'repair-rules']], ['keeper', 'you', ['keeper-you']], ['reviewer', 'branch', ['check-save']], ['reviewer', 'builder', ['check-make']]]
  for (const [from, to, arrows] of lit) {
    assert.deepEqual(litArrows([from, to]), arrows)
    const path = journey(from, to)
    assert.ok(path.startsWith('M' + PLACES[from].join(' ')) && path.endsWith(PLACES[to].join(' ')) && !path.includes('NaN'), path)
  }
  assert.deepEqual(litArrows(null), [])
  assert.deepEqual(litArrows(['you', 'sentinel']), ['rules-join', 'loop'])
})

test('the person on the map shows what is waiting', () => {
  const rule = status => ({ status })
  assert.deepEqual([rulesNote({}), rulesNote({ contracts: [rule('approved'), rule('approved')] }), rulesNote({ contracts: [rule('approved'), rule('proposed')] })], ['No rules yet', '2 rules approved', '1 rule to approve, work goes on'])
})

test('a tile tells no work yet from looked and found nothing', () => {
  const agent = { id: 'hunter', big: '0', unit: 'bugs proved', accepted: 0, held: 0, working: false }
  assert.equal(tileNote(agent), 'No work yet')
  assert.equal(tileNote({ ...agent, working: true }), 'First job')
  assert.equal(tileNote({ ...agent, accepted: 1 }), '1 job, 0 bugs proved')
  assert.equal(tileNote({ ...agent, accepted: 1, big: '2' }), '2 bugs proved')
  assert.equal(tileNote({ ...agent, id: 'scout', unit: 'jobs planned' }), '0 jobs planned')
})

test('the scene is redrawn only when something visible changes', () => {
  const crew = runningCrew()
  assert.equal(stageKey(crew, null), stageKey({ ...crew, updated: 1, cycle: 99 }, null))
  assert.notEqual(stageKey(crew, null), stageKey(crew, 'scout'))
})

test('the side panel explains each agent and lists its latest work', () => {
  const crew = runningCrew()
  for (const id of Object.keys(PURPOSE)) {
    const panel = renderDrawer(doc, { crew, id, now: NOW })
    assert.equal(panel.attributes['data-agent'], id)
    assert.match(panel.textContent, /What it is for[\s\S]*How its work is proved[\s\S]*Latest work/)
    assert.ok(panel.querySelectorAll('rect').length > 10)
  }
  const fixer = renderDrawer(doc, { crew, id: 'fixer', now: NOW })
  assert.equal(fixer.className, 'drawerInner is-working')
  assert.equal(fixer.querySelector('.drawerNow').textContent, 'Make 3 failing tests pass in refunds.mjs')
  const builder = renderDrawer(doc, { crew, id: 'builder', now: NOW })
  assert.match(builder.querySelector('.drawerJob').textContent, /Tests failed on round 3/)
  assert.equal(builder.querySelectorAll('[data-do=nightpatch]').length, 2)
  assert.match(renderDrawer(doc, { crew: emptyCrew(), id: 'fixer', now: T0 }).textContent, /Nothing yet tonight/)
  assert.equal(renderDrawer(doc, { crew: finishedCrew(), id: 'fixer', now: NOW }).querySelector('.drawerNow').textContent, 'The shift has ended.')
  assert.equal(renderDrawer(doc, { crew, id: '__proto__', now: NOW }), null)
  assert.notEqual(drawerKey(crew, 'fixer'), drawerKey(crew, 'builder'))
  const many = { ...crew, jobs: Array.from({ length: 9 }, (_, i) => ({ ...crew.jobs[0], id: 'J1' + i })) }
  assert.equal(renderDrawer(doc, { crew: many, id: 'builder', now: NOW }).querySelector('[data-do=allresults]').textContent, 'See all 9 results')
})

test('the dropdown is a labelled listbox and moves with the keyboard', () => {
  const box = dropdown(doc, { id: 'x', label: 'Agent', value: 'b', options: [{ value: 'a', label: 'Scout' }, { value: 'b', label: 'Builder', note: '3' }] })
  const button = box.querySelector('.dropButton')
  assert.deepEqual([button.attributes['aria-haspopup'], button.attributes['aria-expanded'], button.attributes['aria-label']], ['listbox', 'false', 'Agent: Builder'])
  assert.deepEqual(box.querySelectorAll('.dropOption').map(o => o.attributes['aria-selected']), ['false', 'true'])
  assert.equal(dropdown(doc, { id: 'x', label: 'Agent', value: 'gone', options: [{ value: 'a', label: 'Scout' }] }).attributes['data-value'], 'a')
  const labels = ['Scout', 'Builder', 'Bug Hunter', 'Sentinel']
  const keys = [['ArrowDown', 0, 1], ['ArrowDown', 3, 3], ['ArrowUp', 0, 0], ['ArrowUp', 2, 1], ['Home', 2, 0], ['End', 0, 3], ['b', 1, 2], ['b', 2, 1], ['s', 0, 3], ['z', 2, 2], [' ', 1, 1], ['Shift', 1, 1]]
  for (const [key, from, to] of keys) assert.equal(nextIndex(key, from, labels), to, key + from)
})

test('the design keeps text at 12px or more, has both themes and honours reduced motion', () => {
  const css = readFileSync(new URL('../src/ui/design.css', import.meta.url), 'utf8')
  for (const size of css.matchAll(/font-size:(\d+(?:\.\d+)?)px/g)) assert.ok(Number(size[1]) >= 12, size[0])
  assert.match(css, /\[data-theme=light\]\{/)
  assert.match(css, /prefers-reduced-motion:reduce/)
})

test('zooming keeps the middle of the view in place and stays within limits', () => {
  const box = { scrollLeft: 100, scrollTop: 50, clientWidth: 800, clientHeight: 400 }
  assert.deepEqual(zoomTo(1.5, 1.25, box), { zoom: 1.5, x: 200, y: 100 })
  assert.equal(zoomTo(9, 1, box).zoom, 2)
  assert.deepEqual(zoomTo(0.5, 1.25, box), { zoom: 1, x: 0, y: 0 })
})
