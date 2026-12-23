import { test } from 'node:test'
import assert from 'node:assert/strict'
import { candidates, followUp, nextJob } from '../src/planner.mjs'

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
  const bugs = [{ id: 'B1', status: 'fixed', commit: 'abc', unfixedDir: '/before', module: 'shop/tax.mjs', title: 'rounds twice', items: [{ title: 'x' }] }]
  const job = nextJob({ backlog, hashes, bugs })
  assert.deepEqual([job.kind, job.agent, job.data.unfixedDir], ['contract', 'keeper', '/before'])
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

test('a module that passed the check room is not inspected again until it changes', () => {
  const checked = { 'shop/cart.mjs': 'h1', 'shop/tax.mjs': 'old' }
  assert.deepEqual(candidates({ hashes, checked }).map(job => job.module), ['shop/tax.mjs'])
})

test('a rule for a fixed bug and a repair for a broken rule follow by themselves', () => {
  const fixed = { id: 'B1', status: 'fixed', unfixedDir: '/before', module: 'shop/tax.mjs', title: 'x' }
  const broken = { id: 'B2', status: 'found', contractId: 'C1', testFile: 'test/shop-contract-tax.test.mjs', module: 'shop/tax.mjs', title: 'y' }
  assert.equal(followUp(candidates({ backlog, bugs: [fixed] })).kind, 'contract')
  const repair = followUp(candidates({ backlog, bugs: [fixed, broken] }))
  assert.deepEqual([repair.kind, repair.signal], ['bugfix', 'Saved code breaks a rule you approved'])
  assert.equal(followUp(candidates({ backlog, bugs: [{ ...broken, testFile: undefined, contractId: undefined }] })), null)
  assert.equal(candidates({ bugs: [{ ...fixed, contractId: 'C1' }] }).length, 0)
})
