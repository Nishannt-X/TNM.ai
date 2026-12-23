import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildStory } from '../src/story.mjs'
import { narrate, nextCatch, pathAt, pickMoments, renderMoment, renderReplay, sceneAt, totals } from '../src/ui/replay.js'
import { resolveRoute } from '../src/ui/history-format.js'
import { doc } from './fake-dom.mjs'

const T0 = Date.UTC(2026, 11, 23, 8, 0)
const log = lines => lines.map(([role, event, data = {}], i) => ({ at: new Date(T0 + i * 10000).toISOString(), role, event, data }))
const brief = story => story.moments.map(({ kind, agent, at, outcome }) => [kind === 'stop' ? agent + '.' + at : kind, outcome].join(':'))
const stop = (role, at, outcome, job = 'J001', notes = '') => [[role, at, { job, title: 'Gift cards' }], [role, at + '_done', { job, outcome, notes }]]

const NIGHT = log([
  ['shift', 'start'], ['scout', 'planned', { job: 'J001', title: 'Gift cards', agent: 'builder', reason: 'Asked for most' }],
  ...stop('builder', 'make', 'done'), ...stop('sentinel', 'check', 'passed'), ...stop('hunter', 'hunt', 'found', 'J001', 'Card with zero'), ...stop('reviewer', 'judge', 'confirmed'),
  ...stop('fixer', 'fix', 'done'), ...stop('sentinel', 'check', 'passed'), ...stop('reviewer', 'judge', 'approved'),
  ['bus', 'published', { type: 'bug.fixed', job: 'J001', title: 'Empty card pays' }], ['release', 'accepted', { job: 'J001', commit: 'abc1234', proof: '9 of 10', rounds: 2 }],
  ['shift', 'resume', { gapMs: 7000 }],
  ['scout', 'planned', { job: 'J002', title: 'Draft a rule against: Empty card pays', agent: 'keeper' }], ...stop('keeper', 'make', 'done', 'J002'), ...stop('sentinel', 'check', 'passed', 'J002'), ...stop('reviewer', 'judge', 'approved', 'J002'),
  ['bus', 'published', { type: 'contract.proposed', title: 'Cards never go below zero', summary: 'Rule' }], ['release', 'accepted', { job: 'J002', commit: null, rounds: 1 }],
  ['keeper', 'approved', { title: 'Cards never go below zero' }], ['keeper', 'enforced', { title: 'Cards never go below zero' }],
  ['scout', 'planned', { job: 'J003', title: 'Tax', agent: 'mutation' }], ...stop('mutation', 'make', 'done', 'J003'), ...stop('sentinel', 'check', 'failed', 'J003'), ['release', 'held', { job: 'J003', reason: 'Too weak' }], ['shift', 'ended']
])
const KNOWN = {
  jobs: [{ id: 'J001', title: 'Gift cards' }, { id: 'J002', title: 'Draft a rule against: Empty card pays', bugId: 'B1' }], bugs: [{ id: 'B1', status: 'fixed', title: 'Empty card pays', jobId: 'J001' }, { id: 'B2', status: 'dismissed', title: 'No' }],
  contracts: [{ id: 'C1', bugId: 'B1', jobId: 'J002', title: 'Cards never go below zero' }]
}

test('a night becomes a list of moments with times, and every bug has its own story', () => {
  const story = buildStory(NIGHT, KNOWN)
  assert.deepEqual(brief(story).slice(0, 11), ['shift:start', 'scout.plan:done', 'builder.make:done', 'sentinel.check:passed', 'hunter.hunt:found', 'reviewer.judge:confirmed', 'fixer.fix:done', 'sentinel.check:passed', 'reviewer.judge:approved', 'bug:fixed', 'end:accepted'])
  assert.deepEqual([story.moments[2].ms, story.moments[4].note, story.moments[4].title, story.moments[1].note], [10000, 'Card with zero', 'Gift cards', 'Asked for most'])
  assert.ok(brief(story).includes('end:ready'))
  assert.deepEqual(story.stories, [{ id: 'B1', title: 'Empty card pays', fixed: true, rule: 'Cards never go below zero', jobs: ['J001', 'J002'] }])
  const mine = pickMoments(story, 'B1')
  assert.deepEqual([...new Set(mine.map(moment => moment.job))], ['J001', 'J002', null])
  assert.equal(mine.at(-1).outcome, 'enforced')
  assert.equal(pickMoments(story, 'all').length, story.moments.length)
  assert.deepEqual(buildStory([null, { at: 'x' }, { at: '2026-01-01T00:00:00Z', role: 'scout', event: 'x', data: 'bad' }]), { moments: [], stories: [] })
})

