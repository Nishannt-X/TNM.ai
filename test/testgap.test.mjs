import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildTestPrompt, checkTestSafety, generateMutants, isTestableTarget, makeNewFilePatch, measureCoverage, parseLcov,
  pickTargets, runTestGapCycle, runTestGapWorkflow, scanTokens, summarizeCoverage, testFileFor, verifyTests
} from '../src/testgap.mjs'

const ADD = `export function add(a, b) {
  return a + b
}

export function clamp(n, lo, hi) {
  if (n < lo) return lo
  if (n > hi) return hi
  return n
}
`
const EXISTING = "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { add } from '../src/add.mjs'\ntest('add', () => assert.equal(add(1, 1), 2))\n"
const GOOD = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { add, clamp } from '../src/add.mjs'

test('add sums exactly', () => assert.equal(add(2, 3), 5))
test('clamp keeps, lowers and raises', () => {
  assert.equal(clamp(5, 0, 10), 5)
  assert.equal(clamp(-1, 0, 10), 0)
  assert.equal(clamp(11, 0, 10), 10)
})
`
const WEAK = "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { clamp } from '../src/add.mjs'\ntest('runs', () => { clamp(1, 0, 2); assert.ok(true) })\n"

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'tnm-gap-fixture-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  mkdirSync(join(base, 'src'), { recursive: true })
  mkdirSync(join(base, 'test'), { recursive: true })
  writeFileSync(join(base, 'package.json'), '{"type":"module"}\n')
  writeFileSync(join(base, 'src/add.mjs'), ADD)
  writeFileSync(join(base, 'test/add.test.mjs'), EXISTING)
  return base
}

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const routerError = kind => Object.assign(new Error('Tirion unavailable: ' + kind), { kind })

test('parseLcov normalizes paths and counts hits', () => {
  const text = [
    'TN:', 'SF:/tmp/work/src/a.mjs', 'DA:1,3', 'DA:2,0', 'DA:3,1', 'LF:3', 'LH:2', 'end_of_record',
    'SF:./sample/b.js', 'DA:1,0', 'end_of_record',
    'SF:/private/tmp/work/src/c.mjs', 'DA:1,1', 'DA:x,1'
  ].join('\n')
  const cov = parseLcov(text, { root: ['/tmp/work', '/private/tmp/work/'] })
  assert.deepEqual(Object.keys(cov), ['src/a.mjs', 'sample/b.js', 'src/c.mjs'])
  assert.deepEqual(cov['src/a.mjs'], { lines: { 1: 3, 2: 0, 3: 1 }, linesFound: 3, linesHit: 2 })
  assert.equal(cov['sample/b.js'].linesHit, 0)
  assert.equal(cov['src/c.mjs'].linesFound, 1)
  assert.deepEqual(parseLcov(''), {})
  assert.deepEqual(summarizeCoverage(cov), { files: 3, linesFound: 5, linesHit: 3, pct: 60 })
  assert.equal(summarizeCoverage(new Map([['x', { linesFound: 0, linesHit: 0 }]])).pct, 0)
})

test('pickTargets ranks by uncovered lines and skips process, ui and done files', () => {
  const lines = (hit, miss) => {
    const out = {}
    for (let i = 1; i <= hit; i++) out[i] = 1
    for (let i = hit + 1; i <= hit + miss; i++) out[i] = 0
    return { lines: out, linesFound: hit + miss, linesHit: hit }
  }
  const cov = {
    'src/a.mjs': lines(10, 5),
    'src/b.mjs': lines(2, 5),
    'src/big.mjs': lines(0, 80),
    'src/ui/app.js': lines(0, 50),
    'src/ui/x.mjs': lines(0, 50),
    'src/shift.mjs': lines(0, 50),
    'src/night-shift.mjs': lines(0, 50),
    'src/triage-shift.mjs': lines(0, 50),
    'src/console.mjs': lines(0, 50),
    'src/worker.mjs': lines(0, 50),
    'sample/pricing.js': lines(1, 3),
    'sample/deep/x.js': lines(0, 9),
    'test/a.test.mjs': lines(0, 9),
    'src/full.mjs': lines(5, 0),
    'src/done.mjs': lines(0, 40)
  }
  const all = pickTargets(cov, { doneFiles: ['src/done.mjs'], exclude: ['src/a.mjs'], limit: 10 })
  assert.deepEqual(all.map(t => t.file), ['src/big.mjs', 'src/b.mjs', 'sample/pricing.js'])
  assert.equal(all[0].uncovered.length, 60)
  assert.equal(all[0].uncoveredCount, 80)
  assert.deepEqual(all[1].uncovered, [3, 4, 5, 6, 7])
  assert.equal(pickTargets(cov).length, 1)
  assert.deepEqual(pickTargets(new Map([['src/a.mjs', lines(1, 1)]])).map(t => t.pct), [50])
  assert.equal(isTestableTarget('src/../x.mjs'), false)
})

test('generateMutants skips comments, strings, templates and regex and is deterministic', () => {
  const src = [
    "const re = /a<b|c>d/g // x < y",
    "const s = 'a < b' + `t ${x > 1 ? `in${y < 2}` : ''} z`",
    'const q = n / 2 > 1 && ok',
    '/* a === b */',
    'const f = (x) => x >= 3',
    'const d = "q\\" > 1"',
    "if (m) { y = !== 0 }".replace('!== 0', 'z !== 0'),
    'let t = true',
    'const sum = (a + b) + c',
    'i++',
    'function g() { return out }'
  ].join('\n')
  const all = generateMutants(src, { max: 100 })
  const shape = all.map(m => `${m.line}:${m.from}>${m.to}`)
  assert.deepEqual(shape, [
    '3:2>3', '3:>>>=', '3:1>2', '3:&&>||', '5:>=>>', '5:3>4', '7:!==>===', '7:0>1', '8:true>false', '9:+>-', '9:+>-', '11:out>undefined'
  ])
  for (const m of all) assert.equal(m.source.length, src.length + m.to.length - m.from.length)
  const third = all.find(m => m.from === '&&')
  assert.equal(third.column, src.split('\n')[2].indexOf('&&') + 1)
  assert.match(third.source, /n \/ 2 > 1 \|\| ok/)
  assert.deepEqual(generateMutants(src, { max: 4 }), generateMutants(src, { max: 4 }))
  assert.equal(generateMutants(src, { max: 4 }).length, 4)
  const preferred = generateMutants(src, { max: 3, lines: [9, 11] })
  assert.deepEqual(preferred.map(m => m.line), [9, 9, 11])
  assert.deepEqual(preferred.map(m => m.id), ['m1', 'm2', 'm3'])
  assert.equal(generateMutants('// only a comment\n').length, 0)
  assert.equal(generateMutants('#!/usr/bin/env node\nconst a = 1').length, 1)
  const toks = scanTokens('a = `x${ {k: 1}.k }y`; b = 0x1F; c = .5; d = 1n; @')
  assert.ok(toks.filter(t => t.nested).some(t => t.value === 'k'))
  assert.deepEqual(generateMutants('b = 0x1F; c = .5; d = 1n; e = 1.5').map(m => m.to), ['2.5'])
  assert.equal(generateMutants('const r = x\n/re/.test(y)').length, 0)
})

test('checkTestSafety rejects dangerous or unrelated test files', () => {
  assert.deepEqual(checkTestSafety(GOOD), { ok: true, reason: 'ok' })
  const head = "import { test } from 'node:test'\n"
  const cases = [
    ['', /Empty/],
    [head + 'x'.repeat(17000), /16 KiB/],
    [head + "import { execFile } from 'node:child_process'", /child_process/],
    [head + "import http from 'node:http'", /network/],
    [head + "import net from 'net'", /network/],
    [head + 'await fetch("http://x")', /fetch/],
    [head + 'process.env.TOKEN', /process/],
    [head + 'process.exit(1)', /process/],
    [head + 'eval("1")', /eval/],
    [head + 'new Function("return 1")', /Function/],
    [head + 'require("fs")', /require/],
    [head + 'await import("../src/a.mjs")', /dynamic/],
    [head + "import { writeFileSync } from 'node:fs'\nwriteFileSync('../src/a.mjs', '')", /mkdtemp/],
    [head + "import x from 'lodash'", /Import not allowed: lodash/],
    [head + "import x from '../src/../../etc.mjs'", /Import not allowed/],
    [head + "import x from './helper.mjs'", /Import not allowed/],
    ["import assert from 'node:assert'\n", /must import node:test/]
  ]
  for (const [src, reason] of cases) {
    const res = checkTestSafety(src)
    assert.equal(res.ok, false, src.slice(0, 80))
    assert.match(res.reason, reason)
  }
  const tmpWrites = head + "import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'\nimport { tmpdir } from 'node:os'\nimport { join } from 'node:path'\nimport { a } from '../sample/pricing.js'\nconst d = mkdtempSync(join(tmpdir(), 'x'))\nwriteFileSync(join(d, 'f'), 'x')\nrmSync(d, { recursive: true })\n"
  assert.equal(checkTestSafety(tmpWrites).ok, true)
})

test('helpers build prompts, file names and new-file patches', () => {
  assert.equal(testFileFor('src/triage.mjs'), 'triage.night.test.mjs')
  assert.equal(testFileFor('sample/pricing.js'), 'pricing.night.test.mjs')
  const prompt = buildTestPrompt({ file: 'src/add.mjs', source: ADD, existingTests: EXISTING, uncovered: [5, 6], feedback: 'line 6 survived' })
  assert.match(prompt, /test\/add\.night\.test\.mjs/)
  assert.match(prompt, /'\.\.\/src\/add\.mjs'/)
  assert.match(prompt, /line 6 survived/)
  assert.match(prompt, /"uncoveredLines":\[5,6\]/)
  const patch = makeNewFilePatch('test/a.night.test.mjs', 'one\ntwo\n')
  assert.equal(patch, 'diff --git a/test/a.night.test.mjs b/test/a.night.test.mjs\nnew file mode 100644\n--- /dev/null\n+++ b/test/a.night.test.mjs\n@@ -0,0 +1,2 @@\n+one\n+two\n')
  assert.match(makeNewFilePatch('test/b.test.mjs', 'x'), /@@ -0,0 \+1,1 @@\n\+x\n\\ No newline at end of file\n$/)
})

test('verifyTests really runs node: strong tests kill mutants, weak tests are rejected', async t => {
  const baseDir = fixture(t)
  const common = { baseDir, file: 'src/add.mjs', testFile: 'add.night.test.mjs' }
  const good = await verifyTests({ ...common, testSource: GOOD })
  assert.equal(good.ok, true, good.output)
  assert.equal(good.stage, 'mutation')
  assert.equal(good.total, 6)
  assert.equal(good.killed, 4)
  assert.equal(good.score, 0.67)
  // n < lo and n > hi boundaries are equivalent mutants for clamp; we report them honestly.
  assert.deepEqual(good.survivors.map(s => `${s.line}:${s.from}>${s.to}`), ['6:<><=', '7:>>>='])
  assert.equal(readFileSync(join(baseDir, 'src/add.mjs'), 'utf8'), ADD)
  assert.equal(existsSync(join(baseDir, 'test/add.night.test.mjs')), false)

  const weak = await verifyTests({ ...common, testSource: WEAK })
  assert.equal(weak.ok, false)
  assert.equal(weak.stage, 'mutation')
  assert.equal(weak.killed, 0)

  const broken = await verifyTests({ ...common, testSource: GOOD.replace('5))', '6))') })
  assert.equal(broken.stage, 'passes')
  assert.equal(broken.ok, false)
})

test('verifyTests guards inputs and reports suite breakage via injected runner', async t => {
  const baseDir = fixture(t)
  const common = { baseDir, file: 'src/add.mjs', testFile: 'add.night.test.mjs', testSource: GOOD }
  assert.equal((await verifyTests({ ...common, testSource: 'nope' })).stage, 'safety')
  assert.match((await verifyTests({ ...common, testFile: '../x.test.mjs' })).output, /Invalid test file/)
  assert.match((await verifyTests({ ...common, file: 'src/worker.mjs' })).output, /not allowed/)
  assert.match((await verifyTests({ ...common, file: 'src/gone.mjs' })).output, /missing/)
  const none = await verifyTests({ ...common, mutants: [] })
  assert.deepEqual([none.stage, none.ok, none.output], ['mutation', false, 'no mutants'])

  const calls = []
  const suiteFails = await verifyTests({
    ...common,
    runTest: async ({ args }) => {
      calls.push(args.join(' '))
      return { ok: !args.includes('test/*.test.mjs'), output: 'existing test broke' }
    }
  })
  assert.deepEqual([suiteFails.stage, suiteFails.ok], ['suite', false])
  assert.deepEqual(calls, ['--test test/add.night.test.mjs', '--test test/*.test.mjs'])

  let n = 0
  const lowScore = await verifyTests({
    ...common,
    mutants: generateMutants(ADD).slice(0, 4),
    runTest: async ({ args }) => ({ ok: !(args[1].includes('night') && ++n === 3), output: '' })
  })
  assert.equal(lowScore.ok, false)
  assert.equal(lowScore.killed, 1)
  assert.equal(lowScore.score, 0.25)
})

test('measureCoverage runs the suite with lcov in an isolated copy', async t => {
  const baseDir = fixture(t)
  const cov = await measureCoverage({ baseDir })
  assert.ok(cov['src/add.mjs'], JSON.stringify(Object.keys(cov)))
  assert.equal(cov['src/add.mjs'].lines[2], 1)
  assert.equal(cov['src/add.mjs'].lines[6], 0)
  assert.equal(pickTargets(cov)[0].file, 'src/add.mjs')
  await assert.rejects(measureCoverage({ baseDir, modulesDir: baseDir, run: async () => ({ ok: false, output: 'boom' }) }), /no lcov: boom/)
})

function job(extra = {}) {
  return { key: 'tests:src/add.mjs:abc', file: 'src/add.mjs', testFile: 'add.night.test.mjs', source: ADD, existingTests: '', uncovered: [6, 7], ...extra }
}

test('runTestGapWorkflow appeals with survivor feedback and replays finished runs', async t => {
  const workDir = tempDir(t, 'tnm-gap-wf-')
  const inputs = []
  const events = []
  const workers = {
    writeTests: async input => {
      inputs.push(input)
      return inputs.length === 1 ? '```js\n' + WEAK + '```' : GOOD
    }
  }
  const verify = async ({ testSource, lines }) => {
    assert.deepEqual(lines, [6, 7])
    return testSource === WEAK
      ? { ok: false, stage: 'mutation', killed: 0, total: 2, score: 0, survivors: [{ line: 6, from: '<', to: '<=' }], output: 'weak' }
      : { ok: true, stage: 'mutation', killed: 2, total: 2, score: 1, survivors: [], output: 'strong' }
  }
  const out = await runTestGapWorkflow({ workDir, job: job(), workers, verify, log: (role, event, data) => events.push({ role, event, data }) })
  assert.equal(out.ok, true)
  assert.equal(out.testSource, GOOD)
  assert.equal(inputs.length, 2)
  assert.equal(inputs[0].feedback, '')
  assert.match(inputs[1].feedback, /line 6: `<` -> `<=` survived/)
  assert.ok(events.some(e => e.role === 'mutation' && e.event === 'rejected' && e.data.score === 0))
  assert.ok(events.some(e => e.role === 'mutation' && e.event === 'verified' && e.data.score === 1))

  const replay = await runTestGapWorkflow({ workDir, job: job(), workers: { writeTests: async () => { throw new Error('no') } } })
  assert.equal(replay.testSource, GOOD)
  await assert.rejects(runTestGapWorkflow({ workDir, job: job({ uncovered: [1] }), workers, verify }), /job changed/)
  await assert.rejects(runTestGapWorkflow({ workDir: tempDir(t, 'tnm-gap-wf2-'), job: job(), workers }), /needs a verify/)
})

test('runTestGapWorkflow keeps RouterError kind and resumes from the Omega checkpoint', async t => {
  const workDir = tempDir(t, 'tnm-gap-resume-')
  let writes = 0
  let verifies = 0
  const verify = async ({ testSource }) => {
    verifies++
    return testSource === GOOD
      ? { ok: true, stage: 'mutation', killed: 3, total: 4, score: 0.75, survivors: [], output: '' }
      : { ok: false, stage: 'passes', output: 'assertion failed' }
  }
  const flaky = {
    writeTests: async ({ feedback }) => {
      writes++
      if (feedback) throw routerError('rate_limit')
      return WEAK
    },
    verify
  }
  await assert.rejects(runTestGapWorkflow({ workDir, job: job(), workers: flaky }), err => err.kind === 'rate_limit')
  assert.equal(writes, 2)
  assert.equal(verifies, 1)
  const cp = JSON.parse(readFileSync(join(workDir, 'omega.json'), 'utf8'))
  assert.deepEqual(cp.nextNodeIds, ['appeal'])

  const events = []
  const resumed = await runTestGapWorkflow({
    workDir,
    job: job(),
    workers: { writeTests: async ({ feedback }) => { writes++; assert.match(feedback, /passes/); return GOOD }, verify },
    log: (role, event) => events.push(role + ':' + event)
  })
  assert.equal(resumed.ok, true)
  assert.equal(writes, 3)
  assert.equal(verifies, 2)
  assert.ok(events.includes('omega:resume'))

  const plain = tempDir(t, 'tnm-gap-plain-')
  await assert.rejects(runTestGapWorkflow({ workDir: plain, job: job(), workers: { writeTests: async () => { throw new Error('plain boom') }, verify } }), /plain boom/)
})

function cycleBase(t) {
  const baseDir = fixture(t)
  writeFileSync(join(baseDir, 'src/other.mjs'), 'export const isBig = n => n > 10\n')
  const coverage = {
    'src/add.mjs': { lines: { 1: 1, 2: 1, 5: 0, 6: 0, 7: 0, 8: 0 }, linesFound: 6, linesHit: 2 },
    'src/other.mjs': { lines: { 1: 0 }, linesFound: 1, linesHit: 0 },
    'src/missing.mjs': { lines: { 1: 0 }, linesFound: 1, linesHit: 0 },
    'src/shift.mjs': { lines: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 }, linesFound: 7, linesHit: 0 }
  }
  return { baseDir, coverage, dir: tempDir(t, 'tnm-gap-run-') }
}

test('runTestGapCycle stages a verified draft patch, holds failures and writes an honest report', async t => {
  const { baseDir, coverage, dir } = cycleBase(t)
  const events = []
  const log = (role, event, data) => events.push({ role, event, data })
  const workers = {
    writeTests: async ({ file, existingTests }) => {
      if (file === 'src/add.mjs') assert.match(existingTests, /test\/add\.test\.mjs/)
      return file === 'src/add.mjs' ? GOOD : WEAK
    },
    verify: async ({ file }) => file === 'src/add.mjs'
      ? { ok: true, stage: 'mutation', killed: 4, total: 6, score: 0.67, survivors: [{ line: 6, from: '<', to: '<=' }], output: 'Killed 4/6' }
      : { ok: false, stage: 'mutation', killed: 0, total: 2, score: 0, survivors: [{ line: 1, from: '>', to: '>=' }], output: 'Killed 0/2' }
  }
  const first = await runTestGapCycle({ dir, baseDir, workers, log, coverage })
  assert.equal(first.processed, 1)
  const item = first.items[0]
  assert.equal(item.status, 'pending_approval')
  assert.equal(item.kind, 'tests')
  assert.match(item.key, /^tests:src\/add\.mjs:[0-9a-f]{12}$/)
  assert.equal(item.testFile, 'add.night.test.mjs')
  assert.deepEqual(item.coverageBefore, { linesFound: 6, linesHit: 2, pct: 33.3 })
  const patch = readFileSync(join(dir, item.patchFile), 'utf8')
  assert.match(patch, /^diff --git a\/test\/add\.night\.test\.mjs b\/test\/add\.night\.test\.mjs\nnew file mode 100644\n--- \/dev\/null\n\+\+\+ b\/test\/add\.night\.test\.mjs\n@@ -0,0 \+1,10 @@/)
  assert.ok(events.some(e => e.role === 'mutation' && e.event === 'coverage' && e.data.linesFound === 15))
  assert.ok(events.some(e => e.role === 'mutation' && e.event === 'target' && e.data.file === 'src/add.mjs' && e.data.uncovered === 4))
  assert.ok(events.some(e => e.role === 'release' && e.event === 'draft_ready'))

  const second = await runTestGapCycle({ dir, baseDir, workers, log, coverage, maxTargets: 5 })
  assert.equal(second.processed, 1)
  const other = second.items.find(i => i.file === 'src/other.mjs')
  assert.equal(other.status, 'held')
  assert.equal(other.verification.stage, 'mutation')
  assert.ok(events.some(e => e.event === 'skip' && e.data.file === 'src/missing.mjs'))
  const report = readFileSync(join(dir, 'tests-report.md'), 'utf8')
  assert.match(report, /Ready for approval: \*\*1\*\* · Held: \*\*1\*\* · Deferred: \*\*0\*\* · Mutants killed: \*\*4\/8\*\*/)
  assert.match(report, /Survivor: line 6 `<` -> `<=`/)
  assert.match(report, /Held at stage \*\*mutation\*\*/)
  const queue = JSON.parse(readFileSync(join(dir, 'tests-queue.json'), 'utf8'))
  assert.equal(queue.length, 2)

  const third = await runTestGapCycle({ dir, baseDir, workers: { writeTests: async () => { throw new Error('none left') } }, coverage, maxTargets: 5 })
  assert.equal(third.processed, 0)
})

test('runTestGapCycle defers Tirion outages with backoff, then holds', async t => {
  const { baseDir, coverage, dir } = cycleBase(t)
  let clock = Date.parse('2026-12-22T01:00:00Z')
  const now = () => clock
  const events = []
  let calls = 0
  const workers = { writeTests: async () => { calls++; throw routerError('quota') }, verify: async () => ({ ok: true }) }
  const run = () => runTestGapCycle({ dir, baseDir, workers, coverage, now, log: (role, event, data) => events.push({ role, event, data }) })

  let res = await run()
  let item = res.items[0]
  assert.equal(item.status, 'deferred')
  assert.equal(item.attempts, 1)
  assert.equal(item.retryAfter, '2026-12-22T01:10:00.000Z')
  assert.match(readFileSync(join(dir, 'tests-report.md'), 'utf8'), /Deferred \(attempt 1\)/)

  // Not due yet: the deferred file blocks nothing else but is not retried; the next target runs instead.
  clock += 5 * 60 * 1000
  res = await run()
  assert.equal(res.items.find(i => i.file === 'src/add.mjs').attempts, 1)
  assert.equal(res.items.find(i => i.file === 'src/other.mjs').status, 'deferred')

  for (let k = 0; k < 3; k++) {
    clock = Date.parse(res.items.find(i => i.file === 'src/add.mjs').retryAfter) + 1000
    res = await run()
    item = res.items.find(i => i.file === 'src/add.mjs')
  }
  assert.equal(item.status, 'held')
  assert.equal(item.attempts, 4)
  assert.match(item.verification.output, /Tirion unavailable after 4 attempts \(quota\)/)
  assert.ok(calls >= 5)
  const deferrals = events.filter(e => e.event === 'deferred' && e.data.file === 'src/add.mjs').map(e => e.data.retryAfter)
  assert.equal(deferrals.length, 3)
  const gapsMs = deferrals.slice(1).map((at, k) => Date.parse(at) - Date.parse(deferrals[k]))
  assert.deepEqual(gapsMs, [30 * 60000 + 1000, 90 * 60000 + 1000])
  assert.ok(events.some(e => e.role === 'release' && e.event === 'held' && e.data.kind === 'quota'))
})

test('runTestGapCycle holds a deferred item whose file disappeared', async t => {
  const { baseDir, coverage, dir } = cycleBase(t)
  let clock = Date.parse('2026-12-22T01:00:00Z')
  const workers = { writeTests: async () => { throw routerError('timeout') }, verify: async () => ({ ok: true }) }
  const first = await runTestGapCycle({ dir, baseDir, workers, coverage, now: () => clock })
  assert.equal(first.items[0].status, 'deferred')
  rmSync(join(baseDir, 'src/add.mjs'))
  clock += 11 * 60000
  const second = await runTestGapCycle({ dir, baseDir, workers, coverage, now: () => clock, maxTargets: 1 })
  const item = second.items.find(i => i.file === 'src/add.mjs')
  assert.equal(item.status, 'held')
  assert.match(item.verification.output, /no longer present/)
})
