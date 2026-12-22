import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { join, resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import { createConsole, testKey } from '../src/console.mjs'

const source = readFileSync('test/fixtures/original-pricing.txt', 'utf8')
const contract = JSON.parse(readFileSync('sample/contract.json', 'utf8'))
const candidate = `export default function price(input) {
  if (input.express) return 12 + input.weight * 2
  if (input.subtotal >= (input.member ? 35 : 50)) return 0
  return 5 + input.weight
}
`
const header = '--- a/sample/pricing.js\n+++ b/sample/pricing.js\n'
const patch = header + `@@ -1,5 +1,5 @@
-// Shipping in dollars. Express orders never qualify for free shipping.
 export default function price(input) {
-  return input.express ? 12 + input.weight * 2
-    : input.subtotal >= (input.member ? 35 : 50) ? 0 : 5 + input.weight
+  if (input.express) return 12 + input.weight * 2
+  if (input.subtotal >= (input.member ? 35 : 50)) return 0
+  return 5 + input.weight
 }
`
const event = (name, data = {}) => JSON.stringify({ role: 'release', event: name, at: new Date().toISOString(), data }) + '\n'

async function fixture(t, services) {
  mkdirSync('runs', { recursive: true })
  assert.ok(lstatSync('runs').isDirectory())
  const cwd = resolve(mkdtempSync('runs/console-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const root = join(cwd, 'runs')
  mkdirSync(join(cwd, 'sample'))
  writeFileSync(join(cwd, 'sample/pricing.js'), source)
  writeFileSync(join(cwd, 'sample/contract.json'), JSON.stringify(contract))
  const jobs = []
  const server = createConsole(cwd, (dir, mode, id) => {
    assert.equal(dir, cwd)
    return new Promise(finish => jobs.push({ mode, id, finish }))
  }, services)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(done => server.close(done)))
  const port = server.address().port
  function call(path, body = undefined, headers = {}) {
    return new Promise((accept, reject) => {
      const post = body !== undefined
      const req = request({ host: '127.0.0.1', port, path, method: post ? 'POST' : 'GET',
        headers: { ...(post && { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }), ...headers }
      }, async res => {
        let text = ''
        for await (const chunk of res) text += chunk
        accept({ status: res.statusCode, headers: res.headers, body: JSON.parse(text) })
      })
      req.on('error', reject)
      req.end(typeof body === 'string' ? body : JSON.stringify(body))
    })
  }
  function release(id, mode = 'demo', started = Date.now()) {
    const dir = join(root, id)
    mkdirSync(dir, { recursive: true })
    const put = (file, text) => writeFileSync(join(dir, file), text)
    put('shift.json', JSON.stringify({ config: { source, contract, mode, token: 'private' }, started }))
    put('night-shift.jsonl', event('review', { checked: 128, token: 'private' }))
    put('candidate.js', candidate)
    put('review.patch', patch)
    return put
  }
  return { call, root, jobs, release, state: async () => (await call('/api/state')).body }
}

test('empty console, local request boundaries and JSON errors', async t => {
  const { call } = await fixture(t)
  const response = await call('/api/state')
  assert.deepEqual(response.body, { runs: [], contract: null, queue: [], crews: [] })
  assert.equal(response.headers['x-content-type-options'], 'nosniff')
  assert.match(response.headers['content-security-policy'], /default-src 'self'/)
  assert.equal(response.headers['access-control-allow-origin'], undefined)
  for (const [path, data, headers, code] of [
    ['/api/state', undefined, { host: 'localhost' }, 403], ['/../shift.mjs', undefined, {}, 404],
    ['/api/launch', { mode: 'demo' }, { origin: '' }, 403],
    ['/api/launch', {}, { origin: 'http://localhost:4173' }, 403],
    ['/api/launch', {}, { 'content-type': 'text/plain' }, 415],
    ['/api/launch', '{', {}, 400], ['/api/launch', 'x'.repeat(4097), {}, 413],
    ['/api/launch', { mode: 'night' }, {}, 400], ['/api/contract', { mode: 'demo', hours: 2 }, {}, 400],
    ['/api/decision', { id: '../x', status: 'approved' }, {}, 400]
  ]) {
    const result = await call(path, data, headers)
    assert.equal(result.status, code)
    assert.equal(typeof result.body.error, 'string')
  }
})

test('state projects only bounded run artifacts; previews are not releases', async t => {
  const { root, release, state, call } = await fixture(t)
  release('older', 'demo', 1)
  const put = release('newer', 'patrol', 2)
  const dir = join(root, 'newer')
  rmSync(join(dir, 'candidate.js'))
  put('omega.json', JSON.stringify({ state: { nodes: { verify: { content: { candidate, token: 'private' } } } } }))
  put('night-shift.jsonl', 'bad\n' + event('review', { token: 'private', checked: 128 }) + '{"at":')
  put('morning-report.md', 'x'.repeat(1024 * 1024 + 1))
  symlinkSync(dir, join(root, 'alias'))
  mkdirSync(join(root, 'empty'))
  symlinkSync(join(dir, 'omega.json'), join(root, 'older/morning-report.md'))
  const { runs } = await state()
  assert.deepEqual(runs.map(r => r.id), ['newer', 'older'])
  assert.equal(runs[0].candidate, candidate)
  assert.deepEqual(runs[0].events.map(e => e.data), [{ checked: 128 }])
  assert.ok(runs.every(r => r.report === null))
  assert.doesNotMatch(JSON.stringify(runs), /private/)
  put('morning-report.md', '# Report\n- Last problem: failed\nprivate\n- SonarQube baseline: unavailable')
  assert.equal((await state()).runs[0].report, '# Report\n- Last problem: see local log\n- SonarQube baseline: unavailable')
  assert.equal((await call('/api/decision', { id: 'newer', status: 'approved' })).status, 409)
})

test('decisions require review; approval checks exact patch and behavior, never applies', async t => {
  const { call, release, root, state } = await fixture(t)
  const put = release('job')
  const decide = async status => (await call('/api/decision', { id: 'job', status })).status
  put('night-shift.jsonl', event('review') + event('held'))
  assert.equal(await decide('rejected'), 409)
  put('night-shift.jsonl', event('review'))
  for (const bad of [patch.replace('b/sample', 'b/other'), patch.replace('12 +', '11 +'), patch + patch]) {
    put('review.patch', bad)
    assert.equal(await decide('approved'), 409)
  }
  put('review.patch', patch)
  assert.equal(await decide('approved'), 200)
  assert.equal((await state()).runs[0].decision.status, 'approved')
  assert.equal(readFileSync(join(root, '../sample/pricing.js'), 'utf8'), source)
  put('candidate.js', candidate.replace('>=', '>'))
  assert.equal((await state()).runs[0].decision, null)
  put('review.patch', patch.replace('+  if (input.subtotal >=', '+  if (input.subtotal >'))
  assert.equal(await decide('approved'), 409)
  assert.equal(await decide('rejected'), 200)
  assert.equal((await state()).runs[0].decision.status, 'rejected')
})

test('only successful new launches under the same active grant auto-approve', async t => {
  const { call, release, jobs, state, root } = await fixture(t)
  release('existing')
  const grant = () => call('/api/contract', { mode: 'demo', hours: 1 })
  await grant()
  assert.ok((await state()).contract.expires > Date.now())
  for (const scenario of ['success', 'failed', 'wrong-mode', 'bad-proof', 'expired', 'revoked', 'replaced', 'manual']) {
    await grant()
    const mode = scenario === 'wrong-mode' ? 'live' : 'demo'
    const { body: { id } } = await call('/api/launch', { mode })
    const job = jobs.at(-1)
    assert.equal(job.id, id)
    assert.equal(job.mode, mode)
    assert.equal((await call('/api/launch', { mode })).status, 409)
    const put = release(id, mode)
    if (scenario === 'bad-proof') {
      put('candidate.js', candidate.replace('>=', '>'))
      put('review.patch', patch.replace('+  if (input.subtotal >=', '+  if (input.subtotal >'))
    }
    if (scenario === 'expired') {
      const file = join(root, '.contract.json')
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), expires: 1 }))
      assert.equal((await state()).contract, null)
    }
    if (scenario === 'revoked') {
      await call('/api/contract', { revoke: true })
      assert.equal((await state()).contract, null)
    }
    if (scenario === 'replaced') await grant()
    if (scenario === 'manual') await call('/api/decision', { id, status: 'rejected' })
    job.finish(scenario === 'failed' ? 1 : 0)
    await setImmediate()
    const { runs } = await state()
    assert.equal(runs.find(r => r.id === 'existing').decision, null)
    assert.equal(runs.find(r => r.id === id).decision?.status, { success: 'approved', manual: 'rejected' }[scenario], scenario)
  }
})