test('runs of every earlier version can be replayed too', () => {
  const first = buildStory(log([
    ['scout', 'planned', { job: 'J1', title: 'Hunt' }], ['hunter', 'work1', { job: 'J1' }], ['sentinel', 'check1', { job: 'J1', ok: true }], ['hunter', 'work2', { job: 'J1' }], ['sentinel', 'check2', { job: 'J1', ok: true }], ['bus', 'published', { type: 'bug.proved', bug: { title: 'Rounds twice' }, from: 'x' }], ['release', 'clean', { job: 'J1', rounds: 1 }],
    ['scout', 'planned', { job: 'J2', title: 'Fix: Rounds twice' }], ['fixer', 'work1', { job: 'J2' }], ['sentinel', 'check1', { job: 'J2', ok: false }], ['fixer', 'work2', { job: 'J2' }], ['sentinel', 'check2', { job: 'J2', ok: true }], ['reviewer', 'review2', { job: 'J2', verdict: 'request_changes' }], ['release', 'held', { job: 'J2', rounds: 2 }]
  ]), { jobs: [{ id: 'J2', title: 'Fix: Rounds twice' }], bugs: [{ id: 'B1', status: 'found', title: 'Rounds twice' }] })
  assert.deepEqual(brief(first), ['scout.plan:done', 'hunter.make:done', 'sentinel.check:passed', 'bug:proved', 'end:clean', 'scout.plan:done', 'fixer.make:done', 'sentinel.check:failed', 'fixer.make:done', 'sentinel.check:passed', 'reviewer.judge:sent_back', 'end:held'])
  assert.deepEqual(first.stories[0].jobs, ['J1', 'J2'])

  const issue = { key: 'K1', rule: 'S1', file: 'src/a.mjs', message: 'm' }
  const old = buildStory(log([
    ['shift', 'finding', { issue }], ['repair', 'started', { issue }], ['challenge', 'verified', { issue }], ['review', 'started', { issue }], ['review', 'request_changes', { issue }], ['appeal', 'revising', { issue }], ['reverify', 'rejected', { issue }], ['release', 'held', { issue }],
    ['mutation', 'target', { file: 'src/b.mjs' }], ['write', 'started', { file: 'src/b.mjs' }], ['mutation', 'verified', { file: 'src/b.mjs', killed: 7, total: 12 }], ['release', 'draft_ready', { file: 'src/b.mjs' }],
    ['patrol', 'batch', { ok: true, checked: 8400 }], ['patrol', 'batch', { ok: true, checked: 8400 }]
  ]))
  assert.deepEqual(brief(old), ['scout.plan:done', 'sonar.make:done', 'sentinel.check:passed', 'reviewer.judge:sent_back', 'sonar.make:done', 'sentinel.check:failed', 'end:held', 'scout.plan:done', 'mutation.make:done', 'sentinel.check:passed', 'end:draft', 'sentinel.check:passed'])
  assert.deepEqual([old.moments[0].title, old.moments[9].note, old.moments[11].note], ['S1 in src/a.mjs', '7 of 12 planted bugs caught', '16,800 baskets compared'])
  const demo = buildStory(log([['shift', 'finding', { issue: { key: 'sample', rule: 'S3358' } }], ['repair', 'started'], ['challenge', 'rejected', { witness: { input: { subtotal: 35 }, before: 0, after: 5 } }], ['release', 'review', { issue: { key: 'sample' } }]]))
  assert.deepEqual([demo.moments[2].title, demo.moments[2].note], ['S3358', 'A $35 basket went from $0 to $5'])
})

