import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { affectedModules, hashesOf, parseArgs, runNight } from '../src/night-crew.mjs'
import { decideContract } from '../src/contracts.mjs'
import { inspectCrewLog } from '../src/evidence.mjs'
import { activeAgent, agentRows, renderNightDigest, renderNightReport } from '../src/night-report.mjs'

function world() {
  const root = mkdtempSync(join(tmpdir(), 'tnm-night-'))
  const dir = join(root, 'integration')
  mkdirSync(join(dir, 'shop'), { recursive: true })
  mkdirSync(join(dir, 'test'))
  writeFileSync(join(dir, 'shop/tax.mjs'), 'export const tax = 1\n')
  writeFileSync(join(dir, 'shop/errors.mjs'), '')
  writeFileSync(join(dir, 'test/shop-tax.test.mjs'), "import { tax } from '../shop/tax.mjs'\n")
  writeFileSync(join(dir, 'shop/backlog.json'), JSON.stringify([{ id: 'SHOP-1', title: 'Gift cards', module: 'shop/giftcards.mjs', criteria: ['works'] }]))
  const git = { heads: ['a'.repeat(40)], messages: [], pushes: 0, resets: 0 }
  const integration = {
    dir, head: async () => git.heads.at(-1),
    apply: async patch => { if (patch.startsWith('write ')) writeFileSync(join(dir, patch.slice(6)), 'export const x = ' + git.heads.length + '\n') },
    commit: async text => { git.messages.push(text); git.heads.push(String(git.heads.length).repeat(40)); return git.heads.at(-1) },
    find: async text => { const i = git.messages.findLastIndex(m => m.includes(text)); return i < 0 ? null : git.heads[i + 1] }, reset: async sha => { git.resets++; git.heads.push(sha) }, push: async () => { git.pushes++ }
  }
  const deps = {
    repoDir: root, runsDir: join(root, 'runs'), signals: false, pollMs: 0, lastStartMs: 0, sleep: ms => new Promise(r => setTimeout(r, Math.min(ms, 40))),
    openIntegration: async () => integration, mutationScore: async () => ({ killed: 9, total: 10, score: 0.9, survivors: [] }), coverageOf: async () => 90,
    runShopSuite: async () => ({ ok: true, pass: 24 + git.messages.length, fail: 0, failures: [] }),
    ciStatus: async () => 'passed', ensureDraft: async () => ({ number: 7, url: 'https://github.com/x/y/pull/7' }),
    sonarStatus: async ({ sha }) => ({ fresh: true, revision: sha, gate: 'OK', failing: [], issues: [], total: 3 - git.messages.length, coverage: 90 }),
    ask: async () => '', agent: async () => ({ text: '', result: { verdict: 'approve' } })
  }
  return { root, git, deps, dir, read: name => readFileSync(join(root, 'runs/n1', name), 'utf8'), clean: () => rmSync(root, { recursive: true, force: true }) }
}

const FLAGS = ['n1', '--hours', '0.0006', '--heartbeat-ms', '300']

test('parseArgs validates flags', () => {
  const opts = parseArgs(['x', '--base', 'feat/shop', '--pace-ms', '5', '--no-push'])
  assert.deepEqual([opts.base, opts.paceMs, opts.push, opts.hours], ['feat/shop', 5, false, 6])
  for (const bad of [[], ['../x'], ['x', '--wat'], ['x', '--hours', '0'], ['x', '--base', '--evil']]) assert.throws(() => parseArgs(bad))
})

test('hashes and affected modules follow tests to the code they import', () => {
  const w = world()
  try {
    assert.deepEqual(Object.keys(hashesOf(w.dir)), ['shop/tax.mjs'])
    assert.deepEqual(affectedModules(w.dir, [{ path: 'test/shop-tax.test.mjs' }]), ['shop/tax.mjs'])
    assert.deepEqual(affectedModules(w.dir, [{ path: 'test/gone.test.mjs' }]), [])
  } finally { w.clean() }
})