test('basket lab compares a rejected boundary and the verified revision', async t => {
  const { call, release } = await fixture(t)
  const put = release('basket')
  put('omega.json', JSON.stringify({ state: { nodes: { challenge: { content: {
    ok: false, candidate: candidate.replace('>=', '>')
  } } } } }))
  const input = { id: 'basket', subtotal: 3500, weight: 0, member: true, express: false }
  const price = extra => call('/api/basket', { ...input, ...extra })
  assert.deepEqual((await price({})).body, { original: 0, rejected: 5, candidate: 0 })
  assert.deepEqual((await price({ subtotal: 3499 })).body, { original: 5, rejected: 5, candidate: 5 })
  assert.equal((await price({ id: '..' })).status, 400)
  assert.equal((await price({ weight: -1 })).status, 400)
})

test('public draft requires confirmation and an approved non-demo repair', async t => {
  const { call, release } = await fixture(t)
  release('job')
  const id = 'job'
  const confirm = 'Nishannt-X/TNM.ai'
  assert.equal((await call('/api/publish', {id})).status, 400)
  assert.equal((await call('/api/publish', {id, confirm})).status, 409)
  await call('/api/decision', {id,status:'approved'})
  assert.equal((await call('/api/publish', {id, confirm})).status, 409)
  release('real', 'live')
  assert.equal((await call('/api/publish', {id:'real', confirm})).status, 409)
})

