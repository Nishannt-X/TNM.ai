import { test } from 'node:test'
import assert from 'node:assert/strict'
import { candidates, followUp, forMakers, nextJob } from '../src/planner.mjs'

const backlog = [{ id: 'SHOP-1', title: 'Gift cards', module: 'shop/giftcards.mjs', criteria: ['a'] }]
const hashes = { 'shop/cart.mjs': 'h1', 'shop/tax.mjs': 'h2' }
const issue = (key, file, severity = 'MAJOR', line = 1) => ({ key, file, severity, line, rule: 'r', message: 'm' })
const scores = { 'shop/tax.mjs': { score: 0.5, killed: 1, total: 2, survivors: [{ id: 'm1' }] } }

const checked = { ...hashes }
const kinds = known => candidates(known).map(job => job.kind)

test('the three makers take turns, and nobody else gets work from Scout', () => {
  const known = { backlog, hashes, checked, sonarFresh: true, sonarIssues: [issue('k', 'shop/cart.mjs')], scores }
  const history = []
  for (let i = 0; i < 3; i++) history.push({ ...nextJob({ ...known, history }), status: 'accepted' })
  assert.deepEqual(history.map(j => [j.id, j.kind, j.agent]), [['J001', 'feature', 'builder'], ['J002', 'sonar', 'sonar'], ['J003', 'tests', 'mutation']])
  const all = candidates({ ...known, bugs: [{ id: 'B1', status: 'found', module: 'shop/tax.mjs', title: 'x' }, { id: 'B2', status: 'noticed', module: 'shop/cart.mjs', title: 'y', foundBy: 'keeper' }] })
  assert.ok(forMakers(all).every(job => ['builder', 'sonar', 'mutation'].includes(job.agent)))
})

test('a maker who is busy gets nothing, and one without a package goes first', () => {
  const options = candidates({ backlog, hashes, scores })
  assert.deepEqual([...new Set(forMakers(options, { busy: ['mutation'] }).map(job => job.agent))], ['builder'])
  assert.deepEqual([...new Set(forMakers(options, { onTheWay: ['builder'] }).map(job => job.agent))], ['mutation'])
  assert.equal(forMakers(options, { onTheWay: ['builder', 'mutation'] }).length, options.length)
  assert.deepEqual(forMakers(options, { busy: ['builder', 'mutation'] }), [])
})

test('a module that is being changed right now is left alone', () => {
  const active = { id: 'J001', kind: 'tests', key: 'other', module: 'shop/tax.mjs', status: 'active' }
  assert.deepEqual(candidates({ hashes, scores, history: [active] }).map(job => job.module), ['shop/cart.mjs'])
  assert.deepEqual(kinds({ hashes, checked, history: [active], bugs: [{ id: 'B1', status: 'found', module: 'shop/tax.mjs', title: 'x' }] }), [])
  assert.deepEqual(candidates({ backlog, history: [{ id: 'J001', kind: 'feature', key: 'SHOP-1', module: 'shop/giftcards.mjs', status: 'active' }] }), [])
})

test('a confirmed bug comes first, and a suspected one goes through Mutation Hunter', () => {
  const bugs = [
    { id: 'B1', status: 'noticed', module: 'shop/cart.mjs', title: 's', foundBy: 'builder' },
    { id: 'B2', status: 'found', module: 'shop/tax.mjs', title: 'rounds twice', tests: ['t1'] }
  ]
  const fix = nextJob({ hashes, checked, bugs })
  assert.equal(fix.kind, 'bugfix')
  assert.match(fix.goal, /t1/)
  const check = nextJob({ hashes, checked, bugs, history: [{ ...fix, status: 'accepted' }] })
  assert.deepEqual([check.kind, check.agent, check.data.bugId, check.data.suspicion.title, check.data.inspect], ['tests', 'mutation', 'B1', 's', true])
})

test('a fixed bug becomes a contract, and features are checked against their own criteria', () => {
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
  assert.equal(nextJob({ sonarIssues, hashes, checked }), null)
  const job = nextJob({ sonarIssues, hashes, checked, sonarFresh: true })
  assert.equal(job.module, 'shop/tax.mjs')
  assert.deepEqual(job.data.findings.map(f => f.key), ['b', 'c'])
})

test('a module is checked once, again after it changes, and longer while its tests are weak', () => {
  assert.equal(nextJob({ hashes, checked }), null)
  const [job] = candidates({ hashes, checked: { ...checked, 'shop/tax.mjs': 'old' } })
  assert.deepEqual([job.module, job.title, job.data.inspect], ['shop/tax.mjs', 'Test tax.mjs against its spec', true])
  assert.equal(nextJob({ hashes, checked, scores }).data.survivors.length, 1)
  assert.equal(nextJob({ hashes, checked, scores: { 'shop/tax.mjs': { score: 0.95, survivors: [{}] } } }), null)
})

test('a rule for a fixed bug and a repair for a broken rule follow by themselves', () => {
  const fixed = { id: 'B1', status: 'fixed', unfixedDir: '/before', module: 'shop/tax.mjs', title: 'x' }
  const broken = { id: 'B2', status: 'found', contractId: 'C1', testFile: 'test/shop-contract-tax.test.mjs', module: 'shop/tax.mjs', title: 'y' }
  assert.equal(followUp(candidates({ backlog, bugs: [fixed] })).kind, 'contract')
  const repair = followUp(candidates({ backlog, bugs: [fixed, broken] }))
  assert.deepEqual([repair.kind, repair.signal], ['bugfix', 'Saved code breaks a rule you approved'])
  assert.equal(followUp(candidates({ backlog, bugs: [{ ...broken, testFile: undefined, contractId: undefined }] })).kind, 'bugfix')
  assert.equal(followUp(candidates({ backlog })), null)
  assert.equal(candidates({ bugs: [{ ...fixed, contractId: 'C1' }] }).length, 0)
})
