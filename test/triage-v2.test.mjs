import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildRepairPrompt, buildReviewPrompt, isCommentOnlyChange, loadQueue, makeFilePatch, parseReview, runTriageCycle, stripComments,
  triageQueue, verifyCandidate, writeTriageReport
} from '../src/triage.mjs'

const MIN = 60 * 1000
const T0 = Date.parse('2026-12-22T00:00:00Z')
const SOURCE = Array.from({ length: 30 }, (_, i) => `export const v${i + 1} = ${i + 1}`).join('\n') + '\n'
const FIXED = SOURCE.replace('export const v5 = 5', 'export const v5 = 50')
const APPROVE = '{"verdict":"approve","risk":"low","notes":"looks minimal"}'
const ISSUE = { key: 'iss1', rule: 'javascript:S1234', severity: 'MAJOR', type: 'BUG', file: 'src/a.mjs', line: 5, message: 'fix v5' }

class FakeRouterError extends Error {
  constructor(kind, attempts = []) {
    super(`Tirion unavailable on every route (route:${kind})`)
    this.kind = kind
    this.attempts = attempts
  }
}

function fixture(t, source = SOURCE) {
  const dir = mkdtempSync(join(tmpdir(), 'tnm-v2-run-'))
  const repoDir = mkdtempSync(join(tmpdir(), 'tnm-v2-src-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
    rmSync(repoDir, { recursive: true, force: true })
  })
  mkdirSync(join(repoDir, 'src'), { recursive: true })
  writeFileSync(join(repoDir, 'src/a.mjs'), source)
  return { dir, repoDir }
}

function clock(start = T0) {
  const c = { at: start, now: () => c.at }
  return c
}

function scan(...issues) {
  return async () => ({ baseline: 'OK', revision: 'abc', stale: false, issues })
}

function fail(label) {
  return async () => { throw new Error('must not call ' + label) }
}

const passVerify = async () => ({ ok: true, stage: 'tests', output: 'passed' })

function cycle(env, workers, extra = {}) {
  const events = []
  const log = (role, event, data) => events.push({ role, event, data })
  return runTriageCycle({ project: 'p', expectedSha: 'abc', maxIssues: 1, log, ...env, ...extra, workers: { listIssues: scan(ISSUE), ...workers } })
    .then(res => ({ ...res, events }))
}

test('parseReview tolerates fences, prose, braces and garbage', () => {
  assert.deepEqual(parseReview('```json\n{"verdict":"approve","risk":"low","notes":"ok"}\n```'), { verdict: 'approve', risk: 'low', notes: 'ok' })
  assert.deepEqual(parseReview('Thinking {not json}. Final: {"verdict":"REQUEST_CHANGES","risk":"High","notes":"drops {x}\\n case"} done'),
    { verdict: 'request_changes', risk: 'high', notes: 'drops {x} case' })
  assert.equal(parseReview('{"verdict":"approved","notes":"fine"}').risk, 'medium')
  assert.equal(parseReview('{"verdict":"approved"}').verdict, 'approve')
  assert.deepEqual(parseReview({ verdict: 'reject', risk: 'low', reason: 'nope' }), { verdict: 'request_changes', risk: 'low', notes: 'nope' })
  for (const bad of ['', 'LGTM!', '{"verdict":"maybe"}', '{broken', null, { verdict: 1 }]) {
    const review = parseReview(bad)
    assert.equal(review.verdict, 'request_changes')
    assert.equal(review.risk, 'high')
    assert.ok(review.notes.length > 0)
  }
})

