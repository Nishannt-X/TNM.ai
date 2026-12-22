import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { REGRESSION_TEST, briefTask, deriveTasks, loopNarratives, openBus, regressionTestSource, settleRequest } from '../src/bus.mjs'

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'tnm-bus-'))
}

const held = (stage, extra = {}) => ({
  key: 'AX1', status: 'held', updatedAt: 't1', reopened: 0, issue: { file: 'src/proof.mjs', line: 12, rule: 'javascript:S1' },
  verification: { stage, output: 'not ok 3 - prices' }, review: { notes: 'Changes rounding for negative inputs' }, ...extra
})
const testsItem = (status, extra = {}) => ({
  key: 'tests:src/proof.mjs:0123456789ab', kind: 'tests', file: 'src/proof.mjs', testFile: 'proof.night.test.mjs', status, updatedAt: 'u1',
  verification: { stage: status === 'pending_approval' ? 'mutation' : 'mutation', killed: 9, total: 12 }, ...extra
})

test('publish dedupes on type+key, next honours priority then age, claim/complete/fail/release move state', () => {
  const dir = tempDir()
  let now = Date.UTC(2026, 11, 22)
  try {
    const bus = openBus(join(dir, 'bus.json'), { clock: () => now })
    assert.throws(() => bus.publish({ type: '', key: 'x' }), /type and a key/)
    const low = bus.publish({ type: 'tests.request', key: 'file:a', from: 'sonar', to: 'mutation', priority: 3, payload: { file: 'a' } })
    now += 1000
    const high = bus.publish({ type: 'sonar.retry', key: 'AX1', from: 'mutation', to: 'sonar', priority: 1 })
    now += 1000
    const highLater = bus.publish({ type: 'tests.request', key: 'sonar:AX2', from: 'sonar', to: 'mutation', priority: 1 })
    assert.equal(bus.publish({ type: 'tests.request', key: 'file:a' }), null)
    assert.equal(bus.publish({ type: 'sonar.retry', key: 'file:a', priority: 'junk' }).priority, 3)
    assert.equal(bus.publish({ type: 'x', key: 'clamp', priority: 99 }).priority, 9)
    assert.equal(bus.next().id, high.id)
    assert.equal(bus.next('mutation').id, highLater.id)
    assert.equal(bus.next('nobody'), null)

    assert.equal(bus.claim(high.id).attempts, 1)
    assert.equal(bus.claim(high.id), null, 'cannot claim twice')
    assert.equal(bus.next().id, highLater.id)
    assert.equal(bus.release(high.id, { reason: 'quota' }, new Date(now + 60000).toISOString()).status, 'open')
    assert.equal(bus.next(null, now).id, highLater.id, 'released task waits for notBefore')
    assert.equal(bus.next(null, now + 60000).id, high.id)
    assert.equal(bus.complete(high.id, { ok: 1 }).status, 'done')
    assert.equal(bus.complete(high.id), null, 'done is final')
    assert.equal(bus.fail(low.id, { reason: 'nope' }).status, 'failed')
    assert.equal(bus.release(low.id), null)
    assert.equal(bus.complete('t999'), null)

    const stats = bus.stats()
    assert.deepEqual({ ...stats, byType: undefined }, { total: 5, open: 3, claimed: 0, done: 1, failed: 1, byType: undefined })
    assert.equal(stats.byType['tests.request'], 2)
    assert.equal(bus.open().length, 3)
    assert.equal(bus.recent(2).length, 2)
    assert.deepEqual(briefTask(low).payload, { file: 'a', issueKey: null, reason: null, testFile: null })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('bus persists atomically, reclaims claimed tasks after a crash and survives a corrupt file', () => {
  const dir = tempDir()
  const file = join(dir, 'runs', 'bus.json')
  try {
    const first = openBus(file)
    const a = first.publish({ type: 'tests.request', key: 'k1', priority: 1 })
    first.publish({ type: 'suite.extend', key: 'k2', priority: 1 })
    first.claim(a.id)
    assert.ok(existsSync(file))
    assert.ok(!existsSync(file + '.tmp'))

    const second = openBus(file)
    assert.equal(second.tasks.length, 2)
    assert.equal(second.publish({ type: 'tests.request', key: 'k1' }), null, 'dedupe survives restarts')
    const stuck = second.reclaim()
    assert.deepEqual(stuck.map(t => t.id), [a.id])
    assert.equal(second.tasks[0].status, 'open')
    assert.deepEqual(second.reclaim(), [])
    assert.equal(second.publish({ type: 'x', key: 'k3' }).id, 't3', 'ids keep counting after reload')

    writeFileSync(file, '{not json')
    const third = openBus(file)
    assert.equal(third.tasks.length, 0)
    assert.ok(readdirSync(join(dir, 'runs')).some(name => name.startsWith('bus.json.corrupt-')))
    writeFileSync(file, JSON.stringify({ tasks: [{ id: 't1', type: 'a', key: 'b', status: 'open' }, { bogus: true }] }))
    assert.equal(openBus(file).tasks.length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('R1: a fix held at review or tests asks the Mutation Hunter for tests, once', () => {
  const [review] = deriveTasks({ before: [], after: [held('review')], lane: 'sonar' })
  assert.equal(review.type, 'tests.request')
  assert.equal(review.key, 'sonar:AX1')
  assert.equal(review.to, 'mutation')
  assert.equal(review.priority, 1)
  assert.deepEqual({ ...review.payload, notes: undefined }, { file: 'src/proof.mjs', line: 12, issueKey: 'AX1', rule: 'javascript:S1', reason: 'reviewer rejected fix', notes: undefined })
  assert.match(review.payload.notes, /negative inputs/)

  const [tests] = deriveTasks({ before: [], after: [held('tests')], lane: 'sonar' })
  assert.equal(tests.payload.reason, 'fix broke tests')
  assert.match(tests.payload.notes, /not ok 3/)
  assert.equal(deriveTasks({ before: [], after: [held('tests', { verification: { stage: 'tests' } })], lane: 'sonar' })[0].payload.notes, 'Isolated tests failed')
  assert.equal(deriveTasks({ before: [], after: [held('review', { review: null })], lane: 'sonar' })[0].payload.notes, 'Reviewer requested changes')

  assert.deepEqual(deriveTasks({ before: [], after: [held('review', { reopened: 1 })], lane: 'sonar' }), [], 'reopened items never loop')
  assert.deepEqual(deriveTasks({ before: [held('review')], after: [held('review')], lane: 'sonar' }), [], 'unchanged items are ignored')
  assert.deepEqual(deriveTasks({ before: [], after: [held('syntax')], lane: 'sonar' }), [])
  assert.deepEqual(deriveTasks({ before: [], after: [{ key: 'n', status: 'held', verification: { stage: 'review' } }], lane: 'sonar' }), [])
  assert.deepEqual(deriveTasks({ lane: 'patrol' }), [])
})

test('R2: a ready fix asks for hardening tests unless the file is already guarded or untestable', () => {
  const ready = { key: 'AX9', status: 'pending_approval', updatedAt: 't2', issue: { file: 'src/proof.mjs', line: 4 } }
  const [task] = deriveTasks({ before: [], after: [ready], lane: 'sonar' })
  assert.equal(task.key, 'file:src/proof.mjs')
  assert.equal(task.priority, 3)
  assert.equal(task.payload.reason, 'harden the fixed area')
  assert.equal(task.payload.issueKey, undefined)
  assert.deepEqual(deriveTasks({ before: [], after: [ready], lane: 'sonar', tests: [{ file: 'src/proof.mjs' }] }), [])
  assert.deepEqual(deriveTasks({ before: [], after: [{ ...ready, issue: { file: 'src/console.mjs', line: 1 } }], lane: 'sonar' }), [])
})

test('R3: accepted tests extend the Sonar suite and, for an R1 request, trigger a stronger retry', () => {
  const request = { id: 't1', type: 'tests.request', payload: { file: 'src/proof.mjs', issueKey: 'AX1', reason: 'reviewer rejected fix', notes: 'Too broad' } }
  const tasks = deriveTasks({ before: [], after: [testsItem('pending_approval')], lane: 'mutation', request })
  assert.deepEqual(tasks.map(t => t.type), ['suite.extend', 'sonar.retry'])
  const [extend, retry] = tasks
  assert.equal(extend.key, 'tests:src/proof.mjs:0123456789ab')
  assert.equal(extend.payload.testFile, 'proof.night.test.mjs')
  assert.equal(retry.key, 'AX1')
  assert.equal(retry.priority, 1)
  assert.equal(retry.parent, 't1')
  assert.equal(retry.payload.withTests, true)
  assert.match(retry.payload.hint, /Too broad/)
  assert.match(retry.payload.hint, /New mutation-verified tests now guard src\/proof\.mjs: proof\.night\.test\.mjs \(killed 9\/12 mutants\)\. Make sure your fix keeps them passing\./)

  // Routine mutation runs (no request) only extend the suite; R2 requests never trigger a retry.
  assert.deepEqual(deriveTasks({ before: [], after: [testsItem('pending_approval')], lane: 'mutation' }).map(t => t.type), ['suite.extend'])
  const harden = { id: 't2', payload: { file: 'src/proof.mjs', reason: 'harden the fixed area' } }
  assert.deepEqual(deriveTasks({ before: [], after: [testsItem('pending_approval')], lane: 'mutation', request: harden }).map(t => t.type), ['suite.extend'])
  assert.deepEqual(settleRequest(harden, testsItem('pending_approval')).result, { testFile: 'proof.night.test.mjs', killed: 9, total: 12, itemKey: 'tests:src/proof.mjs:0123456789ab' })
})

test('R3b: when the Mutation Hunter cannot help, the fix still gets a second chance with the notes', () => {
  const request = { id: 't1', payload: { file: 'src/proof.mjs', issueKey: 'AX1', reason: 'fix broke tests', notes: 'not ok 3' } }
  const heldTests = deriveTasks({ before: [], after: [testsItem('held')], lane: 'mutation', request })
  assert.deepEqual(heldTests.map(t => [t.type, t.priority]), [['sonar.retry', 2]])
  assert.equal(heldTests[0].payload.withTests, false)
  assert.match(heldTests[0].payload.hint, /fix broke tests\): not ok 3/)
  assert.doesNotMatch(heldTests[0].payload.hint, /New mutation-verified/)
  assert.match(heldTests[0].cause, /tests held at mutation/)

  const none = settleRequest(request, undefined)
  assert.equal(none.ok, false)
  assert.equal(none.result.reason, 'Mutation Hunter produced no tests')
  const untestable = settleRequest(request, testsItem('pending_approval'), { reason: 'not testable' })
  assert.equal(untestable.ok, false)
  assert.deepEqual(untestable.tasks.map(t => t.type), ['sonar.retry'])
  assert.equal(settleRequest({ payload: { file: 'x', issueKey: 'K' } }, testsItem('deferred', { verification: {} })).result.reason, 'tests deferred')
  assert.equal(settleRequest({ payload: { file: 'x', issueKey: 'K' } }, undefined).tasks[0].payload.hint, '')
})

test('regression test source pins the original price', () => {
  const source = regressionTestSource({ input: { subtotal: 35, member: true }, expected: 0, after: 5 })
  assert.match(source, /import price from '\.\.\/sample\/pricing\.js'/)
  assert.match(source, /assert\.equal\(price\(\{"subtotal":35,"member":true\}\), 0\)/)
  assert.match(source, /refactor returned 5/)
  assert.equal(REGRESSION_TEST, 'pricing-regression.night.test.mjs')
})

test('loop narratives tell each handoff story honestly', () => {
  const request = (status, result, extra = {}) => ({ type: 'tests.request', status, result, payload: { file: 'src/x.mjs', line: 12, issueKey: 'AX1', reason: 'reviewer rejected fix' }, ...extra })
  const retry = (status, result = null, withTests = true) => ({ type: 'sonar.retry', key: 'AX1', status, result, payload: { withTests } })
  const sonar = status => [{ key: 'AX1', status, verification: { stage: 'review' } }]
  const story = (tasks, items = []) => loopNarratives(tasks, { sonar: items })[0]

  assert.equal(story([request('done', { killed: 9, total: 12 }), retry('done')], sonar('pending_approval')),
    'Reviewer rejected fix for src/x.mjs:12 → Mutation Hunter wrote tests (killed 9/12) → Sonar Fixer retried with stronger suite → draft ready')
  assert.match(story([request('failed', { reason: 'tests held' }), retry('done', null, false)], sonar('held')), /added no tests \(tests held\) → Sonar Fixer retried with reviewer feedback → held again \(review\)/)
  assert.match(story([request('open')]), /waiting for Mutation Hunter$/)
  assert.match(story([request('done', {}), retry('open')]), /killed 0\/0\) → Sonar Fixer retry queued$/)
  assert.match(story([request('done', {}), retry('failed', { reason: 'Already reopened once' })]), /retry refused \(Already reopened once\)$/)
  assert.match(story([request('done', {}), retry('done')], sonar('deferred')), /retry due$/)
  assert.match(story([request('done', {}), retry('done')], sonar('resolved_upstream')), /resolved upstream$/)
  assert.match(story([request('done', {}), retry('done')]), /item missing$/)
  assert.match(story([request('done', {}, { payload: { file: 'src/x.mjs', line: 3, issueKey: 'AX1' } })]), /^Fix rejected for src\/x\.mjs:3/)

  const harden = (status, result) => ({ type: 'tests.request', status, result, payload: { file: 'src/y.mjs' } })
  assert.equal(story([harden('done', { killed: 3, total: 4 })]), 'Fix ready for src/y.mjs → Mutation Hunter hardened tests (killed 3/4)')
  assert.match(story([harden('done', { reused: true, testFile: 'y.night.test.mjs' })]), /already guarded by y\.night\.test\.mjs/)
  assert.match(story([harden('failed', { reason: 'tests held' })]), /no extra tests \(tests held\)/)
  assert.match(story([harden('open')]), /queued for Mutation Hunter/)

  const extend = (status, result) => ({ type: 'suite.extend', status, result, payload: { file: 'src/y.mjs', testFile: 'y.night.test.mjs', killed: 3, total: 4 } })
  assert.match(story([extend('done')]), /y\.night\.test\.mjs for src\/y\.mjs \(killed 3\/4\) → added to Sonar Fixer's verification suite/)
  assert.match(story([extend('failed', { reason: 'missing' })]), /not added \(missing\)/)
  assert.match(story([extend('open')]), /pending$/)

  const lock = (status, result) => ({ type: 'interlock', status, result, payload: { sha: 'abcdef0123' } })
  assert.match(story([lock('claimed')]), /main abcdef0 → Sonar Fixer and Mutation Hunter paused \(still on\)/)
  assert.match(story([lock('done', { liftedBy: '1234567890' })]), /lifted when 1234567 passed/)
  assert.match(story([lock('done', { supersededBy: '99999999' })]), /superseded by 9999999/)
  assert.match(story([lock('failed', { reason: 'boom' })]), /interlock error \(boom\)/)

  const regression = (status, result) => ({ type: 'regression', status, result, payload: { input: { subtotal: 35 }, before: 0, after: 5 } })
  assert.match(story([regression('done', { testFile: REGRESSION_TEST })]), /original 0, refactor 5\) → regression test drafted: test\/pricing-regression\.night\.test\.mjs/)
  assert.match(story([regression('done', {})]), /drafted: test\/pricing-regression/)
  assert.match(story([regression('failed', { reason: 'disagrees' })]), /no draft \(disagrees\)/)
  assert.match(story([regression('open')]), /drafting$/)

  assert.deepEqual(loopNarratives([retry('done'), { type: 'other', payload: {} }]), [])
  assert.deepEqual(loopNarratives([]), [])
})

test('bus.json is plain JSON a human can read in the morning', () => {
  const dir = tempDir()
  try {
    const bus = openBus(join(dir, 'bus.json'))
    bus.publish({ type: 'tests.request', key: 'k', payload: { file: 'src/a.mjs' }, cause: 'R1 test' })
    const body = JSON.parse(readFileSync(join(dir, 'bus.json'), 'utf8'))
    assert.equal(body.version, 1)
    assert.equal(body.tasks[0].cause, 'R1 test')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