test('repository routes inspect and analyze a pinned file, with confirmation for model use', async t => {
  const repo = 'example/project'
  const sha = 'a'.repeat(40)
  const path = 'sample/pricing.js'
  const { call } = await fixture(t, {
    async inspect(name) {
      assert.equal(name, repo)
      return { repo, sha, files: [path] }
    },
    async readSource(name, revision, file) {
      assert.deepEqual([name, revision, file], [repo, sha, path])
      return source
    },
    async proposeRepair(_root, target, original) {
      assert.deepEqual(target, { repo, sha, path, line: 3 })
      assert.equal(original, source)
      return { candidate }
    }
  })
  assert.deepEqual((await call('/api/inspect', { repo })).body, { repo, sha, files: [path] })
  const analysis = await call('/api/analyze', { repo, sha, path })
  assert.equal(analysis.status, 200)
  assert.match(analysis.body.findings[0].text, /return input.express/)
  const request = { repo, sha, path, line: analysis.body.findings[0].line }
  assert.equal((await call('/api/propose', request)).status, 400)
  assert.deepEqual((await call('/api/propose', { ...request, confirm: true })).body, { candidate })
})

test('approved live repair publishes once and returns the saved draft', async t => {
  const repo = 'Nishannt-X/TNM.ai'
  const url = 'https://github.com/Nishannt-X/TNM.ai/pull/37'
  const sha = 'a'.repeat(40)
  let published = 0
  const { call, release, state } = await fixture(t, {
    async inspect(name) {
      assert.equal(name, repo)
      return { sha }
    },
    async draft(input) {
      assert.deepEqual(input, { repo, path: 'sample/pricing.js', source, candidate, sha })
      published++
      return { number: 37, url }
    }
  })
  const id = 'ready'
  release(id, 'live')
  assert.equal((await call('/api/decision', { id, status: 'approved' })).status, 200)
  assert.deepEqual((await call('/api/publish', { id, confirm: repo })).body, { number: 37, url })
  assert.deepEqual((await call('/api/publish', { id, confirm: repo })).body, { url })
  assert.equal((await state()).runs[0].pull, url)
  assert.equal(published, 1)
})