test('buildRepairPrompt includes rule, numbered window, full file and strict instructions', () => {
  const prompt = buildRepairPrompt({ file: 'src/a.mjs', source: SOURCE, issue: ISSUE })
  assert.match(prompt, /Rule key: javascript:S1234/)
  assert.match(prompt, /byte-for-byte/)
  assert.match(prompt, /COMPLETE updated file/)
  assert.match(prompt, />> {2}5 \| export const v5 = 5/)
  assert.match(prompt, / {4}1 \| export const v1 = 1/)
  assert.match(prompt, / 25 \| export const v25 = 25/)
  assert.doesNotMatch(prompt, / 26 \| /)
  assert.match(prompt, /BEGIN FILE -----\nexport const v1 = 1\n[\s\S]*export const v30 = 30\n----- END FILE/)
  assert.doesNotMatch(prompt, /FEEDBACK/)
  assert.match(buildRepairPrompt({ file: 'src/a.mjs', source: SOURCE, issue: ISSUE, feedback: 'tests broke' }), /BEGIN FEEDBACK -----\ntests broke/)

  const review = buildReviewPrompt({ file: 'src/a.mjs', issue: ISSUE, patch: '--- a/src/a.mjs\n+++ b/src/a.mjs\n', verification: { ok: true, stage: 'tests', output: 'passed' } })
  assert.match(review, /adversarial/)
  assert.match(review, /"verdict":"approve"\|"request_changes"/)
  assert.match(review, /\+\+\+ b\/src\/a\.mjs/)
  assert.match(review, /"stage":"tests"/)
})

