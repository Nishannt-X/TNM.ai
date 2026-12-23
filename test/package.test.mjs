import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { provesFix, verifyJob, weakestModule } from '../src/checks.mjs'
import { buildHuntPrompt, buildJudgePrompt, cleanBugs, route, runPackage, startState } from '../src/package.mjs'

const feature = { id: 'J1', kind: 'feature', agent: 'builder', title: 'Gift wrap', goal: 'Build it', criteria: ['Wrap costs 3'], module: 'shop/wrap.mjs', attempt: 1, data: {} }
const bug = { title: 'Free wrap for one item', module: 'shop/wrap.mjs', expected: '3', actual: '0', spec: 'Wrap costs 3', input: 'wrap(1)' }
const ok = { ok: true, proof: 'fine' }
const APPROVE = { real: [], verdict: 'approve' }
const at = (stop, extra = {}, job = feature) => ({ ...startState(job), at: stop, ...extra })
const next = (job, state, seen) => { const { at: stop, end } = route(job, state, seen); return end ?? stop }

test('the next stop depends on what just happened, and nothing skips the check room', () => {
  assert.equal(next(feature, at('make'), {}), 'check')
  assert.equal(next(feature, at('fix'), {}), 'check')
  assert.equal(next(feature, at('strengthen'), {}), 'check')
  assert.equal(next(feature, at('check'), ok), 'hunt')
  assert.equal(next(feature, at('check'), { ...ok, weak: { module: 'm', survivors: [] } }), 'strengthen')
  assert.equal(next(feature, at('check', { strengthened: true }), { ...ok, weak: { module: 'm' } }), 'hunt')
  assert.equal(next(feature, at('check', { hunted: true }), ok), 'judge')
  assert.equal(next(feature, at('hunt'), { bugs: [bug] }), 'judge')
  assert.equal(next(feature, at('hunt'), { bugs: [] }), 'judge')
  assert.equal(next(feature, at('judge'), { real: [bug], verdict: 'approve' }), 'fix')
  assert.equal(next(feature, at('judge'), APPROVE), 'accepted')
  assert.equal(next(feature, at('judge'), { real: [], verdict: 'request_changes' }), 'make')
})

test('a real bug in another module becomes its own repair and does not hold up this package', () => {
  const other = { ...bug, module: 'shop/money.mjs', title: 'Rounds down' }
  const passed = route(feature, at('judge'), { real: [other], scope: ['shop/wrap.mjs'], verdict: 'approve' })
  assert.deepEqual([passed.end, passed.elsewhere, passed.bugs], ['accepted', [other], []])
  const both = route(feature, at('judge'), { real: [bug, other], scope: ['shop/wrap.mjs'], verdict: 'approve' })
  assert.deepEqual([both.at, both.bugs, both.elsewhere], ['fix', [bug], [other]])
  assert.doesNotMatch(both.feedback, /Rounds down/)
})

test('a failure returns to whoever changed the work last, until the tries are used up', () => {
  const failed = { ok: false, stage: 'suite', output: 'FAIL adds up' }
  const again = route(feature, at('check', { back: 'fix' }), failed)
  assert.equal(again.at, 'fix')
  assert.match(again.feedback, /suite[\s\S]*adds up/)
  const over = route(feature, at('check', { tries: { make: 3, fix: 0 } }), failed)
  assert.deepEqual([over.end, over.failures.length], ['held', 1])
  assert.equal(next(feature, at('judge', { tries: { make: 1, fix: 3 } }), { real: [bug] }), 'held')
})

test('each kind of work takes only the stops that are useful for it', () => {
  const job = kind => ({ ...feature, kind })
  assert.equal(next(job('contract'), at('check', { noticed: [bug] }), ok), 'judge')
  assert.equal(next(job('tests'), at('check'), ok), 'hunt')
  assert.deepEqual([startState(job('tests')).at, startState(job('bugfix')).at, startState(job('sonar')).at], ['make', 'fix', 'make'])
  // An unreadable review is asked for once more and does not count against the maker.
  const once = route(feature, at('judge'), { real: [], unread: true })
  assert.deepEqual([once.at, once.rejudged, once.failures.length], ['judge', true, 0])
  assert.equal(next(feature, once, { real: [], unread: true, verdict: 'request_changes' }), 'make')
})