test('the scene at any moment shows only what had happened by then', () => {
  const { moments } = buildStory(NIGHT, KNOWN)
  const at = test => moments.findIndex(test)
  const run = { id: 'n' }
  const fix = at(moment => moment.at === 'fix')
  const scene = sceneAt(run, moments, fix)
  assert.deepEqual(scene.routes, [['reviewer', 'fixer']])
  assert.deepEqual(scene.agents.filter(agent => agent.status === 'working').map(agent => agent.id), ['fixer'])
  assert.deepEqual([scene.jobs.length, scene.contracts.length], [0, 0])
  assert.deepEqual(pathAt(moments, fix).map(moment => moment.agent), ['scout', 'builder', 'sentinel', 'hunter', 'reviewer', 'fixer'])
  assert.deepEqual(sceneAt(run, moments, at(moment => moment.kind === 'end')).routes, [['reviewer', 'branch']])
  const drafted = sceneAt(run, moments, at(moment => moment.outcome === 'proposed'))
  assert.deepEqual([drafted.routes[0], drafted.contracts[0].status, drafted.jobs.length], [['keeper', 'you'], 'proposed', 1])
  assert.deepEqual(sceneAt(run, moments, at(moment => moment.outcome === 'enforced')).routes, [['you', 'sentinel']])
  assert.deepEqual(sceneAt(run, moments, at(moment => moment.agent === 'keeper')).routes, [['fixer', 'keeper']])
  assert.deepEqual(sceneAt(run, moments, 0).routes, [])
  assert.deepEqual(totals(moments, moments.length - 1), { jobs: 3, saved: 1, caught: 2, fixed: 1 })
  assert.deepEqual(pathAt(moments, 0), [])
  const caught = nextCatch(moments, 0, 1)
  assert.equal(moments[caught].outcome, 'confirmed')
  assert.equal(nextCatch(moments, caught, -1), caught)
})

test('every moment is told in plain words', () => {
  for (const moment of buildStory(NIGHT, KNOWN).moments) assert.ok(narrate(moment).text.length > 10, JSON.stringify(moment))
  assert.match(narrate({ kind: 'shift', outcome: 'resume' }).text, /continued where it stopped/)
  assert.match(narrate({ kind: 'bug', outcome: 'proved' }).text, /proved/)
  for (const kind of ['shift', 'rule', 'end']) assert.ok(narrate({ kind, outcome: 'new' }).text)
})

test('the player has a labelled slider, jumps, speeds and a list of bugs to follow', () => {
  const story = buildStory(NIGHT, KNOWN)
  const page = renderReplay(doc, { run: { id: 'n', name: 'Night one' }, story, index: 5, speed: 2 })
  assert.match(page.textContent, /Night one[\s\S]*Played from the log[\s\S]*Reviewer confirms that the bug is real/)
  const slider = page.querySelector('#replayAt')
  assert.deepEqual([slider.attributes.max, slider.attributes.value, slider.attributes['aria-label']], [String(story.moments.length - 1), '5', 'Moment'])
  assert.deepEqual(page.querySelectorAll('.dropOption').map(option => option.attributes['data-value']), ['all', 'B1'])
  assert.deepEqual(page.querySelectorAll('[data-do=replayspeed]').map(button => button.attributes['aria-pressed']), ['false', 'true', 'false'])
  assert.equal(page.querySelector('.replayPlay').textContent, 'Play')
  assert.equal(renderReplay(doc, { run: { id: 'n' }, story, index: 999 }).querySelector('.replayPlay').textContent, 'Play again')
  assert.equal(renderReplay(doc, { run: { id: 'n' }, story, playing: true }).querySelector('.replayPlay').textContent, 'Pause')
  assert.match(renderReplay(doc, { run: { id: 'n' }, story: { moments: [], stories: [] } }).textContent, /Nothing to play/)
  assert.equal(renderMoment(doc, { run: { id: 'n' }, moments: story.moments, index: 0, playing: true }).attributes.id, 'replayNow')
  assert.deepEqual([resolveRoute('#replay/n').route, resolveRoute('#replay/n').id, resolveRoute('#replay').route], ['replay', 'n', 'runs'])
})