test('makeFilePatch emits minimal multi-hunk diffs that git applies', t => {
  const work = mkdtempSync(join(tmpdir(), 'tnm-v2-patch-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const lines = SOURCE.split('\n').slice(0, -1)
  const cases = [
    ['import x from "y"', ...lines.slice(0, 27), 'export const v28 = 0', ...lines.slice(28)],
    lines.filter((_, i) => i !== 0 && i !== 29),
    [...lines.slice(0, 10), 'added', ...lines.slice(10)]
  ]
  for (const variant of cases) {
    const candidate = variant.join('\n') + '\n'
    const patch = makeFilePatch('f.mjs', SOURCE, candidate)
    writeFileSync(join(work, 'f.mjs'), SOURCE)
    writeFileSync(join(work, 'p.patch'), patch)
    execFileSync('git', ['apply', 'p.patch'], { cwd: work })
    assert.equal(readFileSync(join(work, 'f.mjs'), 'utf8'), candidate)
  }
  const twoHunks = makeFilePatch('f.mjs', SOURCE, cases[0].join('\n') + '\n')
  assert.equal(twoHunks.match(/^@@ /gm).length, 2)
  assert.equal(twoHunks.split('\n').filter(l => /^[-+][^-+]/.test(l)).length, 3)
})

test('verifyCandidate rejects oversized diffs before tests and links modulesDir', async t => {
  const { repoDir } = fixture(t)
  const modulesHome = mkdtempSync(join(tmpdir(), 'tnm-v2-mods-'))
  t.after(() => rmSync(modulesHome, { recursive: true, force: true }))
  mkdirSync(join(modulesHome, 'node_modules'))
  let ran = 0
  const runTests = async work => {
    ran++
    return { ok: lstatSync(join(work, 'node_modules')).isSymbolicLink(), stage: 'tests', output: 'linked' }
  }
  const huge = SOURCE.replace(/= (\d+)/g, '= $1 + 0')
  const scoped = await verifyCandidate({ repoDir, file: 'src/a.mjs', source: SOURCE, candidate: huge, runTests })
  assert.equal(scoped.stage, 'scope')
  assert.match(scoped.output, /60 changed lines/)
  assert.equal(ran, 0)

  const far = SOURCE.replace('v1 = 1', 'v1 = 10').replace('v30 = 30', 'v30 = 300')
  const ok = await verifyCandidate({ repoDir, file: 'src/a.mjs', source: SOURCE, candidate: far, modulesDir: modulesHome, runTests })
  assert.equal(ok.ok, true)
  assert.equal(ran, 1)
})

test('transient worker failures defer with backoff, then succeed on a later cycle', async t => {
  const c = clock()
  const env = { ...fixture(t), now: c.now }
  const first = await cycle(env, {
    repair: async () => { throw new FakeRouterError('quota') },
    verify: fail('verify'),
    review: fail('review')
  })
  const item = first.items[0]
  assert.equal(item.status, 'deferred')
  assert.equal(item.attempts, 1)
  assert.equal(item.retryAfter, new Date(T0 + 10 * MIN).toISOString())
  assert.equal(first.deferred, 1)
  assert.match(readFileSync(join(env.dir, 'morning-report.md'), 'utf8'), /What went wrong[\s\S]*iss1.*deferred.*attempt 1\/3/)

  c.at = T0 + 5 * MIN
  const early = await cycle(env, { repair: fail('repair'), verify: fail('verify'), review: fail('review') })
  assert.equal(early.processed, 0)

  c.at = T0 + 11 * MIN
  const later = await cycle(env, { repair: async () => FIXED, verify: passVerify, review: async () => APPROVE })
  const done = later.items[0]
  assert.equal(later.processed, 1)
  assert.equal(done.status, 'pending_approval')
  assert.equal(done.attempts, 2)
  assert.equal(done.retryAfter, null)
  assert.equal(done.createdAt, new Date(T0).toISOString())
  assert.equal(done.updatedAt, new Date(T0 + 11 * MIN).toISOString())
  assert.ok(existsSync(join(env.dir, done.patchFile)))
  assert.deepEqual(loadQueue(join(env.dir, 'queue.json'))[0].status, 'pending_approval')
})

test('three transient failures turn a deferred item into a held worker failure', async t => {
  const c = clock()
  const env = { ...fixture(t), now: c.now }
  const workers = { repair: async () => { throw new FakeRouterError('timeout') }, verify: fail('verify'), review: fail('review') }
  const one = await cycle(env, workers)
  assert.equal(one.items[0].status, 'deferred')
  c.at = T0 + 10 * MIN
  const two = await cycle(env, workers)
  assert.equal(two.items[0].attempts, 2)
  assert.equal(two.items[0].retryAfter, new Date(T0 + 40 * MIN).toISOString())
  c.at = T0 + 40 * MIN
  const three = await cycle(env, workers)
  const item = three.items[0]
  assert.equal(item.status, 'held')
  assert.equal(item.attempts, 3)
  assert.equal(item.verification.stage, 'worker')
  assert.match(item.verification.output, /^timeout: /)
  c.at = T0 + 600 * MIN
  assert.equal((await cycle(env, { repair: fail('repair'), verify: fail('verify'), review: fail('review') })).processed, 0)
})

test('parked routes push retryAfter out, quota triggers cooldown, closed issues resolve upstream', async t => {
  const c = clock()
  const env = { ...fixture(t), now: c.now }
  writeFileSync(join(env.repoDir, 'src/b.mjs'), SOURCE)
  const other = { ...ISSUE, key: 'iss2', file: 'src/b.mjs' }
  const until = new Date(T0 + 120 * MIN).toISOString()
  let repairs = 0
  const res = await cycle(env, {
    listIssues: scan(ISSUE, other),
    repair: async () => { repairs++; throw new FakeRouterError('quota', [{ route: 'r', kind: 'parked', until }]) },
    verify: fail('verify'),
    review: fail('review')
  }, { maxIssues: 2 })
  assert.equal(repairs, 1)
  assert.equal(res.items.length, 1)
  assert.equal(res.items[0].retryAfter, until)
  assert.ok(res.events.some(e => e.event === 'router_cooldown' && e.data.skipped === 1))
  assert.match(readFileSync(join(env.dir, 'morning-report.md'), 'utf8'), /Tirion router reported `quota`; 1 queued issue/)

  const closed = await cycle(env, { listIssues: scan(), repair: fail('repair'), verify: fail('verify'), review: fail('review') })
  assert.equal(closed.items[0].status, 'resolved_upstream')
  assert.match(readFileSync(join(env.dir, 'morning-report.md'), 'utf8'), /Resolved upstream: \*\*1\*\*/)
})

test('approve path makes no appeal model call and reuses the approving review', async t => {
  const env = fixture(t)
  let repairs = 0
  let reviews = 0
  const res = await cycle(env, {
    repair: async () => { repairs++; return '```js\n' + FIXED + '```' },
    verify: passVerify,
    review: async ({ patch, verification }) => {
      reviews++
      assert.match(patch, /-export const v5 = 5\n\+export const v5 = 50/)
      assert.equal(verification.ok, true)
      return APPROVE
    }
  })
  assert.equal(repairs, 1)
  assert.equal(reviews, 1)
  assert.equal(res.items[0].status, 'pending_approval')
  assert.equal(res.items[0].review.verdict, 'approve')
  assert.ok(res.events.some(e => e.role === 'review' && e.event === 'approve'))
  assert.ok(!res.events.some(e => e.role === 'appeal' && e.event === 'revising'))
  assert.match(readFileSync(join(env.dir, 'morning-report.md'), 'utf8'), /Reviewer: \*\*approve\*\* · risk \*\*low\*\* — looks minimal/)
})

test('reviewer request_changes triggers an appeal fed with reviewer notes', async t => {
  const env = fixture(t)
  const feedbacks = []
  let reviews = 0
  const second = SOURCE.replace('export const v5 = 5', 'export const v5 = 5 // fixed')
  const res = await cycle(env, {
    repair: async ({ feedback }) => { feedbacks.push(feedback); return feedbacks.length === 1 ? FIXED : second },
    verify: passVerify,
    review: async () => ++reviews === 1
      ? 'Sure! {"verdict":"request_changes","risk":"medium","notes":"changes the exported value"}'
      : APPROVE
  })
  assert.equal(feedbacks.length, 2)
  assert.equal(feedbacks[0], '')
  assert.match(feedbacks[1], /reviewer requested changes \(risk medium\): changes the exported value/)
  assert.match(feedbacks[1], /Rejected diff[\s\S]*\+export const v5 = 50/)
  assert.equal(reviews, 2)
  assert.equal(res.items[0].status, 'pending_approval')
  assert.match(res.items[0].patch, /\+export const v5 = 5 \/\/ fixed/)
})

test('verified but unapproved candidates are held at the review stage', async t => {
  const env = fixture(t)
  const res = await cycle(env, {
    repair: async () => FIXED,
    verify: passVerify,
    review: async () => '{"verdict":"request_changes","risk":"high","notes":"behavior change"}'
  })
  const item = res.items[0]
  assert.equal(item.status, 'held')
  assert.equal(item.verification.ok, true)
  assert.equal(item.verification.stage, 'review')
  assert.deepEqual(item.review, { verdict: 'request_changes', risk: 'high', notes: 'behavior change' })
  assert.match(readFileSync(join(env.dir, 'morning-report.md'), 'utf8'), /Reviewer requested changes \(risk high\): behavior change/)
})

test('failed verification after appeal stays held and skips the reviewer', async t => {
  const env = fixture(t)
  const feedbacks = []
  const res = await cycle(env, {
    repair: async ({ feedback }) => { feedbacks.push(feedback); return FIXED },
    verify: async () => ({ ok: false, stage: 'tests', output: 'expected 5' }),
    review: fail('review')
  })
  assert.match(feedbacks[1], /Verification failed at stage "tests": expected 5/)
  assert.equal(res.items[0].status, 'held')
  assert.equal(res.items[0].review, null)
  assert.equal(res.items[0].verification.stage, 'tests')
  assert.match(readFileSync(join(env.dir, 'morning-report.md'), 'utf8'), /Verification failed at tests: expected 5/)
})

test('a crash mid-workflow resumes from the Omega checkpoint without repeating repair', async t => {
  const c = clock()
  const env = { ...fixture(t), now: c.now }
  const first = await cycle(env, {
    repair: async () => FIXED,
    verify: passVerify,
    review: async () => { throw new FakeRouterError('rate_limit') }
  })
  assert.equal(first.items[0].status, 'deferred')
  const cp = JSON.parse(readFileSync(join(env.dir, 'issues/iss1/omega.json'), 'utf8'))
  assert.deepEqual(cp.nextNodeIds, ['review'])

  c.at = T0 + 11 * MIN
  const resumed = await cycle(env, { repair: fail('repair'), verify: passVerify, review: async () => APPROVE })
  assert.equal(resumed.items[0].status, 'pending_approval')
  assert.ok(resumed.events.some(e => e.role === 'omega' && e.event === 'resume'))
  assert.match(readFileSync(join(env.dir, 'morning-report.md'), 'utf8'), /Omega resumes: \*\*1\*\*/)
})

test('checkpoints for a different job are rejected; deferred retries restart fresh', async t => {
  const c = clock()
  const env = { ...fixture(t), now: c.now }
  await cycle(env, { repair: async () => FIXED, verify: passVerify, review: async () => { throw new FakeRouterError('empty') } })
  const other = { ...ISSUE, key: 'iss9', line: 6 }
  cpSync(join(env.dir, 'issues/iss1'), join(env.dir, 'issues/iss9'), { recursive: true })
  const rejected = await cycle(env, { listIssues: scan(ISSUE, other), repair: fail('repair'), verify: fail('verify'), review: fail('review') })
  const held = rejected.items.find(i => i.key === 'iss9')
  assert.equal(held.status, 'held')
  assert.match(held.verification.output, /Issue changed for existing checkpoint/)

  writeFileSync(join(env.repoDir, 'src/a.mjs'), SOURCE + 'export const extra = 1\n')
  c.at = T0 + 11 * MIN
  const fresh = await cycle(env, {
    repair: async ({ source }) => source.replace('export const v5 = 5', 'export const v5 = 50'),
    verify: passVerify,
    review: async () => APPROVE
  })
  assert.equal(fresh.items[0].status, 'pending_approval')
  assert.ok(fresh.events.some(e => e.event === 'checkpoint_reset'))
})

test('corrupt checkpoints reset, verify crashes are contained, plain errors hold at once', async t => {
  const env = fixture(t)
  mkdirSync(join(env.dir, 'issues/iss1'), { recursive: true })
  writeFileSync(join(env.dir, 'issues/iss1/omega.json'), '{not json')
  const res = await cycle(env, {
    repair: async () => FIXED,
    verify: async () => { throw new Error('disk full') },
    review: fail('review')
  })
  assert.ok(res.events.some(e => e.event === 'checkpoint_reset'))
  assert.equal(res.items[0].status, 'held')
  assert.equal(res.items[0].verification.stage, 'verify')

  const plain = fixture(t)
  const boom = await cycle(plain, { repair: async () => { throw new Error('boom') }, verify: fail('verify'), review: fail('review') })
  assert.equal(boom.items[0].status, 'held')
  assert.equal(boom.items[0].attempts, 1)
  assert.equal(boom.items[0].verification.stage, 'worker')
})

test('poisoned tool journals are dropped and the checkpoint resumed', async t => {
  const c = clock()
  const env = { ...fixture(t), now: c.now }
  let thrown = false
  const angryLog = (role, event) => {
    if (role === 'challenge' && !thrown) {
      thrown = true
      throw new Error('ETIMEDOUT while logging')
    }
  }
  const first = await cycle(env, { repair: async () => FIXED, verify: passVerify, review: fail('review') }, { log: angryLog })
  assert.equal(first.items[0].status, 'deferred')
  c.at = T0 + 11 * MIN
  const second = await cycle(env, { repair: fail('repair'), verify: passVerify, review: async () => APPROVE })
  assert.ok(second.events.some(e => e.event === 'journal_reset'))
  assert.equal(second.items[0].status, 'pending_approval')
})

test('legacy held worker items from the old queue format are revived and retried', async t => {
  const env = fixture(t)
  writeFileSync(join(env.dir, 'queue.json'), JSON.stringify([{
    key: 'iss1', issue: ISSUE, status: 'held', verification: { ok: false, stage: 'worker', output: 'Omega triage failed: "Tirion unavailable"' },
    patchFile: null, patch: '', createdAt: '2026-12-21T20:00:00Z', rationale: 'old'
  }]))
  mkdirSync(join(env.dir, 'issues/iss1'), { recursive: true })
  writeFileSync(join(env.dir, 'issues/iss1/omega.json'), JSON.stringify({ phase: 'after_superstep', state: { input: { key: 'iss1' } } }))
  const res = await cycle(env, { repair: async () => FIXED, verify: passVerify, review: async () => APPROVE })
  assert.equal(res.items[0].status, 'pending_approval')
  assert.equal(res.items[0].attempts, 2)
  assert.equal(res.items[0].createdAt, '2026-12-21T20:00:00Z')
})

test('sourceDir snapshot is used instead of the working repo', async t => {
  const env = fixture(t)
  const snapshot = mkdtempSync(join(tmpdir(), 'tnm-v2-snap-'))
  t.after(() => rmSync(snapshot, { recursive: true, force: true }))
  mkdirSync(join(snapshot, 'src'))
  const analyzed = SOURCE.replace('v1 = 1', 'v1 = 111')
  writeFileSync(join(snapshot, 'src/a.mjs'), analyzed)
  let seen = ''
  const res = await cycle(env, {
    repair: async ({ source }) => { seen = source; return source.replace('export const v5 = 5', 'export const v5 = 50') },
    verify: async ({ source }) => ({ ok: source === analyzed, stage: 'tests', output: 'snapshot' }),
    review: async () => APPROVE
  }, { sourceDir: snapshot })
  assert.equal(seen, analyzed)
  assert.equal(res.items[0].status, 'pending_approval')
})

test('writeTriageReport is honest about stale scans and clean cycles', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tnm-v2-report-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeTriageReport(dir, { project: 'p', baseline: 'OK', revision: 'r', expectedSha: 's', stale: true, items: [], events: [] })
  const stale = readFileSync(join(dir, 'morning-report.md'), 'utf8')
  assert.match(stale, /STALE/)
  assert.match(stale, /analysis is stale/)
  writeTriageReport(dir, { project: 'p', baseline: 'OK', revision: 'r', expectedSha: 's', stale: false, items: [], events: [] })
  assert.match(readFileSync(join(dir, 'morning-report.md'), 'utf8'), /What went wrong\n\n- Nothing this cycle\./)
})

test('stripComments and isCommentOnlyChange keep strings, templates and regexes intact', () => {
  assert.equal(stripComments('a = "x // y" // z\nb = 1 /* c */ + 2\n'), 'a = "x // y" \nb = 1   + 2\n')
  assert.equal(stripComments("s = '/* keep */' // gone"), "s = '/* keep */' ")
  const template = stripComments('x = `a ${ /* c */ b } // t ${`/* n */`}` /* d */')
  assert.ok(template.includes('// t') && template.includes('/* n */') && !template.includes('/* c */') && !template.includes('/* d */'))
  assert.ok(stripComments('r = /["\']\\/\\//g // note').includes('\\/\\//g'))
  assert.equal(stripComments('r = /[/]x/ // note'), 'r = /[/]x/ ')
  assert.equal(stripComments('h = a / 2 / 3 // half'), 'h = a / 2 / 3 ')
  assert.equal(stripComments('return /a\\/b/.test(x) // c'), 'return /a\\/b/.test(x) ')

  assert.equal(isCommentOnlyChange("const u = 'http://x'\n", "const u = 'http://x' // NOSONAR\n"), true)
  assert.equal(isCommentOnlyChange('const a = 1\n', 'const a = 1\n/* why\n   not */\n// another\n'), true)
  assert.equal(isCommentOnlyChange("const u = 'http://x'\n", "const u = 'https://x'\n"), false)
  assert.equal(isCommentOnlyChange("const u = 'http://x'\n", "const u = 'http:'\n"), false)
  assert.equal(isCommentOnlyChange("const s = '/* a */'\n", "const s = ''\n"), false)
  assert.equal(isCommentOnlyChange('const r = /[/]x/\n', 'const r = /[/]y/\n'), false)
  assert.equal(isCommentOnlyChange('const a = 1\n', 'const a = 2 // one more\n'), false)
})

test('verifyCandidate rejects comment-only edits and suppression markers before tests', async t => {
  const { repoDir } = fixture(t)
  let ran = 0
  const runTests = async () => { ran++; return { ok: true, stage: 'tests', output: 'passed' } }
  const expected = 'Candidate only adds a comment or suppression instead of fixing the code. If this finding is a false positive, say so in a short note instead of changing code.'
  const check = candidate => verifyCandidate({ repoDir, file: 'src/a.mjs', source: SOURCE, candidate, runTests })
  const suppressed = await check(SOURCE.replace('v5 = 5', 'v5 = 5 // NOSONAR javascript:S5332'))
  assert.deepEqual(suppressed, { ok: false, stage: 'suppression', output: expected })
  assert.equal((await check(SOURCE.replace('v5 = 5', 'v5 = 5 // just a note'))).stage, 'suppression')
  assert.equal((await check(SOURCE.replace('v5 = 5', 'v5 = 5 /* nosonar */'))).stage, 'suppression')
  assert.equal((await check('// eslint-disable-next-line no-x\n' + SOURCE)).stage, 'suppression')
  assert.equal((await check(SOURCE.replace('v5 = 5', 'v5 = 50 // eslint-disable-line no-x'))).stage, 'suppression')
  assert.equal((await check(SOURCE.replace('v5 = 5', 'v5 = 50 // NOSONAR'))).stage, 'suppression')
  assert.equal(ran, 0)
  const already = SOURCE.replace('v5 = 5', 'v5 = 5 // NOSONAR')
  const kept = await verifyCandidate({ repoDir, file: 'src/a.mjs', source: already, candidate: already.replace('v6 = 6', 'v6 = 60'), runTests })
  assert.equal(kept.ok, true)
  const real = await check(SOURCE.replace('v5 = 5', 'v5 = 50 // bumped'))
  assert.equal(real.ok, true)
  assert.equal(ran, 2)
})

test('repair prompt documents rejected suppressions and the FALSE_POSITIVE answer', () => {
  const prompt = buildRepairPrompt({ file: 'src/a.mjs', source: SOURCE, issue: ISSUE })
  assert.match(prompt, /NOSONAR, eslint-disable\) and comment-only edits are rejected/)
  assert.match(prompt, /exactly one line[^\n]*FALSE_POSITIVE: <short reason>/)
})