test('the check room prompts name the job, the reports and the rules', () => {
  const job = { ...feature, data: { contracts: ['Round once'] } }
  const hunt = buildHuntPrompt({ job, patch: '', modules: ['shop/wrap.mjs'], noticed: [bug] })
  for (const text of ['Wrap costs 3', 'Round once', 'WHOLE of each', 'suspect', 'Nothing was changed']) assert.ok(hunt.includes(text), text)
  const judge = extra => buildJudgePrompt({ job, patch: '+x', modules: [], claims: [], bugs: [], proof: '', ...extra })
  assert.match(judge({ claims: [bug] }), /1\. \{"title":"Free wrap/)
  assert.match(judge({ bugs: [bug] }), /just fixed[\s\S]*Free wrap/)
  assert.match(judge({}), /found nothing/)
  assert.match(judge({ job: { ...job, kind: 'contract' } }), /a person will be asked to approve/)
  assert.deepEqual(cleanBugs([bug, { title: 'x' }, { ...bug, module: '../etc' }, null]).length, 1)
  assert.deepEqual(cleanBugs('no'), [])
})

// ---------- whole walks, with real workspaces, real checks and scripted agents ----------

const WRAP = 'export function wrap(items) {\n  if (items > 1) return 3\n  return 0\n}\n'
const FIXED = 'export function wrap(items) {\n  if (items > 0) return 3\n  return 0\n}\n'
const testOf = (name, input, value) => `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { wrap } from '../shop/wrap.mjs'\ntest('${name}', () => { assert.equal(wrap(${input}), ${value}) })\n`

function write(root, file, text) {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), text)
}