const at = minutes => new Date(Date.UTC(2026, 11, 22, 1, 0) + minutes * 60000).toISOString()
const row = (minutes, role, name, data = {}) => JSON.stringify({ at: at(minutes), role, event: name, data }) + '\n'

function crewFile(extra = {}) {
  return JSON.stringify({
    name: 'night', started: Date.parse(at(0)), deadline: Date.parse(at(360)), ended: null, cycle: 4, mainSha: 'a'.repeat(40),
    lane: { current: 'patrol:audit', since: Date.parse(at(30)) }, patrol: { state: 'auditing', batches: 3, checked: 25200, reason: null, token: 'private' },
    stats: { spanMs: 1800000, maxGapMs: 60000, heartbeats: 30, resumes: 1, downtimeMs: 120000, tirionCalls: 9, inputTokens: 120000, outputTokens: 9000,
      costUsd: 0.41, failovers: 1, failoverKinds: ['rate_limit', 7], patrolBatches: 3, basketsChecked: 25200, mismatches: 0, omegaCheckpoints: 33,
      omegaResumes: 1, errors: [{ at: at(5), role: 'scout', message: 'x'.repeat(500), token: 'private' }, 'bad'], secret: 'private' },
    router: { routes: [{ id: 'tirion-a', parkedUntil: at(400), reason: 'rate_limit', token: 'private' }, { id: 'tirion-b', parkedUntil: null, reason: null }, { id: 5 }],
      usage: { calls: 9, inputTokens: 120000, outputTokens: 9000, costUsd: 0.41, byModel: { 'claude-sonnet': 9, bad: 'x' } } },
    sonar: { total: 3, pending_approval: 1, held: 1, deferred: 1, secret: 'private' }, tests: { total: 1, pending_approval: 1 },
    updated: Date.parse(at(30)), token: 'private', ...extra
  })
}

