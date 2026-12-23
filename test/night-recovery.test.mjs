import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runNight } from '../src/night-crew.mjs'
import { FLAGS, world } from './night-world.mjs'

test('SonarQube findings are used while their file is unchanged since the scan, even when the branch moved on', async () => {
  const w = world()
  writeFileSync(join(w.dir, 'shop/cart.mjs'), 'export const cart = 1\n')
  writeFileSync(join(w.dir, 'shop/backlog.json'), '[]')
  const issue = (key, file) => ({ key, file, line: 1, rule: 'r', severity: 'MAJOR', message: 'm' })
  let scanned = null
  const files = []
  try {
    await runNight(['n1', '--hours', '0.0008', '--heartbeat-ms', '300', '--lanes', '1'], {
      ...w.deps, mutationScore: async () => ({ killed: 1, total: 2, score: 0.5, survivors: [{ id: 'm1' }] }),
      sonarStatus: async ({ sha }) => { scanned ??= sha; return { fresh: sha === scanned, revision: scanned, gate: 'ERROR', failing: [], issues: [issue('a', 'shop/tax.mjs'), issue('b', 'shop/cart.mjs')], total: 2, coverage: 70 } },
      runPackage: async ({ job }) => {
        if (job.kind === 'sonar') files.push(job.module)
        if (job.kind !== 'tests') return { status: 'clean', files: [], rounds: 1 }
        return { status: 'accepted', patch: 'write shop/tax.mjs', files: [{ path: 'shop/tax.mjs' }], proof: '1 of 1', rounds: 1 }
      }
    })
    assert.ok(files.includes('shop/cart.mjs'))
    assert.equal(w.git.messages.length > 0, true)
    assert.notEqual(scanned, w.git.heads.at(-1))
  } finally { w.clean() }
})

test('a branch that fails its tests after a commit is rolled back and the job is held', async () => {
  const w = world()
  try {
    let suites = 0
    const state = await runNight(FLAGS, {
      ...w.deps, runShopSuite: async () => ++suites === 2 ? { ok: false, pass: 1, fail: 1, failures: ['tax adds up'] } : { ok: true, pass: 24, fail: 0, failures: [] },
      runPackage: async ({ job }) => job.kind === 'feature' && job.attempt === 1 ? { status: 'accepted', patch: 'x', files: [], proof: 'p', rounds: 1 } : { status: 'held', reason: 'no', rounds: 3, files: [] }
    })
    assert.equal(w.git.resets, 1)
    assert.equal(state.counts.commits, 0)
    assert.match(state.jobs[0].reason, /tax adds up/)
    assert.match(w.read('morning-report.md'), /Nothing passed every check/)
  } finally { w.clean() }
})

test('quota waits do not use up a job, repeated errors do, and a restart resumes the same job', async () => {
  const w = world()
  try {
    let calls = 0
    const ids = []
    const state = await runNight([...FLAGS, '--no-push'], {
      ...w.deps, sleep: ms => new Promise(r => setTimeout(r, Math.min(ms, 5))),
      runPackage: async ({ job }) => {
        ids.push(job.id)
        calls++
        if (calls === 1) throw Object.assign(new Error('out of quota'), { kind: 'quota' })
        if (calls <= 4) throw new Error('boom')
        return { status: 'clean', files: [], rounds: 1 }
      }
    })
    assert.deepEqual(ids.slice(0, 5), ['J001', 'J001', 'J001', 'J001', 'J002'])
    assert.equal(state.stats.waits, 1)
    assert.equal(state.jobs[0].status, 'held')
    assert.equal(state.pr, null)
    const file = join(w.root, 'runs/n1/shift.json')
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...saved, ended: null, started: Date.now(), active: [{ job: { id: 'J099', kind: 'tests', agent: 'mutation', title: 't', data: {}, attempt: 1 }, startedAt: 1, step: 'make', trail: [] }] }))
    const again = []
    const resumed = await runNight([...FLAGS, '--no-push'], { ...w.deps, runPackage: async ({ job }) => { again.push(job.id); return { status: 'clean', files: [], rounds: 1 } } })
    assert.equal(again[0], 'J099')
    assert.equal(resumed.stats.restarts, 1)
    assert.match(w.read('morning-report.md'), /restarted 1 time and resumed/)
  } finally { w.clean() }
})

test('a crash right after the commit or right after the result is saved never repeats the work', async () => {
  const w = world()
  const current = { job: { id: 'J001', key: 'SHOP-1', kind: 'feature', agent: 'builder', title: 'Gift cards', data: {}, attempt: 1 }, title: 'Gift cards', startedAt: 1, step: 'commit', trail: [] }
  const result = { status: 'accepted', patch: 'write shop/giftcards.mjs', files: [{ path: 'shop/giftcards.mjs' }], proof: 'p', summary: 's', rounds: 1 }
  const runPackage = async ({ job }) => job.id === 'J001' ? result : { status: 'clean', files: [], rounds: 1 }
  const file = join(w.root, 'runs/n1/shift.json')
  try {
    await runNight([...FLAGS, '--no-push'], { ...w.deps, runPackage })
    const rewind = change => { const saved = JSON.parse(readFileSync(file, 'utf8')); writeFileSync(file, JSON.stringify({ ...saved, ended: null, started: Date.now(), active: [current], ...change(saved) })) }
    rewind(() => ({ jobs: [] }))
    const first = await runNight([...FLAGS, '--no-push'], { ...w.deps, runPackage })
    assert.equal(first.jobs[0].commit, w.git.heads[1])
    rewind(() => ({}))
    const second = await runNight([...FLAGS, '--no-push'], { ...w.deps, runPackage })
    assert.equal(second.jobs.filter(job => job.id === 'J001').length, 1)
    assert.equal(w.git.messages.length, 1)
    assert.equal(w.git.resets, 0)
  } finally { w.clean() }
})

test('a failed push is kept and reported, and a failed poll does not stop the night', async () => {
  const w = world()
  try {
    const state = await runNight(FLAGS, { ...w.deps, ensureDraft: async () => { throw new Error('offline') }, runPackage: async () => ({ status: 'clean', files: [], rounds: 1 }) })
    assert.match(state.localOnly, /offline/)
    const w2 = await runNight(['n2', ...FLAGS.slice(1)], { ...w.deps, sonarStatus: async () => { throw new Error('HTTP 502') }, runPackage: async () => ({ status: 'clean', files: [], rounds: 1 }) })
    assert.equal(w2.now.sonarIssues, null)
  } finally { w.clean() }
})