test('a FALSE_POSITIVE repair reply is held without verification or review', async t => {
  const env = fixture(t)
  let repairs = 0
  const res = await cycle(env, {
    repair: async () => { repairs++; return '  FALSE_POSITIVE: the URL is a test fixture, not a request\n' },
    verify: fail('verify'),
    review: fail('review')
  })
  const item = res.items[0]
  assert.equal(repairs, 1)
  assert.equal(item.status, 'held')
  assert.equal(item.verification.ok, false)
  assert.equal(item.verification.stage, 'false_positive')
  assert.equal(item.verification.output, 'the URL is a test fixture, not a request')
  assert.equal(item.patchFile, null)
  assert.equal(res.held, 1)
  const report = readFileSync(join(env.dir, 'morning-report.md'), 'utf8')
  assert.match(report, /What went wrong[\s\S]*iss1.*held.*false positive[\s\S]*the URL is a test fixture/)
  assert.deepEqual(loadQueue(join(env.dir, 'queue.json'))[0].verification.stage, 'false_positive')
})

test('a FALSE_POSITIVE appeal reply after a rejected candidate is held, not verified as code', async t => {
  const env = fixture(t)
  const feedbacks = []
  let verifies = 0
  const res = await cycle(env, {
    repair: async ({ feedback }) => {
      feedbacks.push(feedback)
      return feedbacks.length === 1 ? FIXED : '```\nFALSE_POSITIVE: v5 is intentionally 5\n```'
    },
    verify: async () => { verifies++; return { ok: false, stage: 'suppression', output: 'only a comment' } },
    review: fail('review')
  })
  assert.equal(feedbacks.length, 2)
  assert.match(feedbacks[1], /only a comment/)
  assert.equal(verifies, 1)
  assert.equal(res.items[0].status, 'held')
  assert.equal(res.items[0].verification.stage, 'false_positive')
  assert.equal(res.items[0].verification.output, 'v5 is intentionally 5')
})