function setup(t, { work = [], probe = [], job = feature, weakness = async () => null, verify, files = {} }) {
  const root = mkdtempSync(join(tmpdir(), 'tnm-package-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const from = join(root, 'app')
  for (const [file, text] of Object.entries({ 'shop/SPEC.md': '# Spec\nWrap costs 3.\n', 'shop/backlog.json': '[]\n', 'shop/base.mjs': 'export const base = 1\n', ...files })) write(from, file, text)
  write(from, 'test/shop-base.test.mjs', "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { base } from '../shop/base.mjs'\ntest('base', () => { assert.equal(base, 1) })\n")
  const calls = []
  const events = []
  const play = list => async (role, prompt, cwd) => {
    calls.push({ role, prompt, cwd })
    const turn = list.shift()
    return { result: typeof turn === 'function' ? await turn(cwd, prompt) : turn }
  }
  const workers = { work: play(work), probe: play(probe), verify: verify ?? (input => verifyJob({ ...input, mutationTimeoutMs: 8000 })), weakness, regression: provesFix }
  const dir = join(root, 'job')
  const run = () => runPackage({ job, dir, from, workers, log: (role, event, data) => events.push([role, event, data?.outcome]) })
  return { root, from, dir, run, calls, events, workers }
}

const build = (source, tests) => cwd => {
  write(cwd, 'shop/wrap.mjs', source)
  write(cwd, 'test/shop-wrap.test.mjs', tests)
  return { summary: 'Built gift wrap', bugs: [] }
}
const good = { verdict: 'approve', real: [], risk: 'low', notes: 'fine' }

test('a bug travels from Bug Hunter to Reviewer to Fixer and back through the check room', async t => {
  const w = setup(t, {
    verify: async input => verifyJob({ ...input, job: { ...input.job, kind: 'bugfix' } }),
    work: [build(WRAP, testOf('two', 2, 3)), cwd => { write(cwd, 'shop/wrap.mjs', FIXED); write(cwd, 'test/shop-wrap-one.test.mjs', testOf('one', 1, 3)); return { summary: 'Counts one item' } }],
    probe: [{ tried: 'one item', bugs: [bug] }, { verdict: 'request_changes', real: [1], risk: 'medium', notes: 'It is real' }, good]
  })
  const done = await w.run()
  assert.equal(done.status, 'accepted')
  assert.deepEqual(done.trail.map(stop => `${stop.agent}:${stop.outcome}`), ['builder:done', 'sentinel:passed', 'hunter:found', 'reviewer:confirmed', 'fixer:done', 'sentinel:passed', 'reviewer:approved'])
  assert.deepEqual(done.bugs.map(item => item.title), [bug.title])
  assert.match(done.proof, /1 test fails without the fix/)
  assert.match(done.patch, /items > 0/)
  assert.equal(readFileSync(join(done.unfixedDir, 'shop/wrap.mjs'), 'utf8'), WRAP)
  assert.match(w.calls.at(-1).prompt, /just fixed/)
  assert.deepEqual(done.checked, ['shop/wrap.mjs'])
  // Finished work is returned again without asking anyone.
  const before = w.calls.length
  assert.equal((await w.run()).status, 'accepted')
  assert.equal(w.calls.length, before)
})

test('weak tests go across the room to Mutation Hunter, whose shop edits never stay', async t => {
  let asked = 0
  const w = setup(t, {
    verify: async () => ({ ok: true, stage: 'proof', proof: 'suite passes', output: '' }),
    weakness: async ({ ids }) => { asked++; return ids ? { killed: 2 } : { module: 'shop/wrap.mjs', score: 0.5, survivors: [{ id: 'a' }, { id: 'b' }] } },
    work: [build(FIXED, testOf('two', 2, 3)), cwd => { write(cwd, 'shop/wrap.mjs', 'broken'); write(cwd, 'shop/extra.mjs', 'x'); write(cwd, 'test/shop-wrap-more.test.mjs', testOf('one', 1, 3)); return { summary: 'More tests' } }],
    probe: [{ tried: 'a lot', bugs: [] }, good]
  })
  const done = await w.run()
  assert.deepEqual(done.trail.map(stop => stop.agent), ['builder', 'sentinel', 'mutation', 'sentinel', 'hunter', 'reviewer'])
  assert.deepEqual([done.status, done.killed, asked], ['accepted', 2, 2])
  assert.equal(readFileSync(join(w.dir, 'ws/shop/wrap.mjs'), 'utf8'), FIXED)
  assert.equal(existsSync(join(w.dir, 'ws/shop/extra.mjs')), false)
  assert.match(done.patch, /shop-wrap-more/)
})

test('a fix without a test that proves it goes back to Fixer, and is held in the end', async t => {
  const edit = cwd => { write(cwd, 'shop/wrap.mjs', FIXED); return { summary: 'Fixed it, trust me' } }
  const w = setup(t, {
    job: { ...feature, kind: 'tests', agent: 'mutation', data: { inspect: true } }, files: { 'shop/wrap.mjs': WRAP, 'test/shop-wrap.test.mjs': testOf('two', 2, 3) },
    probe: [{ tried: 'one', bugs: [bug] }, { verdict: 'approve', real: [1] }], work: [{ summary: 'All covered' }, edit, edit, edit]
  })
  const done = await w.run()
  assert.equal(done.status, 'held')
  assert.match(done.reason, /regression test[\s\S]*No new or changed test/)
  assert.equal(done.trail.filter(stop => stop.at === 'fix').length, 3)
  assert.match(w.calls.at(-1).prompt, /No new or changed test/)
  assert.deepEqual([done.patch, done.bugs.length], ['', 1])
})

test('a covered module that nobody can break is clean, and the probe copy never touches the work', async t => {
  const w = setup(t, { job: { ...feature, kind: 'tests', agent: 'mutation', module: 'shop/base.mjs', data: { inspect: true } }, work: [{}], probe: [cwd => { write(cwd, 'shop/base.mjs', 'hacked'); return { tried: 'everything', bugs: [] } }, good] })
  const done = await w.run()
  assert.deepEqual([done.status, done.patch, done.summary, done.checked], ['clean', '', 'everything', ['shop/base.mjs']])
  assert.match(readFileSync(join(w.dir, 'ws/shop/base.mjs'), 'utf8'), /base = 1/)
  assert.equal(existsSync(join(w.dir, 'probe')), false)
  assert.ok(w.events.filter(([role, event]) => role === 'omega' && event === 'after_superstep').length <= 6)
})

test('a package waits for its turn at every stop and always gives the place back', async t => {
  const places = []
  const w = setup(t, { verify: async () => ({ ok: true, proof: 'p' }), work: [build(FIXED, testOf('one', 1, 3))], probe: [() => { throw Object.assign(new Error('out'), { kind: 'quota' }) }, { tried: 't', bugs: [] }, good] })
  w.workers.enter = async agent => { places.push('+' + agent); return () => places.push('-' + agent) }
  await assert.rejects(w.run(), error => error.kind === 'quota')
  assert.equal((await w.run()).status, 'accepted')
  assert.deepEqual(places, ['builder', 'sentinel', 'hunter', 'hunter', 'reviewer'].flatMap(agent => ['+' + agent, '-' + agent]))
})

test('a quota stop resumes at the same stop, and other crashes become a readable failure', async t => {
  const quota = () => { throw Object.assign(new Error('out of quota'), { kind: 'quota' }) }
  const w = setup(t, { verify: async () => { throw new Error('disk full') }, work: [quota, build(FIXED, testOf('one', 1, 3)), () => { throw new Error('model crashed') }, {}] })
  await assert.rejects(w.run(), error => error.kind === 'quota')
  write(w.dir, 'ws/keep.txt', 'still here')
  const done = await w.run()
  assert.ok(existsSync(join(w.dir, 'ws/keep.txt')))
  assert.equal(done.status, 'held')
  assert.match(done.reason, /disk full/)
  assert.deepEqual(done.trail.map(stop => stop.at), ['make', 'check', 'make', 'check', 'make', 'check'])
  assert.match(done.trail[2].note, /model crashed/)

  const mid = setup(t, { verify: async () => ({ ok: true, proof: 'p' }), work: [build(FIXED, testOf('one', 1, 3))], probe: [quota, { tried: 't', bugs: [] }, good] })
  await assert.rejects(mid.run(), error => error.kind === 'quota')
  assert.equal((await mid.run()).status, 'accepted')
  assert.equal(mid.calls.filter(call => call.role === 'builder').length, 1)
  assert.ok(mid.events.some(([role, event]) => role === 'omega' && event === 'resume'))
})

test('a rule keeps its draft, and a changed job starts from scratch', async t => {
  const draft = { summary: 's', title: 'Wrap always costs 3', rule: 'Wrapping costs 3 for any order', why: 'It was free', bugs: [{ ...bug, module: 'shop/base.mjs' }] }
  const job = { ...feature, kind: 'contract', agent: 'keeper' }
  const w = setup(t, { job, verify: async () => ({ ok: true, proof: 'p' }), work: [cwd => { write(cwd, 'test/shop-contract-wrap.test.mjs', '// rule\n'); return draft }, cwd => { write(cwd, 'test/shop-contract-wrap.test.mjs', '// other\n'); return draft }], probe: [good, good] })
  const done = await w.run()
  assert.deepEqual([done.status, done.draft.title, done.noticed.length, done.trail.length], ['accepted', 'Wrap always costs 3', 1, 3])
  const other = await runPackage({ job: { ...job, goal: 'Another goal' }, dir: w.dir, from: w.from, workers: w.workers })
  assert.match(other.patch, /\/\/ other/)
})

test('the weakest module and the proof of a fix come from real test runs', async t => {
  const w = setup(t, { files: { 'shop/wrap.mjs': FIXED, 'test/shop-wrap.test.mjs': testOf('two', 2, 3) } })
  const weak = await weakestModule({ dir: w.from, modules: ['shop/base.mjs', 'shop/wrap.mjs'] })
  assert.equal(weak.module, 'shop/wrap.mjs')
  assert.ok(weak.survivors.length)
  assert.equal(await weakestModule({ dir: w.from, modules: [] }), null)
  write(w.root, 'before/shop/wrap.mjs', WRAP)
  const proof = tests => provesFix({ dir: w.from, before: join(w.root, 'before'), tests })
  assert.equal((await proof(['test/shop-wrap.test.mjs'])).ok, false)
  assert.equal((await proof([])).ok, false)
  write(w.from, 'test/shop-one.test.mjs', testOf('one', 1, 3))
  assert.match((await proof(['test/shop-one.test.mjs'])).proof, /1 test fails without the fix and passes/)
})