test('state summarizes night-shift crews from bounded, link-free files', async t => {
  const { root, state } = await fixture(t)
  const dir = join(root, 'night')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'crew.json'), crewFile())
  const issue = { key: 'K1', rule: 'javascript:S5850', severity: 'MAJOR', file: 'src/console.mjs', line: 126, message: 'Group parts', token: 'private' }
  const filler = row(0, 'tirion', 'call', { role: 'repair', prompt: 'private'.repeat(40) }).repeat(1200)
  writeFileSync(join(dir, 'night-shift.jsonl'), filler +
    row(1, 'shift', 'heartbeat', { cycle: 1 }) +
    row(2, 'review', 'request_changes', { issue, risk: 'medium', notes: 'private' }) +
    row(3, 'omega', 'after_superstep', { step: 2 }) +
    row(4, 'omega', 'resume', { next: ['appeal', 9], issue }) +
    row(5, 'tirion', 'failover', { route: 'tirion-a', kind: 'rate_limit', parkedUntil: at(400), stderr: 'private' }) +
    row(6, 'patrol', 'mismatch', { index: 2, witness: { input: { subtotal: 34.99, member: true, token: 'private' }, before: 0, after: 5 } }) +
    row(7, 'intruder', 'call', { token: 'private' }) + row(7, 'tirion', 'bad event!', {}) + row(7, 'tirion', 'call', []) + 'garbage\n' +
    row(8, 'shift', 'heartbeat', { cycle: 2 }) + row(9, 'mutation', 'verified', { file: 'src/a.mjs', killed: 9, total: 12, score: 0.75, step: 'challenge' }))
  writeFileSync(join(dir, 'morning-report.md'), '# Report\n- **ok**\n' + 'é'.repeat(20000))
  writeFileSync(join(dir, 'morning-digest.txt'), 'digest line\n')
  const crews = (await state()).crews
  assert.equal(crews.length, 1)
  const [crew] = crews
  assert.doesNotMatch(JSON.stringify(crew), /private/)
  assert.equal(crew.id, 'night')
  assert.equal(crew.lastHeartbeat, at(8))
  assert.ok(crew.timeline.length <= 60)
  assert.ok(crew.timeline.every(e => e.event !== 'heartbeat' && e.event !== 'after_superstep' && e.role !== 'intruder'))
  assert.deepEqual(crew.timeline.slice(-5).map(e => e.role + '/' + e.event),
    ['review/request_changes', 'omega/resume', 'tirion/failover', 'patrol/mismatch', 'mutation/verified'])
  const [review, resume, failover, mismatch, kill] = crew.timeline.slice(-5)
  assert.deepEqual(review.data, { risk: 'medium', issue: { key: 'K1', rule: 'javascript:S5850', severity: 'MAJOR', file: 'src/console.mjs', line: 126, message: 'Group parts' } })
  assert.deepEqual(resume.data.next, ['appeal'])
  assert.deepEqual(failover.data, { route: 'tirion-a', kind: 'rate_limit', parkedUntil: at(400) })
  assert.deepEqual(mismatch.data, { index: 2, witness: { input: { subtotal: 34.99, member: true }, before: 0, after: 5 } })
  assert.deepEqual(kill.data, { killed: 9, total: 12, score: 0.75, file: 'src/a.mjs' })
  assert.equal(crew.latest.mutation.event, 'verified')
  assert.equal(crew.latest.shift, undefined)
  assert.deepEqual(crew.router.routes, [{ id: 'tirion-a', parkedUntil: at(400), reason: 'rate_limit' }, { id: 'tirion-b', parkedUntil: null, reason: null }])
  assert.deepEqual(crew.router.usage.byModel, [{ model: 'claude-sonnet', calls: 9 }])
  assert.deepEqual(crew.stats.failoverKinds, ['rate_limit'])
  assert.equal(crew.stats.errorCount, 1)
  assert.equal(crew.stats.errors[0].message.length, 160)
  assert.deepEqual(crew.sonar, { total: 3, pending_approval: 1, held: 1, deferred: 1, resolved_upstream: 0, merged: 0 })
  assert.deepEqual(crew.patrol, { state: 'auditing', batches: 3, checked: 25200, reason: null })
  assert.deepEqual(crew.lane, { current: 'patrol:audit', since: Date.parse(at(30)) })
  assert.ok(crew.report.startsWith('# Report\n- **ok**\n'))
  assert.match(crew.report, /Report truncated/)
  assert.ok(Buffer.byteLength(crew.report) < 33 * 1024)
  assert.doesNotMatch(crew.report, /�/)
  assert.equal(crew.digest, 'digest line\n')

  writeFileSync(join(dir, 'crew.json'), crewFile({ name: '../x', mainSha: 'nope', lane: { current: 'bad lane!' }, patrol: { state: 'odd' }, stats: null, router: null, deadline: 'soon' }))
  writeFileSync(join(dir, 'night-shift.jsonl'), row(1, 'shift', 'start', { lanes: ['scout'] }))
  rmSync(join(dir, 'morning-report.md'))
  const [plain] = (await state()).crews
  assert.equal(plain.name, 'night')
  assert.equal(plain.mainSha, null)
  assert.equal(plain.deadline, null)
  assert.equal(plain.lane.current, 'idle')
  assert.equal(plain.patrol.state, 'pending')
  assert.equal(plain.stats.tirionCalls, 0)
  assert.deepEqual(plain.router, { routes: [], usage: { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, byModel: [] } })
  assert.equal(plain.report, null)
  assert.equal(plain.lastHeartbeat, null)
  assert.deepEqual(plain.timeline[0].data, { lanes: ['scout'] })
})