test('triageQueue groups same-file same-line issues under the best-ranked primary', () => {
  const issues = [
    { key: 'a', rule: 'javascript:S5850', severity: 'MINOR', type: 'CODE_SMELL', file: 'src/c.mjs', line: 126, message: 'anchor' },
    { key: 'b', rule: 'javascript:S8786', severity: 'MAJOR', type: 'CODE_SMELL', file: 'src/c.mjs', line: 126, message: 'unsafe regex' },
    { key: 'c', rule: 'javascript:S1', severity: 'MINOR', type: 'BUG', file: 'src/c.mjs', line: 127, message: 'next line' },
    { key: 'd', rule: 'javascript:S2', severity: 'MINOR', type: 'BUG', file: 'src/d.mjs', line: 126, message: 'other file' }
  ]
  const plan = triageQueue(issues, { limit: 5 })
  assert.deepEqual(plan.selected.map(i => i.key), ['b', 'c', 'd'])
  assert.deepEqual(plan.selected[0].related, [{ key: 'a', rule: 'javascript:S5850', message: 'anchor' }])
  assert.equal(plan.selected[1].related, undefined)
  assert.equal(plan.total, 3)
  assert.deepEqual(triageQueue(issues, { doneKeys: ['b'] }).selected.map(i => i.key), ['c', 'd', 'a'])
})

