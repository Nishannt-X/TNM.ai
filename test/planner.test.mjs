import { test } from 'node:test'
import assert from 'node:assert/strict'
import { candidates, nextJob, waitsFor } from '../src/planner.mjs'

const backlog = [{ id: 'SHOP-1', title: 'Gift cards', module: 'shop/giftcards.mjs', criteria: ['a'] }]
const hashes = { 'shop/cart.mjs': 'h1', 'shop/tax.mjs': 'h2' }
const issue = (key, file, severity = 'MAJOR', line = 1) => ({ key, file, severity, line, rule: 'r', message: 'm' })
const scores = { 'shop/tax.mjs': { score: 0.5, killed: 1, total: 2, survivors: [{ id: 'm1' }] } }

test('kinds of work take turns, least tried first', () => {
  const known = { backlog, hashes, sonarFresh: true, sonarIssues: [issue('k', 'shop/cart.mjs')], scores }
  const history = []
  const kinds = []
  for (let i = 0; i < 4; i++) {
    const job = nextJob({ ...known, history })
    kinds.push(job.kind)
    history.push({ ...job, status: 'accepted' })
  }
  assert.deepEqual(kinds, ['feature', 'bughunt', 'sonar', 'tests'])
  assert.deepEqual(history.map(j => j.id), ['J001', 'J002', 'J003', 'J004'])
  assert.deepEqual(history.map(j => j.agent), ['builder', 'hunter', 'sonar', 'mutation'])
})

test('confirmed bugs come first, then suspected ones', () => {
  const bugs = [
    { id: 'B1', status: 'noticed', module: 'shop/cart.mjs', title: 's', foundBy: 'builder' },
    { id: 'B2', status: 'found', module: 'shop/tax.mjs', title: 'rounds twice', tests: ['t1'] }
  ]
  const fix = nextJob({ backlog, hashes, bugs })
  assert.equal(fix.kind, 'bugfix')
  assert.match(fix.goal, /t1/)
  const check = nextJob({ backlog, hashes, bugs, history: [{ ...fix, status: 'accepted' }] })
  assert.equal(check.kind, 'bughunt')
  assert.equal(check.data.bugId, 'B1')
})

test('a fixed bug becomes a contract, and features are hunted against their own criteria', () => {
  const bugs = [{ id: 'B1', status: 'fixed', commit: 'abc', module: 'shop/tax.mjs', title: 'rounds twice', items: [{ title: 'x' }] }]
  const job = nextJob({ backlog, hashes, bugs })
  assert.deepEqual([job.kind, job.agent, job.data.fixCommit], ['contract', 'keeper', 'abc'])
  const history = [{ ...job, status: 'accepted' }, { kind: 'feature', key: 'SHOP-1', status: 'accepted' }]
  assert.deepEqual(nextJob({ backlog, hashes: { 'shop/giftcards.mjs': 'h' }, bugs, history }).criteria, ['a'])
})

test('a failed job gets one more try with its failure, then rests', () => {
  const first = nextJob({ backlog })
  const second = nextJob({ backlog, history: [{ ...first, status: 'held', reason: 'suite failed' }] })
  assert.equal(second.attempt, 2)
  assert.equal(second.data.previousFailure, 'suite failed')
  assert.equal(nextJob({ backlog, history: [{ ...first, status: 'held' }, { ...second, status: 'held' }] }), null)
})

test('SonarQube findings wait for a fresh scan and are grouped by file', () => {
  const sonarIssues = [issue('a', 'shop/cart.mjs', 'MINOR'), issue('b', 'shop/tax.mjs', 'CRITICAL', 9), issue('c', 'shop/tax.mjs', 'MINOR', 2), issue('d', 'src/other.mjs')]
  assert.equal(nextJob({ sonarIssues, hashes: {}, sonarFresh: true }), null)
  const history = [{ id: 'x', kind: 'bughunt', module: 'shop/cart.mjs', key: 'z', status: 'clean' }]
  assert.equal(nextJob({ sonarIssues, hashes, history }).kind, 'bughunt')
  const job = nextJob({ sonarIssues, hashes, history, sonarFresh: true })
  assert.equal(job.module, 'shop/tax.mjs')
  assert.deepEqual(job.data.findings.map(f => f.key), ['b', 'c'])
})

test('modules are hunted again only after they change', () => {
  const history = Object.entries(hashes).map(([m, h], i) => ({ id: 'J' + i, kind: 'bughunt', module: m, key: `hunt:${m}:${h}`, status: 'clean' }))
  assert.equal(nextJob({ hashes, history }), null)
  assert.equal(nextJob({ hashes: { ...hashes, 'shop/tax.mjs': 'new' }, history }).module, 'shop/tax.mjs')
  assert.equal(nextJob({ scores: { 'shop/tax.mjs': { score: 0.95, survivors: [{}] } }, hashes, history }), null)
})

test('a paused job waits for its bug, then comes back first and keeps its tries', () => {
  const paused = { id: 'J1', key: 'SHOP-1', kind: 'feature', title: 'Gift cards', status: 'blocked', waitsFor: 'B1', reason: 'Paused' }
  const bug = { id: 'B1', status: 'noticed', module: 'shop/tax.mjs', title: 'rounds twice', foundBy: 'reviewer' }
  const list = candidates({ backlog, hashes, bugs: [bug], history: [paused] })
  assert.equal(list[0].data.bugId, 'B1')
  assert.match(list[0].signal, /reviewer noticed it[\s\S]*"Gift cards" is paused/)
  assert.equal(list.some(job => job.key === 'SHOP-1'), false)
  assert.match(candidates({ hashes, bugs: [{ ...bug, status: 'found' }], history: [paused] })[0].signal, /paused until it is fixed/)
  const after = candidates({ backlog, hashes, bugs: [{ ...bug, status: 'dismissed' }], history: [paused] })
  assert.equal(after[0].key, 'SHOP-1')
  assert.equal(after[0].attempt, 1)
  assert.match(after[0].signal, /settled now/)
  // Nobody could settle the bug, so the job must not wait for ever.
  const stuck = [paused, ...[1, 2].map(n => ({ id: 'K' + n, key: 'check:B1', status: 'held' }))]
  assert.equal(waitsFor(stuck, [bug], 'SHOP-1'), null)
  assert.equal(waitsFor([], [bug], 'SHOP-1'), null)
  const often = [1, 2, 3, 4].map(n => ({ ...paused, id: 'J' + n }))
  assert.equal(candidates({ backlog, history: often }).length, 0)
})

test('a request from another agent brings good tests back on the list', () => {
  const good = { 'shop/tax.mjs': { score: 0.95, killed: 19, total: 20, survivors: [{ id: 'm1' }] } }
  const requests = [{ to: 'mutation', from: 'reviewer', module: 'shop/tax.mjs', reason: 'Nothing tests a zero rate', done: false }]
  assert.equal(candidates({ scores: good, hashes }).some(job => job.kind === 'tests'), false)
  const job = candidates({ scores: good, hashes, requests })[0]
  assert.deepEqual([job.kind, job.askedBy, job.data.request], ['tests', 'reviewer', 'Nothing tests a zero rate'])
  assert.equal(candidates({ scores: good, hashes, requests: [{ ...requests[0], done: true }] }).some(j => j.kind === 'tests'), false)
})