test('crew discovery ignores linked, invalid and oversized crew files', async t => {
  const { root, state } = await fixture(t)
  const real = join(root, 'real')
  mkdirSync(real, { recursive: true })
  writeFileSync(join(real, 'crew.json'), crewFile())
  for (const [name, setup] of [
    ['linked', dir => symlinkSync(join(real, 'crew.json'), join(dir, 'crew.json'))],
    ['nostart', dir => writeFileSync(join(dir, 'crew.json'), JSON.stringify({ name: 'x' }))],
    ['array', dir => writeFileSync(join(dir, 'crew.json'), '[1]')],
    ['huge', dir => writeFileSync(join(dir, 'crew.json'), crewFile({ pad: 'x'.repeat(300 * 1024) }))],
    ['bad.name', dir => writeFileSync(join(dir, 'crew.json'), crewFile())]
  ]) {
    const dir = join(root, name)
    mkdirSync(dir)
    setup(dir)
  }
  symlinkSync(real, join(root, 'alias'))
  symlinkSync(join(real, 'crew.json'), join(real, 'night-shift.jsonl'))
  const crews = (await state()).crews
  assert.deepEqual(crews.map(c => c.id), ['real'])
  assert.deepEqual(crews[0].timeline, [])
})

const testPatch = '--- /dev/null\n+++ b/test/a.night.test.mjs\n@@ -0,0 +1 @@\n+test()\n'
const testItem = (extra = {}) => ({
  key: 'tests:src/a.mjs:0123456789ab', kind: 'tests', file: 'src/a.mjs', testFile: 'a.night.test.mjs', status: 'pending_approval',
  createdAt: at(10), testSource: 'private', patch: testPatch, patchFile: 'drafts/a.patch', coverageBefore: { pct: 77.4 },
  verification: { ok: true, stage: 'mutation', killed: 10, total: 12, score: 0.83, output: 'private',
    survivors: Array.from({ length: 20 }, (_, i) => ({ line: i, from: '1', to: '2', token: 'private' })) }, ...extra
})

test('queue projects mutation-proven test drafts and reviewed Sonar drafts', async t => {
  const { root, state } = await fixture(t)
  const dir = join(root, 'night')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'tests-queue.json'), JSON.stringify([
    testItem(),
    testItem({ key: 'tests:src/b.mjs:0123456789ab', file: 'src/b.mjs', status: 'weird', createdAt: at(1), verification: null, patch: 'x'.repeat(70000) }),
    testItem({ key: 'tests:../etc:0123456789ab' }), testItem({ kind: 'sonar' }), testItem({ file: 7 }), null
  ]))
  writeFileSync(join(dir, 'queue.json'), JSON.stringify([
    { key: 'S1', issue: { rule: 'javascript:S1', file: 'src/x.mjs', line: 3, message: 'm' }, status: 'deferred', attempts: 2, retryAfter: at(90),
      createdAt: at(5), review: { verdict: 'request_changes', risk: 'high', notes: 'n'.repeat(400), token: 'private' }, verification: { ok: true, stage: 'review' }, patch: 'p' },
    { key: 'S2', issue: { rule: 'javascript:S2' }, status: 'resolved_upstream', createdAt: at(4), review: 'bad' },
    { key: 'tests:src/a.mjs:0123456789ab', kind: 'tests', file: 'src/a.mjs', testFile: 't', issue: { rule: 'r' } }
  ]))
  const { queue } = await state()
  assert.doesNotMatch(JSON.stringify(queue), /private/)
  assert.deepEqual(queue.map(q => q.key), ['tests:src/a.mjs:0123456789ab', 'S1', 'S2', 'tests:src/b.mjs:0123456789ab'])
  const [tests, deferred, resolved, odd] = queue
  assert.equal(tests.kind, 'tests')
  assert.equal(tests.file, 'src/a.mjs')
  assert.equal(tests.testFile, 'a.night.test.mjs')
  assert.equal(tests.coverage, 77.4)
  assert.equal(tests.patch, testPatch)
  assert.deepEqual({ ...tests.verification, survivors: tests.verification.survivors.length }, { ok: true, stage: 'mutation', killed: 10, total: 12, score: 0.83, survivors: 12 })
  assert.deepEqual(tests.verification.survivors[0], { line: 0, from: '1', to: '2' })
  assert.equal(tests.issue, undefined)
  assert.deepEqual([odd.status, odd.patch, odd.verification.stage, odd.coverage], ['held', '', 'pending', 77.4])
  assert.equal(deferred.kind, 'sonar')
  assert.equal(deferred.status, 'deferred')
  assert.equal(deferred.attempts, 2)
  assert.equal(deferred.retryAfter, at(90))
  assert.equal(deferred.review.verdict, 'request_changes')
  assert.equal(deferred.review.notes.length, 300)
  assert.equal(resolved.status, 'resolved_upstream')
  assert.equal(resolved.review, null)
})