test('a night builds a feature, proves a bug, fixes it, and reports every step', async () => {
  const w = world()
  const seen = []
  const runJob = async ({ job, workers, log }) => {
    seen.push(job.kind)
    log('omega', 'after_superstep', { next: ['review1'] })
    await workers.review('p', '.')
    if (job.kind === 'feature') return { status: 'accepted', patch: 'write shop/giftcards.mjs', files: [{ path: 'shop/giftcards.mjs' }], proof: '8 of 10 planted bugs caught', summary: 'Built gift cards.', rounds: 1, bugs: [{ title: 'Tax is wrong', module: 'shop/tax.mjs', expected: '2', actual: '1' }] }
    if (job.kind === 'bughunt' && job.data.bugId) return { status: 'accepted', patch: 'bug test', files: [{ path: 'test/shop-bug-tax.test.mjs' }], proof: 'fails today', summary: 'Tax', rounds: 1, bugs: [{ title: 'Tax rounds twice', module: 'shop/tax.mjs', expected: '2', actual: '1' }] }
    if (job.kind === 'bugfix') return { status: 'accepted', patch: 'write shop/tax.mjs', files: [{ path: 'shop/tax.mjs' }], proof: 'the failing test passes', summary: 'Rounds once.', rounds: 2, bugs: [] }
    return { status: 'clean', patch: '', files: [], summary: 'No bug found.', rounds: 1, bugs: [] }
  }
  try {
    // The from-copy for a bugfix is prepared by the real workspace module, so create it up front for the fake job.
    mkdirSync(join(w.root, 'runs/n1/jobs/J003/from'), { recursive: true })
    const state = await runNight(FLAGS, { ...w.deps, runJob })
    assert.deepEqual(seen.slice(0, 3), ['feature', 'bughunt', 'bugfix'])
    assert.equal(state.bugs[0].status, 'fixed')
    assert.equal(state.counts.commits, 2)
    assert.match(w.git.messages[0], /feature\(shop\): Gift cards[\s\S]*Proof: 8 of 10[\s\S]*Built-by: Tirion/)
    assert.equal(state.before.tests, 24)
    assert.equal(state.now.tests, 26)
    assert.deepEqual([state.before.sonarIssues, state.now.sonarIssues, state.now.features], [3, 1, 1])
    assert.ok(existsSync(join(w.root, 'runs/n1/jobs/J001/accepted.patch')))
    const report = w.read('morning-report.md')
    assert.match(report, /2 changes accepted/)
    assert.match(report, /Fixed: Tax rounds twice/)
    assert.match(report, /draft PR #7/)
    assert.match(w.read('morning-digest.txt'), /1 bug found and fixed/)
    const crew = JSON.parse(w.read('crew.json'))
    assert.equal(crew.agents.length, 9)
    assert.equal(crew.jobs[0].patch, undefined)
    const rows = w.read('night-shift.jsonl').trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(inspectCrewLog(rows, { minMs: 1000 }).findings, [])
    assert.equal((await runNight(FLAGS, { ...w.deps, runJob })).ended, state.ended)
    await assert.rejects(runNight(['n1', '--hours', '2'], w.deps), /settings changed/)
  } finally { w.clean() }
})

test('a job pauses for a bug in other code, the crew settles it, and the job goes on with its earlier work', async () => {
  const w = world()
  const seen = []
  const starts = []
  const runJob = async ({ job, startPatch }) => {
    seen.push(job.kind)
    starts.push(startPatch)
    const bug = { title: 'Tax rounds twice', module: 'shop/tax.mjs', expected: '2', actual: '1' }
    if (job.kind === 'feature' && seen.length === 1) return { status: 'blocked', patch: 'work so far', files: [], rounds: 1, reason: 'Paused: tax', blocked: { ...bug, by: 'reviewer' }, handoffs: [{ to: 'mutation', from: 'reviewer', module: 'shop/tax.mjs', reason: 'No test for a zero rate' }] }
    if (job.kind === 'bughunt') return { status: 'accepted', patch: 't', files: [{ path: 'test/shop-bug-tax.test.mjs' }], proof: 'fails', summary: 's', rounds: 1, bugs: [bug] }
    if (job.kind === 'contract') return { status: 'held', reason: 'no', files: [], rounds: 3 }
    return { status: 'accepted', patch: job.kind === 'feature' ? 'write shop/giftcards.mjs' : 'write shop/tax.mjs', files: [], proof: '1 of 1', summary: 's', rounds: 1 }
  }
  try {
    for (const id of ['J002', 'J003']) mkdirSync(join(w.root, `runs/n1/jobs/${id}/from`), { recursive: true })
    const state = await runNight(FLAGS, { ...w.deps, runJob, unfixedCopy: async () => {}, mutationScore: async () => ({ killed: 9, total: 10, score: 0.95, survivors: [{ id: 'm1' }] }) })
    assert.deepEqual(seen.slice(0, 3), ['feature', 'bughunt', 'bugfix'])
    const again = seen.indexOf('feature', 1)
    assert.equal(starts[again], 'work so far')
    assert.deepEqual([state.jobs[0].status, state.jobs[0].waitsFor], ['blocked', 'B1'])
    assert.equal(state.jobs.find(job => job.key === 'SHOP-1' && job.status === 'accepted').attempt, 1)
    assert.equal(state.jobs.find(job => job.kind === 'tests').askedBy, 'reviewer')
    assert.equal(state.requests[0].done, true)
    assert.match(w.read('night-shift.log'), /bug\.noticed[\s\S]*tests\.asked/)
    assert.match(w.read('morning-report.md'), /Paused/)
  } finally { w.clean() }
})

test('Scout chooses among the jobs, and its reason is kept', async () => {
  const w = world()
  try {
    const state = await runNight([...FLAGS, '--no-push'], {
      ...w.deps, ask: async prompt => prompt.includes('Hunt for bugs in tax.mjs') ? `RESULT: {"pick": ${/(\d+)\. \[hunter\]/.exec(prompt)[1]}, "why": "Tax touches money"}` : '',
      runJob: async () => ({ status: 'clean', files: [], rounds: 1 })
    })
    assert.deepEqual([state.jobs[0].kind, state.jobs[0].why], ['bughunt', 'Tax touches money'])
  } finally { w.clean() }
})

test('a fixed bug becomes a rule, and an approved rule joins the suite of every later job', async () => {
  const w = world()
  const seen = []
  const rules = []
  const runJob = async ({ job, dir }) => {
    seen.push(job.kind)
    rules.push(job.data.contracts)
    if (job.kind === 'bughunt') return { status: 'accepted', patch: 't', files: [{ path: 'test/shop-bug-tax.test.mjs' }], proof: 'fails', summary: 's', rounds: 1, bugs: [{ title: 'Tax rounds twice', module: 'shop/tax.mjs', expected: '2', actual: '1' }] }
    if (job.kind === 'contract') {
      mkdirSync(join(dir, 'ws/test'), { recursive: true })
      writeFileSync(join(dir, 'ws/test/shop-contract-tax.test.mjs'), 'guard')
      assert.match(job.data.unfixedDir, /unfixed$/)
      let left = 100
      const timer = setInterval(() => { if (!left--) clearInterval(timer); try { decideContract(join(w.root, 'runs/.contracts'), 'C1', 'approved'); clearInterval(timer) } catch { /* not proposed yet */ } }, 10)
      return { status: 'accepted', patch: 'c', files: [{ path: 'test/shop-contract-tax.test.mjs' }], proof: 'fails on the old code', summary: 's', rounds: 2, failures: ['too narrow'], draft: { title: 'Tax is rounded once', rule: 'Round once, at the end', why: 'One cent short' } }
    }
    return { status: 'accepted', patch: 'x', files: [{ path: 'shop/tax.mjs' }], proof: 'p', rounds: 1, summary: 's' }
  }
  try {
    writeFileSync(join(w.dir, 'shop/backlog.json'), '[]')
    for (const id of ['J002', 'J003', 'J004']) mkdirSync(join(w.root, `runs/n1/jobs/${id}/from`), { recursive: true })
    const state = await runNight(['n1', '--hours', '0.0009', '--heartbeat-ms', '300'], { ...w.deps, runJob, unfixedCopy: async () => {} })
    assert.deepEqual(seen.slice(0, 3), ['bughunt', 'bugfix', 'contract'])
    assert.equal(readFileSync(join(w.dir, 'test/shop-contract-tax.test.mjs'), 'utf8'), 'guard')
    assert.ok(w.git.messages.some(text => /contract\(shop\): Tax is rounded once[\s\S]*Approved by a person/.test(text)))
    assert.equal(state.jobs.find(job => job.kind === 'contract').commit, null)
    assert.match(w.read('morning-report.md'), /Rules you approved[\s\S]*Round once/)
    assert.equal(JSON.parse(w.read('crew.json')).contracts[0].testSource, undefined)

    // The next night starts with the approved rule. If the branch breaks it, that is reported instead of hidden.
    rmSync(join(w.dir, 'test/shop-contract-tax.test.mjs'))
    let suites = 0
    mkdirSync(join(w.root, 'runs/n2/jobs/J001/from'), { recursive: true })
    await runNight(['n2', '--hours', '0.0003', '--heartbeat-ms', '300'], { ...w.deps, runJob, unfixedCopy: async () => {}, runShopSuite: async () => ++suites === 2 ? { ok: false, output: 'tax', failures: [] } : { ok: true, pass: 1, failures: [] } })
    assert.match(readFileSync(join(w.root, 'runs/n2/morning-report.md'), 'utf8'), /./)
    const second = JSON.parse(readFileSync(join(w.root, 'runs/n2/shift.json'), 'utf8'))
    assert.deepEqual([second.bugs[0].contractId, second.bugs[0].foundBy], ['C1', 'keeper'])
    assert.match(second.bugs[0].patch, /shop-contract-tax[\s\S]*\+guard/)
    assert.equal(second.jobs[0].kind, 'bugfix')
    assert.equal(second.bugs[0].status, 'fixed')
    assert.equal(second.jobs.some(job => job.kind === 'contract' && job.key === 'contract:B1'), false)
  } finally { w.clean() }
})

test('SonarQube findings are used while their file is unchanged since the scan, even when the branch moved on', async () => {
  const w = world()
  writeFileSync(join(w.dir, 'shop/cart.mjs'), 'export const cart = 1\n')
  writeFileSync(join(w.dir, 'shop/backlog.json'), '[]')
  const issue = (key, file) => ({ key, file, line: 1, rule: 'r', severity: 'MAJOR', message: 'm' })
  let scanned = null
  const files = []
  try {
    await runNight(['n1', '--hours', '0.0008', '--heartbeat-ms', '300'], {
      ...w.deps, mutationScore: async () => ({ killed: 1, total: 2, score: 0.5, survivors: [{ id: 'm1' }] }),
      sonarStatus: async ({ sha }) => { scanned ??= sha; return { fresh: sha === scanned, revision: scanned, gate: 'ERROR', failing: [], issues: [issue('a', 'shop/tax.mjs'), issue('b', 'shop/cart.mjs')], total: 2, coverage: 70 } },
      runJob: async ({ job }) => {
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
      runJob: async ({ job }) => job.kind === 'feature' && job.attempt === 1 ? { status: 'accepted', patch: 'x', files: [], proof: 'p', rounds: 1 } : { status: 'held', reason: 'no', rounds: 3, files: [] }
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
      runJob: async ({ job }) => {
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
    writeFileSync(file, JSON.stringify({ ...saved, ended: null, started: Date.now(), current: { job: { id: 'J099', kind: 'tests', agent: 'mutation', title: 't', data: {}, attempt: 1 }, startedAt: 1, step: 'work2' } }))
    const again = []
    const resumed = await runNight([...FLAGS, '--no-push'], { ...w.deps, runJob: async ({ job }) => { again.push(job.id); return { status: 'clean', files: [], rounds: 1 } } })
    assert.equal(again[0], 'J099')
    assert.equal(resumed.stats.restarts, 1)
    assert.match(w.read('morning-report.md'), /restarted 1 time and resumed/)
  } finally { w.clean() }
})

test('a crash right after the commit or right after the result is saved never repeats the work', async () => {
  const w = world()
  const current = { job: { id: 'J001', key: 'SHOP-1', kind: 'feature', agent: 'builder', title: 'Gift cards', data: {}, attempt: 1 }, title: 'Gift cards', startedAt: 1, step: 'commit' }
  const result = { status: 'accepted', patch: 'write shop/giftcards.mjs', files: [{ path: 'shop/giftcards.mjs' }], proof: 'p', summary: 's', rounds: 1 }
  const runJob = async ({ job }) => job.id === 'J001' ? result : { status: 'clean', files: [], rounds: 1 }
  const file = join(w.root, 'runs/n1/shift.json')
  try {
    await runNight([...FLAGS, '--no-push'], { ...w.deps, runJob })
    const rewind = change => { const saved = JSON.parse(readFileSync(file, 'utf8')); writeFileSync(file, JSON.stringify({ ...saved, ended: null, started: Date.now(), current, ...change(saved) })) }
    rewind(() => ({ jobs: [] }))
    const first = await runNight([...FLAGS, '--no-push'], { ...w.deps, runJob })
    assert.equal(first.jobs[0].commit, w.git.heads[1])
    rewind(() => ({}))
    const second = await runNight([...FLAGS, '--no-push'], { ...w.deps, runJob })
    assert.equal(second.jobs.filter(job => job.id === 'J001').length, 1)
    assert.equal(w.git.messages.length, 1)
    assert.equal(w.git.resets, 0)
  } finally { w.clean() }
})

test('a failed push is kept and reported, and a failed poll does not stop the night', async () => {
  const w = world()
  try {
    const state = await runNight(FLAGS, { ...w.deps, ensureDraft: async () => { throw new Error('offline') }, runJob: async () => ({ status: 'clean', files: [], rounds: 1 }) })
    assert.match(state.localOnly, /offline/)
    const w2 = await runNight(['n2', ...FLAGS.slice(1)], { ...w.deps, sonarStatus: async () => { throw new Error('HTTP 502') }, runJob: async () => ({ status: 'clean', files: [], rounds: 1 }) })
    assert.equal(w2.now.sonarIssues, null)
  } finally { w.clean() }
})

test('report helpers name the agent at work', () => {
  assert.equal(activeAgent(null), null)
  assert.equal(activeAgent({ agent: 'builder', step: 'review2' }), 'reviewer')
  assert.equal(activeAgent({ agent: 'builder', step: 'check1' }), 'sentinel')
  assert.equal(activeAgent({ agent: 'builder', step: 'work1' }), 'builder')
  const state = {
    name: 'n', started: 0, ended: 3600000, branch: 'night/n', pr: null, localOnly: 'offline', before: null, now: { gate: 'ERROR', coverage: 81.25, mutationScore: 0.5 },
    current: { agent: 'sonar', step: 'work1', title: 'T' }, counts: { planned: 1, reviews: 2, approvals: 1, checks: 1, commits: 1, reverts: 0 },
    jobs: [{ agent: 'sonar', status: 'held', title: 'S', attempt: 1, reason: 'a\nb', findings: 2 }], bugs: [{ status: 'dismissed', module: 'shop/a.mjs', items: [{ title: 'x', expected: 1, actual: 2 }] }],
    stats: { restarts: 0, waits: 1, waitedMin: 4, tirionCalls: 3, costUsd: 0.5 }
  }
  const text = renderNightReport(state)
  assert.match(text, /Not a bug: x/)
  assert.match(text, /S, try 1: a b/)
  assert.match(text, /81.3%|81.2%/)
  assert.match(text, /not pushed: offline/)
  assert.equal(agentRows(state).find(row => row.id === 'sonar').status, 'working')
  assert.match(renderNightDigest(state), /0 changes accepted, 1 held/)
})