test('same-line issues share one repair call and the extra issue is recorded as merged', async t => {
  const c = clock()
  const env = { ...fixture(t), now: c.now }
  const second = { ...ISSUE, key: 'iss2', rule: 'javascript:S8786', message: 'unsafe regex at v5', severity: 'MINOR' }
  const prompts = []
  const reviewPrompts = []
  const workers = {
    listIssues: scan(ISSUE, second),
    repair: async input => { prompts.push(buildRepairPrompt(input)); return FIXED },
    verify: passVerify,
    review: async input => { reviewPrompts.push(buildReviewPrompt(input)); return APPROVE }
  }
  const res = await cycle(env, workers, { maxIssues: 2 })
  assert.equal(prompts.length, 1)
  assert.match(prompts[0], /fix v5/)
  assert.match(prompts[0], /unsafe regex at v5/)
  assert.match(prompts[0], /javascript:S8786/)
  assert.match(reviewPrompts[0], /javascript:S8786/)
  assert.match(reviewPrompts[0], /unsafe regex at v5/)
  assert.equal(res.processed, 1)
  const [primary, merged] = res.items
  assert.equal(primary.key, 'iss1')
  assert.equal(primary.status, 'pending_approval')
  assert.deepEqual(primary.relatedKeys, ['iss2'])
  assert.equal(merged.key, 'iss2')
  assert.equal(merged.status, 'merged')
  assert.equal(merged.mergedInto, 'iss1')
  assert.equal(merged.issue.file, 'src/a.mjs')
  assert.equal(merged.patchFile, null)
  const report = readFileSync(join(env.dir, 'morning-report.md'), 'utf8')
  assert.match(report, /javascript:S1234 \(MAJOR\).*\+1 related/)
  assert.doesNotMatch(report, /## javascript:S8786/)

  c.at = T0 + 60 * MIN
  const again = await cycle(env, { ...workers, repair: fail('repair'), review: fail('review') }, { maxIssues: 2 })
  assert.equal(again.processed, 0)
  assert.equal(again.items.length, 2)

  const freed = await cycle(env, { ...workers, listIssues: scan(second), repair: async () => FIXED }, { maxIssues: 2 })
  assert.equal(freed.items.find(i => i.key === 'iss2').status, 'pending_approval')
})

test('a new issue on a line with an unresolved draft is not drafted separately', async t => {
  const c = clock()
  const env = { ...fixture(t), now: c.now }
  const held = await cycle(env, { repair: async () => FIXED, verify: passVerify, review: async () => '{"verdict":"request_changes","risk":"low","notes":"no"}' })
  assert.equal(held.items[0].status, 'held')
  const late = { ...ISSUE, key: 'iss3', rule: 'javascript:S9' }
  c.at = T0 + 60 * MIN
  const next = await cycle(env, { listIssues: scan(ISSUE, late), repair: fail('repair'), verify: fail('verify'), review: fail('review') }, { maxIssues: 2 })
  assert.equal(next.processed, 0)
  assert.equal(next.items.length, 1)
})