test('queue decisions cover test drafts with hashed receipts bound to the patch', async t => {
  const { root, state, call } = await fixture(t)
  const dir = join(root, 'night')
  mkdirSync(dir, { recursive: true })
  const key = 'tests:src/a.mjs:0123456789ab'
  const held = 'tests:src/c.mjs:0123456789ab'
  const write = (patch = testPatch) => writeFileSync(join(dir, 'tests-queue.json'), JSON.stringify([testItem({ patch }), testItem({ key: held, file: 'src/c.mjs', status: 'held' })]))
  write()
  writeFileSync(join(dir, 'queue.json'), JSON.stringify([{ key: 'S1', issue: { rule: 'r' }, status: 'held', createdAt: at(1) },
    { key: 'S2', issue: { rule: 'r' }, status: 'pending_approval', createdAt: at(2), patch: 'p' }]))
  const decide = (body) => call('/api/queue/decision', body)
  for (const bad of ['tests:../x.mjs:0123456789ab', 'tests:/etc/x:0123456789ab', 'tests:src//a:0123456789ab', 'tests:src/a.mjs:0123', 'tests:a b:0123456789ab', 'tests:src/./a:0123456789ab', 7]) {
    assert.equal((await decide({ runId: 'night', key: bad, status: 'approved' })).status, 400, String(bad))
  }
  assert.equal((await decide({ runId: '../night', key, status: 'approved' })).status, 400)
  assert.equal((await decide({ runId: 'night', key, status: 'maybe' })).status, 400)
  assert.equal((await decide({ runId: 'night', key: 'tests:src/z.mjs:0123456789ab', status: 'approved' })).status, 404)
  assert.equal((await decide({ runId: 'night', key: held, status: 'approved' })).status, 409)
  assert.equal((await decide({ runId: 'night', key: 'S1', status: 'approved' })).status, 409)
  assert.equal((await decide({ runId: 'night', key: held, status: 'rejected' })).status, 200)
  const approved = await decide({ runId: 'night', key, status: 'approved' })
  assert.equal(approved.status, 200)
  assert.equal(approved.body.status, 'approved')
  assert.equal((await decide({ runId: 'night', key: 'S2', status: 'approved' })).status, 200)
  const receipt = join(root, `.tests-${createHash('sha256').update('night\n' + key).digest('hex')}.json`)
  assert.equal(JSON.parse(readFileSync(receipt, 'utf8')).binding, createHash('sha256').update(testPatch).digest('hex'))
  assert.ok(lstatSync(join(root, '.queue-night-S2.json')).isFile())
  const decisions = () => state().then(s => Object.fromEntries(s.queue.map(q => [q.key, q.decision?.status ?? null])))
  assert.deepEqual(await decisions(), { [key]: 'approved', [held]: 'rejected', S1: null, S2: 'approved' })
  writeFileSync(join(root, '.queue-night-S1.json'), JSON.stringify({ status: 'rejected', at: at(3) }))
  write(testPatch + '+more()\n')
  assert.deepEqual(await decisions(), { [key]: null, [held]: 'rejected', S1: 'rejected', S2: 'approved' })
  assert.equal(readFileSync(join(root, '../sample/pricing.js'), 'utf8'), source)
})

test('test keys follow the Mutation Hunter format', () => {
  assert.ok(testKey('tests:src/ui/app.js:0123456789ab'))
  for (const bad of ['tests:src/a.mjs:0123456789AB', 'test:src/a.mjs:0123456789ab', 'tests::0123456789ab', 'tests:src/../a:0123456789ab', null]) assert.equal(testKey(bad), false)
})
