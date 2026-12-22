import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isSafeSourcePath, listProjectIssues } from '../src/sonar.mjs'
import { buildRepairPrompt, makeFilePatch, runTriageCycle, stripCodeFence, triageQueue, verifyCandidate } from '../src/triage.mjs'
import { createConsole } from '../src/console.mjs'

test('isSafeSourcePath accepts valid JS/TS files and rejects traversal', () => {
  assert.equal(isSafeSourcePath('src/console.mjs'), true)
  assert.equal(isSafeSourcePath('sample/pricing.ts'), true)
  assert.equal(isSafeSourcePath('../secret.js'), false)
  assert.equal(isSafeSourcePath('/etc/passwd.js'), false)
  assert.equal(isSafeSourcePath('src//a.js'), false)
  assert.equal(isSafeSourcePath('README.md'), false)
})

test('listProjectIssues checks revision freshness and sanitizes components', async () => {
  const request = async url => {
    if (url.pathname.includes('qualitygates')) return Response.json({ projectStatus: { status: 'OK' } })
    if (url.pathname.includes('analyses')) return Response.json({ analyses: [{ revision: 'abc123', date: '2026-12-21T17:38:12Z' }] })
    return Response.json({
      issues: [
        { key: 'good1', rule: 'javascript:S4036', severity: 'MINOR', type: 'VULNERABILITY', component: 'p:src/patch.mjs', line: 9, message: 'Use fixed PATH' },
        { key: 'badpath', rule: 'x', severity: 'MAJOR', type: 'BUG', component: 'p:../escape.js', line: 2, message: 'bad' },
        { key: 'otherproj', rule: 'x', severity: 'MAJOR', type: 'BUG', component: 'other:src/a.js', line: 2, message: 'bad' }
      ]
    })
  }
  const fresh = await listProjectIssues('p', { expectedSha: 'abc123', request })
  assert.equal(fresh.stale, false)
  assert.equal(fresh.baseline, 'OK')
  assert.equal(fresh.issues.length, 1)
  assert.equal(fresh.issues[0].file, 'src/patch.mjs')

  const stale = await listProjectIssues('p', { expectedSha: 'def456', request })
  assert.equal(stale.stale, true)
  await assert.rejects(listProjectIssues('bad key!'), /Invalid Sonar project key/)
  await assert.rejects(listProjectIssues('p', { request: async () => new Response(null, { status: 500 }) }), /500/)
})

test('triageQueue ranks by severity then type and skips unsafe or processed issues', () => {
  const issues = [
    { key: 'k1', severity: 'MINOR', type: 'CODE_SMELL', file: 'src/a.mjs', line: 10 },
    { key: 'k2', severity: 'MAJOR', type: 'BUG', file: 'src/b.mjs', line: 5 },
    { key: 'k3', severity: 'MAJOR', type: 'VULNERABILITY', file: 'src/c.mjs', line: 2 },
    { key: 'k4', severity: 'CRITICAL', type: 'BUG', file: '../bad.mjs', line: 1 },
    { key: 'k5', severity: 'CRITICAL', type: 'BUG', file: 'src/d.mjs', line: null },
    { key: 'k6', severity: 'BLOCKER', type: 'BUG', file: 'src/e.mjs', line: 1 }
  ]
  const plan = triageQueue(issues, { limit: 2, doneKeys: ['k6'] })
  assert.deepEqual(plan.selected.map(i => i.key), ['k3', 'k2'])
  assert.equal(plan.total, 3)
  assert.equal(plan.skipped.length, 3)
})

test('stripCodeFence, buildRepairPrompt, and makeFilePatch produce clean diffs', () => {
  assert.equal(stripCodeFence('```js\nexport const x = 1\n```'), 'export const x = 1\n')
  assert.equal(stripCodeFence('export const x = 1'), 'export const x = 1\n')
  const prompt = buildRepairPrompt({ file: 'a.js', source: 'const a = 1\n', issue: { rule: 'r', severity: 'MAJOR', type: 'BUG', line: 1, message: 'msg' }, feedback: 'failed' })
  assert.match(prompt, /failed/)
  assert.equal(makeFilePatch('a.js', 'const x = 1\n', 'const x = 1\n'), '')
  const diff = makeFilePatch('a.js', 'const x = 1\nconst y = 2\n', 'const x = 1\nconst y = 3\n')
  assert.match(diff, /^--- a\/a\.js\n\+\+\+ b\/a\.js\n@@/)
  assert.match(diff, /-const y = 2\n\+const y = 3/)
})

