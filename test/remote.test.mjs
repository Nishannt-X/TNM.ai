import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ciStatus, ensureDraft, sonarStatus } from '../src/remote.mjs'

test('ensureDraft reuses an open pull request or opens a draft', async () => {
  const calls = []
  const run = replies => async (args, input) => { calls.push({ args, input }); return replies.shift() }
  assert.deepEqual(await ensureDraft({ repo: 'a/b', branch: 'night/x', title: 't', body: 'b', run: run(['[{"number":4,"url":"u"}]']) }), { number: 4, url: 'u' })
  assert.deepEqual(await ensureDraft({ repo: 'a/b', branch: 'night/x', title: 't', body: 'b', run: run(['[]', 'https://github.com/a/b/pull/9']) }), { number: 9, url: 'https://github.com/a/b/pull/9' })
  assert.ok(calls.at(-1).args.includes('--draft'))
  assert.equal(calls.at(-1).input, 'b')
})

test('ciStatus waits for every check', async () => {
  const status = rows => ciStatus({ repo: 'a/b', sha: 's', run: async () => JSON.stringify(rows) })
  assert.equal(await status([]), 'pending')
  assert.equal(await status([{ status: 'in_progress' }]), 'pending')
  assert.equal(await status([{ status: 'completed', conclusion: 'success' }, { status: 'completed', conclusion: 'skipped' }]), 'passed')
  assert.equal(await status([{ status: 'completed', conclusion: 'failure' }]), 'failed')
})

test('sonarStatus reads the pull request scan and knows when it is stale', async () => {
  const request = async url => {
    if (url.pathname.endsWith('/list')) return Response.json({ pullRequests: [{ key: '9', commit: { sha: 'abc' } }] })
    if (url.pathname.includes('issues')) return Response.json({ total: 2, issues: [{ key: 'k', rule: 'r', severity: 'MAJOR', type: 'BUG', component: 'p:shop/a.mjs', line: 3, message: 'm' }, { key: 'x', component: 'p:../evil.mjs' }] })
    if (url.pathname.includes('qualitygates')) return Response.json({ projectStatus: { status: 'ERROR', conditions: [{ status: 'ERROR', metricKey: 'new_coverage' }, { status: 'OK', metricKey: 'x' }] } })
    return Response.json({ component: { measures: [{ metric: 'new_coverage', periods: [{ value: '71.5' }] }] } })
  }
  const scan = await sonarStatus({ project: 'p', pr: 9, sha: 'abc', request })
  assert.deepEqual([scan.fresh, scan.gate, scan.total, scan.coverage], [true, 'ERROR', 2, 71.5])
  assert.deepEqual(scan.failing, ['new_coverage'])
  assert.deepEqual(scan.issues.map(i => i.file), ['shop/a.mjs'])
  assert.equal((await sonarStatus({ project: 'p', pr: 9, sha: 'new', request })).fresh, false)
  assert.equal((await sonarStatus({ project: 'p', pr: 1, sha: 'abc', request })).gate, null)
  await assert.rejects(sonarStatus({ project: 'p', pr: 9, sha: 's', request: async () => new Response('', { status: 502 }) }), /502/)
})
