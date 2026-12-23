import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { mutationScore, verifyJob } from '../src/checks.mjs'
import { buildReviewPrompt, buildWorkPrompt, runJob } from '../src/job.mjs'
import { RouterError } from '../src/worker.mjs'
import { createWorkspace } from '../src/workspace.mjs'

const CART = `export function shipping(total) {
  if (total >= 50) return 0
  return 5
}
`
const CART_TESTS = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shipping } from '../shop/cart.mjs'

test('shipping is 5 below 50', () => {
  assert.equal(shipping(49.99), 5)
})
test('shipping is free from 50', () => {
  assert.equal(shipping(50), 0)
  assert.equal(shipping(51), 0)
})
`
const APPROVE = 'Looks right.\nRESULT: {"verdict":"approve","risk":"low","notes":"fine"}'
const CHANGES = notes => `RESULT: {"verdict":"request_changes","risk":"medium","notes":"${notes}"}`
const done = (summary, bugs = []) => `Finished.\nRESULT: ${JSON.stringify({ summary, bugs })}`

function temp(t, prefix = 'tnm-job-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function write(root, file, text) {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), text)
}

function shopApp(t) {
  const app = temp(t, 'tnm-job-app-')
  write(app, 'shop/cart.mjs', CART)
  write(app, 'shop/SPEC.md', '# Spec\n- Orders of 50 or more ship free; below 50 shipping is 5.\n')
  write(app, 'shop/backlog.json', '[]\n')
  write(app, 'test/shop-cart.test.mjs', CART_TESTS)
  return app
}

const makeJob = (kind, extra = {}) => ({
  id: 'job-1', kind, agent: 'fixer', title: 'Shipping job', goal: 'Do the shipping thing', files: ['shop/cart.mjs'],
  criteria: [], data: {}, module: 'shop/cart.mjs', attempt: 1, ...extra
})

// Scripted fakes: each call takes the next entry. An entry is a function (prompt, cwd, call) -> text | { text, result } | throws.
function fakes(t, { work = [], review = [], verify } = {}) {
  const calls = { work: [], review: [], verify: [] }
  const next = (script, kind) => async (prompt, cwd) => {
    calls[kind].push({ prompt, cwd })
    const entry = script[Math.min(calls[kind].length, script.length) - 1]
    return typeof entry === 'function' ? entry(prompt, cwd, calls[kind].length) : entry
  }
  return {
    calls,
    workers: {
      work: next(work, 'work'),
      review: next(review, 'review'),
      verify: async input => { calls.verify.push(input); return verify ? verify(input, calls.verify.length) : verifyJob({ ...input, mutationTimeoutMs: 8000 }) }
    }
  }
}

const edit = (file, from, to, text = done('edited')) => (prompt, cwd) => {
  write(cwd, file, readFileSync(join(cwd, file), 'utf8').replace(from, to))
  return text
}

// Idempotent: writes the cart with a different constant, whatever it held before.
const fee = (value, text = done('edited')) => (prompt, cwd) => {
  write(cwd, 'shop/cart.mjs', CART.replace('return 5', `return ${value}`))
  return text
}

async function setup(t, { kind = 'repair', jobExtra, ...script } = {}) {
  const app = shopApp(t)
  const dir = join(temp(t), 'job')
  const f = fakes(t, script)
  const events = []
  const job = makeJob(kind, jobExtra)
  const run = (over = {}) => runJob({ job, dir, from: app, workers: f.workers, log: (role, event, data) => events.push({ role, event, ...data }), ...over })
  return { app, dir, job, run, events, ...f }
}

const strongFeature = (mod, tests) => (prompt, cwd) => {
  write(cwd, 'shop/tool.mjs', mod)
  write(cwd, 'test/shop-tool.test.mjs', tests)
  return done('built the tool')
}

// ---------- prompts ----------

test('buildWorkPrompt makes a strong engineer for every kind', () => {
  const kinds = {
    bughunt: [/bug hunter/, /boundaries/, /rounding/, /mutation of inputs/, /ordering/, /repeated values/, /error codes/, /Quote the spec or criteria sentence in each test name/, /test\/shop-bug-<module>\.test\.mjs/, /FAIL on the current code by an assertion/],
    bugfix: [/fix the cause, not the symptom/i, /failing tests must pass/],
    repair: [/fix the cause rather than the symptom/],
    tests: [/exact value at the boundary/, /surviving mutants/, /Only change test\/shop-\*\.test\.mjs/],
    feature: [/Reuse the existing modules/, /Cover every criterion/, /60% of the planted bugs/],
    contract: [/KIND of mistake/, /exactly one new file/, /before the fix, which you cannot see/, /"rule": "the rule/],
    sonar: [/behaviour of the shop must stay exactly the same/, /No NOSONAR/]
  }
  for (const [kind, patterns] of Object.entries(kinds)) {
    const prompt = buildWorkPrompt(makeJob(kind, { title: 'My title', goal: 'My exact goal', criteria: ['first criterion', 'second criterion'], data: { survivors: [{ id: 'm3', line: 7, from: '>', to: '>=' }], bugs: [{ title: 'Off by one' }], findings: [{ rule: 'S1', severity: 'MAJOR', file: 'shop/a.mjs', line: 3, message: 'Fix me' }] } }))
    for (const pattern of [/senior|bug hunter|fixer|builder|engineer|specialist/, /My title/, /My exact goal/, /first criterion/, /second criterion/, /shop\/cart\.mjs/, /shop\/SPEC\.md is the contract/, /Read the relevant code and the existing tests first/, /node --test test\/shop-\*\.test\.mjs/, /keep fixing until it passes/, /Never weaken, skip, delete or rewrite existing tests/, /Do not use git/, /How your work will be judged/, /A strict senior reviewer/, /RESULT: \{"summary"/, /"bugs": \[\{"title"/, kind === 'bughunt' ? /one entry per test/ : /OUTSIDE this job/, ...patterns]) {
      assert.match(prompt, pattern, `${kind}: ${pattern}`)
    }
    assert.doesNotMatch(prompt, /Feedback from the previous round/)
  }
  const tests = buildWorkPrompt(makeJob('tests', { data: { survivors: [{ id: 'm3', line: 7, from: '>', to: '>=' }] } }))
  assert.match(tests, /m3 line 7: `>` became `>=`/)
  assert.match(buildWorkPrompt(makeJob('bugfix', { data: { bugs: [{ title: 'Off by one', expected: '5', actual: '6' }] } })), /Off by one/)
  assert.match(buildWorkPrompt(makeJob('sonar', { data: { findings: [{ rule: 'S1', message: 'Fix me' }] } })), /SonarQube findings:\n- .*Fix me/)
  assert.match(buildWorkPrompt(makeJob('repair', { data: { failure: 'CI said no' } })), /The failure to repair:\nCI said no/)
  const again = buildWorkPrompt(makeJob('repair'), 'Checks failed at stage "suite":\nFAIL x')
  assert.match(again, /# Feedback from the previous round\n.*\nChecks failed at stage "suite":\nFAIL x/s)
  // an unknown kind still gets the common rules
  assert.match(buildWorkPrompt(makeJob('mystery')), /shop\/SPEC\.md is the contract/)
})

test('buildReviewPrompt is strict but fair and read-only material', () => {
  const patch = 'diff --git a/shop/cart.mjs b/shop/cart.mjs\n+export const x = 1\n'
  const prompt = buildReviewPrompt({ job: makeJob('bughunt', { criteria: ['c1'] }), patch, check: { stage: 'proof', proof: '1 new test fail by assertion on the current code', output: 'FAIL spec test', removedTestLines: 4 } })
  for (const pattern of [/strict but fair senior reviewer/, /cannot edit files/, /Try to break the change/, /exact input/, /Shipping job/, /Do the shipping thing/, /c1/, /1 new test fail by assertion/, /FAIL spec test/, /removes 4 existing test line/, /\+export const x = 1/, /ONLY for a concrete defect/, /Style opinions and theoretical risks .* approve/, /spec sentence quoted in each test really supports/, /RESULT: \{"verdict": "approve" or "request_changes", "risk": "low" or "medium" or "high", "notes"/]) {
    assert.match(prompt, pattern)
  }
  const plain = buildReviewPrompt({ job: makeJob('repair'), patch, check: { stage: 'proof', proof: '3 tests pass', output: '3 tests passed' } })
  assert.doesNotMatch(plain, /spec sentence quoted/)
  assert.doesNotMatch(plain, /removes \d+ existing test/)
  const huge = buildReviewPrompt({ job: makeJob('repair'), patch: 'x'.repeat(100000), check: {} })
  assert.match(huge, /\[patch truncated\]/)
  assert.ok(huge.length < 70000)
})

// ---------- rounds ----------

test('runJob accepts a good first round and later rounds do nothing', async t => {
  const env = await setup(t, {
    work: [edit('shop/cart.mjs', 'return 5', 'return 5 // the flat fee\n  // end', done('Added a comment', [{ title: 'Rounding bug', module: 'shop/other.mjs', expected: '1', actual: '2', spec: 'Round half up' }, { nope: true }]))],
    review: [APPROVE]
  })
  const result = await env.run()
  assert.equal(result.status, 'accepted')
  assert.equal(result.rounds, 1)
  assert.equal(result.reason, '')
  assert.equal(result.summary, 'Added a comment')
  assert.match(result.proof, /2 tests pass/)
  assert.deepEqual(result.review, { verdict: 'approve', risk: 'low', notes: 'fine' })
  assert.deepEqual(result.bugs, [{ title: 'Rounding bug', module: 'shop/other.mjs', expected: '1', actual: '2', spec: 'Round half up' }])
  assert.match(result.patch, /\+  return 5 \/\/ the flat fee/)
  assert.deepEqual(result.files.map(f => f.path), ['shop/cart.mjs'])
  assert.equal(result.files[0].status, 'modified')
  assert.equal(env.calls.work.length, 1)
  assert.equal(env.calls.review.length, 1)
  assert.equal(env.calls.verify.length, 1)
  // work runs in the job's workspace, the review in its own copy; the checks get everything they need
  assert.equal(env.calls.work[0].cwd, join(env.dir, 'ws'))
  assert.equal(env.calls.review[0].cwd, join(env.dir, 'review'))
  assert.deepEqual(Object.keys(env.calls.verify[0]).sort(), ['files', 'from', 'job', 'modulesDir', 'patch', 'scratch'])
  assert.equal(env.calls.verify[0].from, env.app)
  assert.equal(env.calls.verify[0].patch, result.patch)
  assert.match(env.calls.work[0].prompt, /Shipping job/)
  assert.match(env.calls.review[0].prompt, /return 5 \/\/ the flat fee/)
  assert.match(env.calls.review[0].prompt, /2 tests pass/)
  // the durable workflow has the ten steps of the contract
  const checkpoint = JSON.parse(readFileSync(join(env.dir, 'omega.json'), 'utf8'))
  assert.equal(checkpoint.phase, 'finished')
  for (const id of ['work1', 'check1', 'review1', 'work2', 'check2', 'review2', 'work3', 'check3', 'review3', 'final']) {
    assert.ok(id in checkpoint.state.nodes, id)
  }
  assert.ok(env.events.some(e => e.role === 'work1' && e.event === 'started'))
  assert.ok(env.events.some(e => e.role === 'review' && e.event === 'approve'))
  // the job source is untouched
  assert.equal(readFileSync(join(env.app, 'shop/cart.mjs'), 'utf8'), CART)
})

test('a failed check goes back to the same workspace with the exact failure, without a review', async t => {
  const env = await setup(t, {
    work: [
      edit('shop/cart.mjs', 'total >= 50', 'total > 50', done('first try')),
      (prompt, cwd) => {
        assert.match(readFileSync(join(cwd, 'shop/cart.mjs'), 'utf8'), /total > 50/, 'round 2 continues in the same workspace')
        write(cwd, 'shop/cart.mjs', readFileSync(join(cwd, 'shop/cart.mjs'), 'utf8').replace('total > 50', 'total >= 50') + 'export const FEE = 5\n')
        return done('second try')
      }
    ],
    review: [APPROVE]
  })
  const result = await env.run()
  assert.equal(result.status, 'accepted')
  assert.equal(result.rounds, 2)
  assert.equal(result.summary, 'second try')
  assert.equal(env.calls.review.length, 1, 'a failed check is not reviewed')
  assert.doesNotMatch(env.calls.work[0].prompt, /Feedback from the previous round/)
  const second = env.calls.work[1].prompt
  assert.match(second, /Feedback from the previous round/)
  assert.match(second, /Checks failed at stage "suite"/)
  assert.match(second, /FAIL shipping is free from 50/)
  assert.match(second, /expected: 0/)
  assert.match(second, /actual: 5/)
  assert.match(result.patch, /\+export const FEE = 5/)
  assert.doesNotMatch(result.patch, /total > 50/)
})

test('review notes reach the next round, and an unparseable review is request_changes', async t => {
  const env = await setup(t, {
    work: [fee('5.0'), fee('5.00'), fee('5.000')],
    review: [CHANGES('The constant 5 should be named FEE'), 'I think it is fine, ship it', APPROVE]
  })
  const result = await env.run()
  assert.equal(result.status, 'accepted')
  assert.equal(result.rounds, 3)
  assert.match(env.calls.work[1].prompt, /The reviewer requested changes \(risk medium\): The constant 5 should be named FEE/)
  assert.match(env.calls.work[2].prompt, /The reviewer requested changes \(risk high\): Reviewer output could not be parsed: I think it is fine/)
  assert.equal(env.calls.review.length, 3)
})

test('after three rounds without acceptance the job is held with the last failure as the reason', async t => {
  const env = await setup(t, {
    work: [edit('shop/cart.mjs', 'return 5', 'return 6')],
    review: []
  })
  const result = await env.run()
  assert.equal(result.status, 'held')
  assert.equal(result.rounds, 3)
  assert.match(result.reason, /^Checks failed at stage "suite":/)
  assert.match(result.reason, /FAIL shipping is 5 below 50/)
  assert.equal(env.calls.work.length, 3)
  assert.equal(env.calls.review.length, 0)
  assert.match(result.patch, /\+  return 6/)
  assert.equal(result.proof, '')
  assert.equal(result.review, null)

  const env2 = await setup(t, { work: [fee('5.0')], review: [CHANGES('still wrong'), CHANGES('still wrong'), CHANGES('final answer: no')] })
  const held = await env2.run()
  assert.equal(held.status, 'held')
  assert.equal(held.reason, 'The reviewer requested changes (risk medium): final answer: no')
  assert.deepEqual(held.review, { verdict: 'request_changes', risk: 'medium', notes: 'final answer: no' })
  assert.equal(held.rounds, 3)
})

test('tool steps and worker crashes never throw: they become a failed round', async t => {
  const env = await setup(t, {
    work: [() => { throw new Error('spawn failed') }, fee('5.0')],
    review: [() => { throw new Error('reviewer crashed') }, APPROVE],
    verify: (input, n) => { if (n === 1) throw new Error('verifier exploded'); return { ok: true, stage: 'proof', output: '2 tests passed', proof: '2 tests pass' } }
  })
  const result = await env.run()
  assert.equal(result.status, 'held')
  assert.equal(result.rounds, 3)
  assert.equal(result.reason, 'The reviewer requested changes (risk high): Reviewer failed: reviewer crashed')
  assert.match(env.calls.work[1].prompt, /Checks failed at stage "work":\nspawn failed/)
  assert.match(env.calls.work[2].prompt, /Checks failed at stage "verify":\nverifier exploded/)
  assert.equal(env.calls.verify.length, 2, 'a round with no changes and a crash is not verified')
  const env2 = await setup(t, { work: [fee('5.0')], review: [APPROVE], verify: () => { throw new Error('verifier exploded') } })
  const held = await env2.run()
  assert.equal(held.status, 'held')
  assert.match(held.reason, /Checks failed at stage "verify":\nverifier exploded/)
})

// ---------- Router errors, resume, workspace ----------

test('a RouterError propagates with its kind and the job resumes where it stopped', async t => {
  const quota = () => { throw new RouterError('quota', 'Tirion unavailable on every route (a:quota)', []) }
  const env = await setup(t, {
    work: [
      (prompt, cwd) => { write(cwd, 'shop/marker.mjs', 'export const marker = 1\n'); return done('first') },
      edit('shop/cart.mjs', 'return 5', 'return 5.0')
    ],
    review: [CHANGES('needs another round'), quota, APPROVE]
  })
  await assert.rejects(env.run(), error => error instanceof RouterError && error.kind === 'quota')
  assert.equal(env.calls.work.length, 2)
  assert.equal(env.calls.review.length, 2)
  // the checkpoint and the workspace are kept
  assert.ok(existsSync(join(env.dir, 'omega.json')))
  assert.equal(existsSync(join(env.dir, 'ws', 'shop/marker.mjs')), true)

  const result = await env.run()
  assert.equal(result.status, 'accepted')
  assert.equal(result.rounds, 2)
  // only the interrupted review ran again: work was not repeated
  assert.equal(env.calls.work.length, 2)
  assert.equal(env.calls.review.length, 3)
  assert.equal(env.calls.verify.length, 2)
  assert.match(result.patch, /marker\.mjs/)
  assert.ok(env.events.some(e => e.role === 'omega' && e.event === 'resume'))
})

test('a RouterError in the very first step is resumable and keeps the workspace', async t => {
  const env = await setup(t, {
    work: [
      () => { throw new RouterError('rate_limit', 'rate limited', []) },
      edit('shop/cart.mjs', 'return 5', 'return 5.0')
    ],
    review: [APPROVE]
  })
  await assert.rejects(env.run(), error => error.kind === 'rate_limit')
  write(env.dir, 'ws/shop/kept.mjs', 'export const kept = true\n')
  const result = await env.run()
  assert.equal(result.status, 'accepted')
  assert.match(result.patch, /kept\.mjs/)
})

test('a finished job returns its result again without running any worker', async t => {
  const env = await setup(t, { work: [edit('shop/cart.mjs', 'return 5', 'return 5.0')], review: [APPROVE] })
  const first = await env.run()
  const calls = [env.calls.work.length, env.calls.review.length, env.calls.verify.length]
  const second = await env.run()
  assert.deepEqual(second, first)
  assert.deepEqual([env.calls.work.length, env.calls.review.length, env.calls.verify.length], calls)
})

test('a changed job starts again from scratch', async t => {
  const env = await setup(t, { work: [edit('shop/cart.mjs', 'return 5', 'return 5.0')], review: [APPROVE] })
  await env.run()
  write(env.dir, 'ws/shop/stale.mjs', 'export const stale = 1\n')
  const result = await env.run({ job: { ...env.job, goal: 'A different goal' } })
  assert.equal(result.status, 'accepted')
  assert.equal(env.calls.work.length, 2)
  assert.doesNotMatch(result.patch, /stale/)
  assert.ok(env.events.some(e => e.event === 'checkpoint_reset'))
})

test('nothing the reviewer writes reaches the change under review', async t => {
  const env = await setup(t, {
    work: [edit('shop/cart.mjs', 'return 5', 'return 5.0')],
    review: [(prompt, cwd) => { write(cwd, 'shop/late.mjs', 'export const late = 1\n'); return APPROVE }]
  })
  const result = await env.run()
  assert.equal(result.status, 'accepted')
  assert.doesNotMatch(result.patch, /late\.mjs/)
  assert.deepEqual(result.files.map(f => f.path), ['shop/cart.mjs'])
})

// ---------- per kind, with real checks ----------

test('a hunter that changed nothing is clean and needs no review', async t => {
  const env = await setup(t, {
    kind: 'bughunt',
    work: [() => done('No bug found in cart', [{ title: 'Elsewhere', module: 'shop/y.mjs', expected: 'a', actual: 'b', spec: 's' }])],
    review: [() => { throw new Error('must not be called') }]
  })
  const result = await env.run()
  assert.equal(result.status, 'clean')
  assert.equal(result.patch, '')
  assert.deepEqual(result.files, [])
  assert.equal(result.proof, 'No bug found')
  assert.equal(result.rounds, 1)
  assert.equal(result.bugs.length, 1)
  assert.equal(env.calls.review.length, 0)
  assert.equal(env.calls.verify.length, 0)
  assert.equal(env.calls.work.length, 1)
})

test('a hunter is accepted only with a test that fails by assertion', async t => {
  const hunterTest = body => (prompt, cwd) => {
    write(cwd, 'test/shop-bug-cart.test.mjs', `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { shipping } from '../shop/cart.mjs'\n${body}\n`)
    return done('wrote a test')
  }
  const env = await setup(t, {
    kind: 'bughunt',
    work: [hunterTest("test('SPEC: boom', () => { shipping.nope() })"), hunterTest("test('SPEC \"Orders of 50 or more ship free\": 50 ships free', () => { assert.equal(shipping(50), 5) })")],
    review: [APPROVE]
  })
  const result = await env.run()
  assert.equal(result.status, 'accepted')
  assert.equal(result.rounds, 2)
  assert.equal(result.proof, '1 new test fail by assertion on the current code')
  assert.match(env.calls.work[1].prompt, /Checks failed at stage "proof"/)
  assert.match(env.calls.work[1].prompt, /not proof/)
  assert.match(env.calls.review[0].prompt, /Orders of 50 or more ship free/)
  assert.match(env.calls.review[0].prompt, /spec sentence quoted in each test really supports/)
  assert.deepEqual(result.files.map(f => f.path), ['test/shop-bug-cart.test.mjs'])
})

test('a feature needs proof from mutation, a mutation job from its survivors', async t => {
  const app = shopApp(t)
  const dir = join(temp(t), 'job')
  const weakTests = "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { tool } from '../shop/tool.mjs'\ntest('exists', () => { assert.equal(typeof tool, 'function') })\n"
  const tool = 'export function tool(n) {\n  if (n > 10) return 1\n  return 0\n}\n'
  const goodTests = "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { tool } from '../shop/tool.mjs'\ntest('tool boundary', () => {\n  assert.equal(tool(10), 0)\n  assert.equal(tool(11), 1)\n  assert.equal(tool(0), 0)\n})\n"
  const f = fakes(t, { work: [strongFeature(tool, weakTests), strongFeature(tool, goodTests)], review: [APPROVE] })
  const result = await runJob({ job: makeJob('feature', { criteria: ['tool(11) is 1'], module: null }), dir, from: app, workers: f.workers })
  assert.equal(result.status, 'accepted')
  assert.equal(result.rounds, 2)
  assert.match(f.calls.work[1].prompt, /at least 60% are needed/)
  assert.match(f.calls.work[1].prompt, /Tests that would catch these survivors/)
  assert.match(result.proof, /^(\d+) of \1 planted bugs caught$/)

  // mutation job: survivors listed by mutationScore, killed by new tests
  const weakApp = shopApp(t)
  write(weakApp, 'test/shop-cart.test.mjs', "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { shipping } from '../shop/cart.mjs'\ntest('number', () => { assert.equal(typeof shipping(1), 'number') })\n")
  const probe = join(temp(t), 'probe')
  await createWorkspace({ from: weakApp, to: probe })
  const { survivors } = await mutationScore({ dir: probe, module: 'shop/cart.mjs' })
  assert.ok(survivors.length >= 3)
  const killer = (prompt, cwd) => {
    write(cwd, 'test/shop-cart-boundaries.test.mjs', "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { shipping } from '../shop/cart.mjs'\ntest('boundaries', () => {\n  assert.equal(shipping(49), 5)\n  assert.equal(shipping(50), 0)\n  assert.equal(shipping(51), 0)\n})\n")
    return done('wrote boundary tests')
  }
  const g = fakes(t, { work: [killer], review: [APPROVE] })
  const mutation = await runJob({ job: makeJob('tests', { data: { survivors } }), dir: join(temp(t), 'job'), from: weakApp, workers: g.workers })
  assert.equal(mutation.status, 'accepted', mutation.reason)
  assert.match(mutation.proof, /^\d+ of \d+ surviving mutants now caught$/)
  assert.match(g.calls.work[0].prompt, /Surviving mutants/)
})

// ---------- working together ----------

const reviewSays = extra => `RESULT: ${JSON.stringify({ verdict: 'request_changes', risk: 'high', notes: 'refunds are wrong', ...extra })}`
const outside = { module: 'shop/other.mjs', title: 'Rounds twice', expected: '1', actual: '2' }

test('the reviewer can pause a job for a bug in other code, but not for a problem in the change itself', async t => {
  const make = blockedBy => setup(t, { work: Array(3).fill(edit('shop/cart.mjs', 'return 5', 'return 5.0')), review: Array(3).fill(() => reviewSays({ blockedBy })) })
  const env = await make(outside)
  const paused = await env.run()
  assert.equal(paused.status, 'blocked')
  assert.deepEqual([paused.blocked.by, paused.blocked.module, paused.rounds], ['reviewer', 'shop/other.mjs', 1])
  assert.match(paused.reason, /Paused: Rounds twice in shop\/other\.mjs/)
  assert.match(paused.patch, /5\.0/)
  for (const bad of [{ ...outside, module: 'shop/cart.mjs' }, { ...outside, module: '../x.mjs' }, { ...outside, expected: '' }, null]) {
    const other = await make(bad)
    assert.equal((await other.run()).status, 'held')
  }
})

test('agents ask each other for help, with only known helpers and real module names', async t => {
  const handoffs = [{ to: 'hunter', module: 'shop/other.mjs', reason: 'Same rounding' }, { to: 'boss', module: 'shop/a.mjs', reason: 'x' }, { to: 'mutation', module: '/etc/passwd', reason: 'x' }, { to: 'mutation', module: 'shop/a.mjs', reason: ' ' }]
  const env = await setup(t, { work: [edit('shop/cart.mjs', 'return 5', 'return 5.0')], review: [() => `RESULT: ${JSON.stringify({ verdict: 'approve', risk: 'low', notes: '', handoffs })}`] })
  const result = await env.run()
  assert.equal(result.status, 'accepted')
  assert.deepEqual(result.handoffs, [{ to: 'hunter', from: 'reviewer', module: 'shop/other.mjs', reason: 'Same rounding' }])
})

test('a paused job starts from its earlier work, or afresh when that no longer fits', async t => {
  const patch = '--- a/shop/cart.mjs\n+++ b/shop/cart.mjs\n@@ -1,4 +1,4 @@\n'
  const first = await setup(t, { work: [edit('shop/cart.mjs', 'return 5', 'return 5.0')], review: [() => reviewSays({ blockedBy: outside })] })
  const { patch: saved } = await first.run()
  const seen = []
  const look = (prompt, cwd) => { seen.push(readFileSync(join(cwd, 'shop/cart.mjs'), 'utf8').includes('5.0')); return edit('shop/cart.mjs', 'return 5', 'return 5 // ok')(prompt, cwd) }
  for (const startPatch of [saved, patch + 'nonsense']) {
    const env = await setup(t, { work: [look], review: [() => APPROVE] })
    assert.equal((await env.run({ startPatch })).status, 'accepted')
  }
  assert.deepEqual(seen, [true, false])
})