test('verifyCandidate checks path, size, diff, syntax, and isolated tests', async t => {
  const repoDir = mkdtempSync(join(tmpdir(), 'tnm-repo-'))
  t.after(() => rmSync(repoDir, { recursive: true, force: true }))
  writeFileSync(join(repoDir, 'a.mjs'), 'export const x = 1\n')

  assert.equal((await verifyCandidate({ repoDir, file: '../a.mjs', source: 'a', candidate: 'b' })).stage, 'path')
  assert.equal((await verifyCandidate({ repoDir, file: 'a.mjs', source: 'a', candidate: '' })).stage, 'size')
  assert.equal((await verifyCandidate({ repoDir, file: 'a.mjs', source: 'export const x = 1\n', candidate: 'export const x = 1\n' })).stage, 'diff')
  assert.equal((await verifyCandidate({ repoDir, file: 'a.mjs', source: 'export const x = 1\n', candidate: 'export const x = (\n' })).stage, 'syntax')
  const ok = await verifyCandidate({
    repoDir,
    file: 'a.mjs',
    source: 'export const x = 1\n',
    candidate: 'export const x = 2\n',
    runTests: async () => ({ ok: true, stage: 'tests', output: 'ok' })
  })
  assert.equal(ok.ok, true)
})

test('runTriageCycle blocks stale scans and appeals failed verification via Omega', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tnm-triage-'))
  const repoDir = mkdtempSync(join(tmpdir(), 'tnm-src-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
    rmSync(repoDir, { recursive: true, force: true })
  })
  mkdirSync(join(repoDir, 'src'), { recursive: true })
  writeFileSync(join(repoDir, 'src/a.mjs'), 'export const a = 1\n')

  const issue = { key: 'iss1', rule: 'javascript:S4036', severity: 'MINOR', type: 'VULNERABILITY', file: 'src/a.mjs', line: 1, message: 'fix path' }
  const staleRes = await runTriageCycle({
    dir,
    repoDir,
    project: 'p',
    expectedSha: 'new',
    workers: {
      listIssues: async () => ({ baseline: 'OK', revision: 'old', stale: true, issues: [issue] }),
      repair: async () => { throw new Error('must not call') },
      verify: async () => { throw new Error('must not call') }
    }
  })
  assert.equal(staleRes.stale, true)
  assert.equal(staleRes.processed, 0)

  let repairCalls = 0
  const feedbacks = []
  const freshRes = await runTriageCycle({
    dir,
    repoDir,
    project: 'p',
    expectedSha: 'abc',
    workers: {
      listIssues: async () => ({ baseline: 'OK', revision: 'abc', stale: false, issues: [issue] }),
      repair: async ({ feedback }) => {
        repairCalls++
        feedbacks.push(feedback)
        return repairCalls === 1 ? 'export const a = 999\n' : 'export const a = 2\n'
      },
      verify: async ({ candidate }) => candidate.includes('999')
        ? { ok: false, stage: 'tests', output: 'expected 2' }
        : { ok: true, stage: 'tests', output: 'passed' },
      review: async () => '{"verdict":"approve","risk":"low","notes":"minimal"}'
    }
  })
  assert.equal(freshRes.processed, 1)
  assert.equal(repairCalls, 2)
  assert.match(feedbacks[1], /expected 2/)
  assert.equal(freshRes.items[0].status, 'pending_approval')
  assert.deepEqual(freshRes.items[0].review, { verdict: 'approve', risk: 'low', notes: 'minimal' })
  assert.match(readFileSync(join(dir, 'morning-report.md'), 'utf8'), /Ready for approval: \*\*1\*\*/)

  // Resume cycle skips already-queued issue cleanly
  const replay = await runTriageCycle({
    dir,
    repoDir,
    project: 'p',
    expectedSha: 'abc',
    workers: {
      listIssues: async () => ({ baseline: 'OK', revision: 'abc', stale: false, issues: [issue] }),
      repair: async () => { throw new Error('already processed') },
      verify: async () => { throw new Error('already processed') }
    }
  })
  assert.equal(replay.processed, 0)
})

test('console exposes triage queue and saves local approval decisions', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'tnm-console-q-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  mkdirSync(join(cwd, 'runs/triage-1'), { recursive: true })
  writeFileSync(join(cwd, 'runs/triage-1/queue.json'), JSON.stringify([{
    key: 'iss1',
    issue: { key: 'iss1', rule: 'javascript:S4036', severity: 'MINOR', type: 'VULNERABILITY', file: 'src/patch.mjs', line: 9, message: 'Use fixed PATH' },
    status: 'pending_approval',
    verification: { ok: true, stage: 'tests' },
    patch: '--- a/src/patch.mjs\n+++ b/src/patch.mjs\n',
    createdAt: '2026-12-21T18:30:00Z',
    rationale: 'MINOR VULNERABILITY'
  }]))

  const server = createConsole(cwd)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}`

  const state = await (await fetch(base + '/api/state')).json()
  assert.equal(state.queue.length, 1)
  assert.equal(state.queue[0].decision, null)

  const post = (body) => fetch(base + '/api/queue/decision', {
    method: 'POST',
    headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  const bad = await post({ runId: 'triage-1', key: 'missing', status: 'approved' })
  assert.equal(bad.status, 404)

  const good = await post({ runId: 'triage-1', key: 'iss1', status: 'approved' })
  assert.equal(good.status, 200)
  const after = await (await fetch(base + '/api/state')).json()
  assert.equal(after.queue[0].decision.status, 'approved')
})

test('runTriageCycle defers rate-limited worker failures and handles missing files', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tnm-triage-err-'))
  const repoDir = mkdtempSync(join(tmpdir(), 'tnm-src-err-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
    rmSync(repoDir, { recursive: true, force: true })
  })
  mkdirSync(join(repoDir, 'src'), { recursive: true })
  writeFileSync(join(repoDir, 'src/a.mjs'), 'export const a = 1\n')

  const present = { key: 'err1', rule: 'javascript:S4036', severity: 'MINOR', type: 'VULNERABILITY', file: 'src/a.mjs', line: 1, message: 'fix path' }
  const missing = { key: 'miss1', rule: 'javascript:S4036', severity: 'MINOR', type: 'VULNERABILITY', file: 'src/gone.mjs', line: 1, message: 'gone' }
  const res = await runTriageCycle({
    dir,
    repoDir,
    project: 'p',
    expectedSha: 'abc',
    maxIssues: 5,
    workers: {
      listIssues: async () => ({ baseline: 'OK', revision: 'abc', stale: false, issues: [present, missing] }),
      repair: async () => { throw new Error('rate limited') },
      verify: async () => ({ ok: false, stage: 'tests', output: 'never' })
    }
  })
  assert.equal(res.processed, 1)
  assert.equal(res.items[0].status, 'deferred')
  assert.equal(res.items[0].attempts, 1)
  assert.match(readFileSync(join(dir, 'morning-report.md'), 'utf8'), /Deferred: \*\*1\*\*/)
})

test('verifyCandidate defaultTestRunner executes isolated node tests', async t => {
  const repoDir = mkdtempSync(join(tmpdir(), 'tnm-default-runner-'))
  t.after(() => rmSync(repoDir, { recursive: true, force: true }))
  mkdirSync(join(repoDir, 'test'), { recursive: true })
  writeFileSync(join(repoDir, 'a.mjs'), 'export const n = 1\n')
  writeFileSync(join(repoDir, 'test/a.test.mjs'), "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { n } from '../a.mjs'\ntest('n is 2', () => assert.equal(n, 2))\n")

  const pass = await verifyCandidate({ repoDir, file: 'a.mjs', source: 'export const n = 1\n', candidate: 'export const n = 2\n' })
  assert.equal(pass.ok, true)
  const fail = await verifyCandidate({ repoDir, file: 'a.mjs', source: 'export const n = 1\n', candidate: 'export const n = 3\n' })
  assert.equal(fail.ok, false)
  assert.equal(fail.stage, 'tests')
})

test('triage-shift CLI skips bad args and reports usage', async () => {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const exec = promisify(execFile)
  await assert.rejects(exec(process.execPath, ['src/triage-shift.mjs', '../bad']), /Usage:/)
})
