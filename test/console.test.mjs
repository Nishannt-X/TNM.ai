import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
        accept({ status: res.statusCode, headers: res.headers, body: String(res.headers['content-type']).includes('json') ? JSON.parse(text) : null, text })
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
  assert.deepEqual(response.body, { runs: [], contract: null, queue: [], crews: [], nightContracts: [] })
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
    ['huge', dir => writeFileSync(join(dir, 'crew.json'), crewFile({ pad: 'x'.repeat(1100 * 1024) }))],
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

// ---------- Night crew, version 2 ----------

const wild = 'w'.repeat(2000)
function nightFile(extra = {}) {
  return JSON.stringify({
    version: 2, name: 'Corner Shop night', target: 'Corner Shop', started: Date.parse(at(0)), deadline: Date.parse(at(360)), ended: null, updated: Date.parse(at(30)), cycle: 2,
    branch: 'night/corner-shop', pr: { number: 7, url: 'https://github.com/Nishannt-X/TNM.ai/pull/7', token: 'private' }, headSha: 'a'.repeat(40),
    active: [{ jobId: 'J003', agent: 'fixer', title: 'Make 3 failing tests pass in refunds.mjs', step: 'fix', since: Date.parse(at(20)), token: 'private', waiting: 'reviewer', trail: [{ agent: 'scout', at: 'plan', outcome: 'done', note: wild, start: 1, end: 2, token: 'private' }, { agent: 'intruder' }, 'bad'] }, 'bad'],
    agents: [{ id: 'scout', name: 'Scout', does: 'Finds the work', status: 'idle', doing: null, accepted: 4, held: 0, tried: 4, metric: '4 jobs planned', token: 'private' },
      { id: 'fixer', name: wild, does: wild, status: 'working', doing: 'refunds', accepted: 1, held: 1, tried: 2, metric: '1 fix accepted' },
      { id: 'fixer', name: 'duplicate' }, { id: 'intruder', name: 'x' }, 'bad'],
    before: { tests: 10, coverage: 61.5, mutationScore: 0.4, sonarIssues: 9, gate: 'ERROR', features: 0, modules: 3, token: 'private' },
    now: { tests: 'many', coverage: 70, mutationScore: null, sonarIssues: 4, gate: 'OK', features: 2 },
    jobs: [{ id: 'J001', kind: 'feature', agent: 'builder', title: 'Refund requests', status: 'accepted', proof: 'ok', summary: 's', reason: null, rounds: 2, commit: 'b'.repeat(40), startedAt: 1, endedAt: 2, review: { verdict: 'approve', risk: 'low', notes: wild, token: 'private' }, secret: 'private' },
      { id: 'J002', agent: 'nobody', title: wild, status: 'held', reason: wild, commit: 'not a sha' }, { id: '../J3' }, 'bad', null],
    bugs: [{ id: 'B1', title: 'Rounding', module: 'shop/refunds.mjs', status: 'fixed', expected: '1.00', actual: '0.99', foundBy: 'hunter', commit: 'c'.repeat(7),
      items: [{ title: 'Half cent', expected: '1.00', actual: '0.99', token: 'private' }, 'bad'] }, { id: 'B2', status: 'weird' }, { id: 'B3', status: 'noticed', items: 'no' }],
    stats: { tirionCalls: 30, inputTokens: 5, outputTokens: 6, costUsd: 1.5, waits: 1, waitedMin: 12, restarts: 1, omegaCheckpoints: 20, omegaResumes: 2, heartbeats: 99, secret: 'private' },
    router: { token: 'private' }, token: 'private', ...extra
  })
}

test('the story of a run is served from its own log, and only for runs that exist', async t => {
  const { root, call } = await fixture(t)
  const dir = join(root, 'night2')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'crew.json'), nightFile())
  writeFileSync(join(dir, 'night-shift.jsonl'), row(0, 'shift', 'start', {}) + 'garbage\n' + row(1, 'scout', 'planned', { job: 'J001', title: 'Refunds', agent: 'builder', token: 'private' }) + row(2, 'builder', 'make', { job: 'J001' }) + row(3, 'builder', 'make_done', { job: 'J001', outcome: 'done', notes: 'n' }))
  const response = await call('/api/story?run=night2')
  const { text } = response
  assert.equal(response.status, 200)
  assert.doesNotMatch(text, /private/)
  assert.deepEqual(JSON.parse(text).moments.map(moment => [moment.kind, moment.agent, moment.at]), [['shift', null, ''], ['stop', 'scout', 'plan'], ['stop', 'builder', 'make']])
  for (const [query, status] of [['run=../x', 400], ['', 400], ['run=night2&run=b', 400], ['run=nothing', 404]]) assert.equal((await call('/api/story?' + query)).status, status)
})

test('state sanitizes night crews of version 2 through an allow-list', async t => {
  const { root, state } = await fixture(t)
  const dir = join(root, 'night2')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'crew.json'), nightFile())
  writeFileSync(join(dir, 'night-shift.jsonl'),
    row(0, 'shift', 'start', { hours: 6, token: 'private' }) + row(1, 'shift', 'heartbeat', {}) + row(2, 'omega', 'after_superstep', {}) +
    row(3, 'scout', 'planned', { job: { id: 'J003', kind: 'bugfix', agent: 'fixer', title: 'Fix', token: 'private' } }) +
    row(4, 'bus', 'published', { type: 'bug.proved', bug: { id: 'B1', title: 'Rounding', expected: '1', actual: '2', token: 'private' } }) +
    row(5, 'bus', 'published', { type: 'bug.noticed', bug: 'a string bug', job: 'J1' }) +
    row(6, 'intruder', 'call', {}) + row(7, 'work2', 'x', {}) + row(8, 'sentinel', 'measured', { tests: 12, coverage: 70.5, until: 'not a date', parkedUntil: at(9), prompt: 'private' }) +
    row(9, 'fixer', 'work2', { files: 3, lines: 40, ok: true, title: wild }) + 'garbage\n' + row(40, 'shift', 'heartbeat', {}))
  writeFileSync(join(dir, 'morning-report.md'), '# Report\n')
  writeFileSync(join(dir, 'morning-digest.txt'), 'digest\n')
  const [crew] = (await state()).crews
  assert.doesNotMatch(JSON.stringify(crew), /private/)
  assert.equal(crew.version, 2)
  assert.equal(crew.id, 'night2')
  assert.equal(crew.name, 'Corner Shop night')
  assert.equal(crew.target, 'Corner Shop')
  assert.deepEqual(crew.pr, { number: 7, url: 'https://github.com/Nishannt-X/TNM.ai/pull/7' })
  assert.equal(crew.headSha, 'a'.repeat(40))
  assert.deepEqual(crew.active, [{ jobId: 'J003', agent: 'fixer', title: 'Make 3 failing tests pass in refunds.mjs', step: 'fix', since: Date.parse(at(20)), waiting: 'reviewer', trail: [{ agent: 'scout', at: 'plan', outcome: 'done', note: 'w'.repeat(239) + '…', start: 1, end: 2 }] }])
  assert.deepEqual(crew.agents.map(a => a.id), ['scout', 'fixer'])
  assert.equal(crew.agents[1].name.length, 40)
  assert.equal(crew.agents[1].does.length, 120)
  assert.equal(crew.agents[1].status, 'working')
  assert.deepEqual(crew.before, { tests: 10, coverage: 61.5, mutationScore: 0.4, sonarIssues: 9, features: 0, modules: 3, gate: 'ERROR' })
  assert.deepEqual(crew.now, { tests: null, coverage: 70, mutationScore: null, sonarIssues: 4, features: 2, modules: null, gate: 'OK' })
  assert.equal(crew.jobs.length, 2)
  assert.deepEqual(crew.jobs[0].review, { verdict: 'approve', risk: 'low', notes: crew.jobs[0].review.notes })
  assert.equal(crew.jobs[0].review.notes.length, 300)
  assert.equal(crew.jobs[0].commit, 'b'.repeat(40))
  assert.equal(crew.jobs[1].agent, null)
  assert.equal(crew.jobs[1].title.length, 120)
  assert.equal(crew.jobs[1].reason.length, 240)
  assert.equal(crew.jobs[1].commit, null)
  assert.deepEqual(crew.bugs.map(b => b.id), ['B1', 'B3'])
  assert.deepEqual(crew.bugs[0].items, [{ title: 'Half cent', expected: '1.00', actual: '0.99' }])
  assert.equal(crew.bugs[0].foundBy, 'hunter')
  assert.deepEqual(crew.bugs[1].items, [])
  assert.equal(crew.stats.tirionCalls, 30)
  assert.equal(crew.stats.waitedMin, 12)
  assert.equal(crew.stats.secret, undefined)
  assert.equal(crew.router, undefined)
  assert.equal(crew.lastHeartbeat, at(40))
  assert.equal(crew.silenceMs, 31 * 60000)
  assert.deepEqual(crew.timeline.map(e => e.role + '/' + e.event), ['shift/start', 'scout/planned', 'bus/published', 'bus/published', 'sentinel/measured', 'fixer/work2'])
  assert.deepEqual(crew.timeline[0].data, { hours: 6 })
  assert.deepEqual(crew.timeline[1].data, { job: { id: 'J003', kind: 'bugfix', agent: 'fixer', title: 'Fix' } })
  assert.deepEqual(crew.timeline[2].data, { type: 'bug.proved', bug: { id: 'B1', title: 'Rounding', expected: '1', actual: '2' } })
  assert.deepEqual(crew.timeline[3].data, { type: 'bug.noticed', bug: 'a string bug', job: 'J1' })
  assert.deepEqual(crew.timeline[4].data, { tests: 12, coverage: 70.5, parkedUntil: at(9) })
  assert.equal(crew.timeline[5].data.title.length, 120)
  assert.equal(crew.report, '# Report\n')
  assert.equal(crew.digest, 'digest\n')
})

test('night crew caps jobs and bugs, keeps the newest, filters links and stays compact', async t => {
  const { root, state } = await fixture(t)
  const dir = join(root, 'big')
  mkdirSync(dir, { recursive: true })
  const jobs = Array.from({ length: 200 }, (_, i) => ({ id: 'J' + i, agent: 'builder', status: 'accepted', title: 'job ' + i }))
  const bugs = Array.from({ length: 90 }, (_, i) => ({ id: 'B' + i, status: 'found', title: 'bug ' + i, items: Array.from({ length: 20 }, () => ({ title: 't' })) }))
  writeFileSync(join(dir, 'crew.json'), nightFile({ jobs, bugs, agents: 'no', active: 'no', pr: { number: 1, url: 'https://evil.example/github.com/pull/1' }, name: '', stats: null }))
  const [crew] = (await state()).crews
  assert.equal(crew.jobs.length, 120)
  assert.equal(crew.jobs[0].id, 'J80')
  assert.equal(crew.jobs.at(-1).id, 'J199')
  assert.equal(crew.bugs.length, 60)
  assert.equal(crew.bugs[0].id, 'B30')
  assert.ok(crew.bugs.every(b => b.items.length === 6))
  assert.equal(crew.pr, null)
  assert.deepEqual(crew.active, [])
  assert.deepEqual(crew.agents, [])
  assert.equal(crew.name, 'big')
  assert.equal(crew.stats.heartbeats, 0)
  assert.equal(crew.silenceMs, null)
  assert.equal(crew.lastHeartbeat, null)
  assert.deepEqual(crew.timeline, [])
  assert.ok(JSON.stringify(crew).length < 64 * 1024)
  for (const url of ['http://github.com/a/b', 'https://github.com/', 'https://github.com/a/../b', 'https://github.com/a b/c', 'https://github.com/a/b?x=1', 'https://github.com.evil.example/a']) {
    writeFileSync(join(dir, 'crew.json'), nightFile({ pr: { number: 2, url } }))
    assert.equal((await state()).crews[0].pr, null, url)
  }
  writeFileSync(join(dir, 'crew.json'), nightFile({ pr: { url: 'https://github.com/a/b/pull/3' }, version: 2 }))
  assert.deepEqual((await state()).crews[0].pr, { number: null, url: 'https://github.com/a/b/pull/3' })
})

test('night crews accept crew.json up to 1 MiB and reject larger or linked files', async t => {
  const { root, state } = await fixture(t)
  const dir = join(root, 'night')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'crew.json'), nightFile({ pad: 'x'.repeat(900 * 1024) }))
  assert.equal((await state()).crews.length, 1)
  writeFileSync(join(dir, 'crew.json'), nightFile({ pad: 'x'.repeat(1100 * 1024) }))
  assert.equal((await state()).crews.length, 0)
})

test('version 1 crews are unchanged and carry no version', async t => {
  const { root, state } = await fixture(t)
  mkdirSync(join(root, 'old'), { recursive: true })
  writeFileSync(join(root, 'old', 'crew.json'), crewFile({ version: 1 }))
  const [crew] = (await state()).crews
  assert.equal(crew.version, undefined)
  assert.equal(crew.router.usage.calls, 9)
})

test('/api/patch returns an accepted patch only for safe ids, plain files and the size cap', async t => {
  const { root, call } = await fixture(t)
  const jobDir = join(root, 'night', 'jobs', 'J001')
  mkdirSync(jobDir, { recursive: true })
  writeFileSync(join(jobDir, 'accepted.patch'), 'diff --git a/shop/a.mjs b/shop/a.mjs\n+x\n')
  const ok = await call('/api/patch?run=night&job=J001')
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.body, { patch: 'diff --git a/shop/a.mjs b/shop/a.mjs\n+x\n' })
  assert.equal(ok.headers['cache-control'], 'no-store')
  for (const path of ['/api/patch?run=..&job=J001', '/api/patch?run=night&job=..%2F..', '/api/patch?run=night', '/api/patch?job=J001', '/api/patch?run=&job=J001',
    '/api/patch?run=night&run=night&job=J001', '/api/patch?run=night&job=J001&job=J001', '/api/patch?run=a%2Fb&job=J001', `/api/patch?run=${'x'.repeat(81)}&job=J001`]) {
    const bad = await call(path)
    assert.equal(bad.status, 400, path)
    assert.equal(bad.body.error, 'Invalid run or job')
  }
  assert.equal((await call('/api/patch?run=night&job=J404')).status, 404)
  assert.equal((await call('/api/patch?run=nothing&job=J001')).status, 404)
  assert.equal((await call('/api/patch')).status, 404)
  assert.equal((await call('/api/patch?run=night&job=J001', undefined, { host: 'localhost' })).status, 403)
  // links: the patch file, the job folder, the jobs folder and the run folder must all be real
  const other = join(root, 'other')
  mkdirSync(join(other, 'jobs', 'J002'), { recursive: true })
  writeFileSync(join(other, 'jobs', 'J002', 'real.patch'), 'secret')
  symlinkSync(join(other, 'jobs', 'J002', 'real.patch'), join(other, 'jobs', 'J002', 'accepted.patch'))
  assert.equal((await call('/api/patch?run=other&job=J002')).status, 404)
  symlinkSync(jobDir, join(root, 'night', 'jobs', 'J009'))
  assert.equal((await call('/api/patch?run=night&job=J009')).status, 404)
  mkdirSync(join(root, 'third'), { recursive: true })
  symlinkSync(join(root, 'night', 'jobs'), join(root, 'third', 'jobs'))
  assert.equal((await call('/api/patch?run=third&job=J001')).status, 404)
  symlinkSync(join(root, 'night'), join(root, 'alias'))
  assert.equal((await call('/api/patch?run=alias&job=J001')).status, 404)
  // size cap: 256 KiB passes, one byte more is refused; invalid UTF-8 and folders are refused
  writeFileSync(join(jobDir, 'accepted.patch'), 'p'.repeat(256 * 1024))
  assert.equal((await call('/api/patch?run=night&job=J001')).body.patch.length, 256 * 1024)
  writeFileSync(join(jobDir, 'accepted.patch'), 'p'.repeat(256 * 1024 + 1))
  assert.equal((await call('/api/patch?run=night&job=J001')).status, 404)
  writeFileSync(join(jobDir, 'accepted.patch'), Buffer.from([0xff, 0xfe, 0x41]))
  assert.equal((await call('/api/patch?run=night&job=J001')).status, 404)
  rmSync(join(jobDir, 'accepted.patch'))
  mkdirSync(join(jobDir, 'accepted.patch'))
  assert.equal((await call('/api/patch?run=night&job=J001')).status, 404)
})

test('POST to /api/patch is refused and the night UI modules are served as JavaScript', async t => {
  const { call, root } = await fixture(t)
  assert.equal((await call('/api/patch?run=a&job=b', {})).status, 404)
  const cwd = resolve(root, '..')
  mkdirSync(join(cwd, 'src', 'ui'), { recursive: true })
  for (const name of ['night-format.js', 'night-view.js']) writeFileSync(join(cwd, 'src', 'ui', name), '// ' + name + '\n')
  for (const name of ['night-format.js', 'night-view.js']) {
    const asset = await call('/' + name)
    assert.equal(asset.status, 200)
    assert.match(asset.headers['content-type'], /^text\/javascript/)
    assert.equal(asset.text, '// ' + name + '\n')
  }
})

// ---------- Night rules: the Contract Keeper, sanitized contracts and the decision route ----------

const rule = (id, extra = {}) => ({
  id, status: 'proposed', title: 'Rule ' + id, rule: 'Refunds are rounded once.', why: 'A cent was lost.', module: 'shop/refunds.mjs', testFile: 'test/shop-contract-a.test.mjs',
  testSource: 'private test source', memoryId: 'private-memory', proof: 'Fails on old code.', run: 'night2', jobId: 'J013', bugId: 'B1', commits: {}, proposedAt: at(5), decidedAt: null, note: null,
  ...extra
})

function registry(root, list, decisions = undefined) {
  const dir = join(root, '.contracts')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'contracts.json'), JSON.stringify(list))
  if (decisions) writeFileSync(join(dir, 'decisions.json'), JSON.stringify(decisions))
  return dir
}

function nightRun(root, name = 'night2', extra = {}) {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'crew.json'), nightFile(extra))
  return dir
}

test('the Contract Keeper is an allowed agent and its events keep their typed data', async t => {
  const { root, state } = await fixture(t)
  const dir = nightRun(root, 'night2', { agents: [{ id: 'keeper', name: 'Contract Keeper', status: 'waiting', metric: '1 rule drafted', doing: 'x' }, { id: 'keeper', name: 'again' }], jobs: [{ id: 'J013', kind: 'contract', agent: 'keeper', status: 'accepted', title: 'Rule', commit: null }] })
  writeFileSync(join(dir, 'night-shift.jsonl'),
    row(1, 'bus', 'published', { type: 'contract.proposed', title: 'Refunds round once', summary: 'Needs your approval', token: 'private' }) +
    row(2, 'keeper', 'approved', { title: 'Refunds round once' }) + row(3, 'keeper', 'rejected', { title: 'Other', token: 'private' }) + row(4, 'keeper', 'enforced', { title: 'Refunds round once' }) +
    row(5, 'keeper', 'work1', { files: 1, title: 'Rule' }) + row(6, 'scout', 'sonar_scan', { issues: 4, gate: 'ERROR', prompt: 'private' }) +
    row(7, 'shift', 'waiting', { kind: 'rate_limit', until: at(30), reason: 'busy' }) + row(8, 'release', 'accepted', { title: 'Refund requests', job: 'J001' }))
  const [crew] = (await state()).crews
  assert.doesNotMatch(JSON.stringify(crew), /private/)
  assert.deepEqual(crew.agents.map(a => [a.id, a.status, a.metric]), [['keeper', 'waiting', '1 rule drafted']])
  assert.equal(crew.jobs[0].agent, 'keeper')
  assert.equal(crew.jobs[0].kind, 'contract')
  assert.deepEqual(crew.timeline.map(e => e.role + '/' + e.event), ['bus/published', 'keeper/approved', 'keeper/rejected', 'keeper/enforced', 'keeper/work1', 'scout/sonar_scan', 'shift/waiting', 'release/accepted'])
  assert.deepEqual(crew.timeline[0].data, { type: 'contract.proposed', title: 'Refunds round once', summary: 'Needs your approval' })
  assert.deepEqual(crew.timeline[1].data, { title: 'Refunds round once' })
  assert.deepEqual(crew.timeline[4].data, { files: 1, title: 'Rule' })
  assert.deepEqual(crew.timeline[5].data, { issues: 4, gate: 'ERROR' })
  assert.deepEqual(crew.timeline[6].data, { kind: 'rate_limit', until: at(30), reason: 'busy' })
  assert.deepEqual(crew.timeline[7].data, { title: 'Refund requests', job: 'J001' })
})

test('contracts are sanitized, capped at 40, and fresh decisions show before the supervisor syncs', async t => {
  const { root, state } = await fixture(t)
  const sha = 'a'.repeat(40)
  nightRun(root, 'night2', {
    contracts: [rule('C1'), rule('C2', { status: 'approved', commits: { night2: sha, '../x': sha, bad: 'zzz', night3: 'b'.repeat(7) }, decidedAt: at(9) }),
      { id: '../C3', status: 'proposed' }, 'bad', null, rule('C4', { status: 'weird' }), rule('C5', { title: wild, rule: wild, why: wild, note: wild, proof: wild, module: wild, testFile: wild, bugId: wild, token: 'private' }),
      rule('C6', { run: '../x', jobId: 'bad id', proposedAt: 'not a date', commits: 'no' })]
  })
  registry(root, [rule('C1'), rule('C2', { status: 'approved' }), rule('C5')], { C1: { status: 'approved', at: at(40) }, C5: { status: 'maybe', at: at(41) } })
  const body = await state()
  const [crew] = body.crews
  assert.doesNotMatch(JSON.stringify(body), /private/)
  assert.deepEqual(crew.contracts.map(c => [c.id, c.status]), [['C1', 'approved'], ['C2', 'approved'], ['C5', 'proposed'], ['C6', 'proposed']])
  assert.equal(crew.contracts[0].decidedAt, at(40))
  assert.deepEqual(crew.contracts[1].commits, { night2: sha, night3: 'b'.repeat(7) })
  assert.equal(crew.contracts[1].decidedAt, at(9))
  assert.deepEqual(Object.keys(crew.contracts[0]).sort(), ['bugId', 'commits', 'decidedAt', 'id', 'jobId', 'module', 'note', 'proof', 'proposedAt', 'rule', 'run', 'status', 'testFile', 'title', 'why'])
  const big = crew.contracts[2]
  assert.deepEqual([big.title.length, big.rule.length, big.why.length, big.note.length, big.proof.length, big.module.length, big.testFile.length, big.bugId.length], [120, 400, 400, 300, 200, 80, 200, 40])
  assert.deepEqual([crew.contracts[3].run, crew.contracts[3].jobId, crew.contracts[3].proposedAt, crew.contracts[3].commits], [null, null, null, {}])
  // the same rules across every night, with the decisions applied
  assert.deepEqual(body.nightContracts.map(c => [c.id, c.status, c.decidedAt]), [['C1', 'approved', at(40)], ['C2', 'approved', null], ['C5', 'proposed', null]])
  assert.equal(body.nightContracts[0].testSource, undefined)
  assert.equal(body.nightContracts[0].memoryId, undefined)

  const many = Array.from({ length: 55 }, (_, i) => rule('R' + i))
  nightRun(root, 'night2', { contracts: many })
  registry(root, many)
  const capped = await state()
  assert.equal(capped.crews[0].contracts.length, 40)
  assert.equal(capped.crews[0].contracts[0].id, 'R15')
  assert.equal(capped.nightContracts.length, 40)
  assert.equal(capped.nightContracts.at(-1).id, 'R54')
  nightRun(root, 'night2', { contracts: 'no' })
  assert.deepEqual((await state()).crews[0].contracts, [])
})

test('the registry is optional, must be a plain folder and never breaks the state', async t => {
  const { root, state } = await fixture(t)
  nightRun(root, 'night2', { contracts: [rule('C1')] })
  assert.deepEqual((await state()).nightContracts, [])
  assert.equal((await state()).crews[0].contracts[0].status, 'proposed')
  const dir = registry(root, [rule('C1')])
  writeFileSync(join(dir, 'decisions.json'), 'null')
  assert.deepEqual((await state()).nightContracts, [])
  writeFileSync(join(dir, 'decisions.json'), '{')
  assert.equal((await state()).nightContracts.length, 1)
  writeFileSync(join(dir, 'contracts.json'), '{"not":"a list"}')
  assert.deepEqual((await state()).nightContracts, [])
  rmSync(dir, { recursive: true })
  const real = join(root, 'real')
  mkdirSync(real)
  writeFileSync(join(real, 'contracts.json'), JSON.stringify([rule('C1')]))
  symlinkSync(real, dir)
  assert.deepEqual((await state()).nightContracts, [])
  assert.equal((await state()).crews[0].contracts[0].status, 'proposed')
})

test('POST /api/night/contract decides a waiting rule once, with the same protections as the other routes', async t => {
  const { root, call, state } = await fixture(t)
  const send = (body, headers) => call('/api/night/contract', body, headers)
  assert.equal((await send({ id: 'C1', status: 'approved' })).status, 404)
  const dir = registry(root, [rule('C1'), rule('C2'), rule('C3', { status: 'approved' }), rule('C4', { status: 'rejected' })])
  for (const body of [{}, { id: 'C1' }, { status: 'approved' }, { id: 'C1', status: 'maybe' }, { id: 'C1', status: 'proposed' }, { id: '../C1', status: 'approved' }, { id: 7, status: 'approved' },
    { id: 'C1', status: 'approved', extra: 1 }, { id: '', status: 'approved' }, { id: 'x'.repeat(81), status: 'approved' }, { id: 'C1', status: ['approved'] }]) {
    assert.equal((await send(body)).status, 400, JSON.stringify(body))
  }
  assert.equal((await send({ id: 'C9', status: 'approved' })).status, 404)
  assert.equal((await send({ id: 'C3', status: 'rejected' })).status, 409)
  assert.equal((await send({ id: 'C4', status: 'approved' })).body.error, 'This rule was already rejected')
  const ok = await send({ id: 'C1', status: 'approved' })
  assert.deepEqual([ok.status, ok.body], [200, { id: 'C1', status: 'approved' }])
  assert.equal(ok.headers['cache-control'], 'no-store')
  assert.equal(JSON.parse(readFileSync(join(dir, 'decisions.json'), 'utf8')).C1.status, 'approved')
  // the click shows at once
  assert.deepEqual((await state()).nightContracts.map(c => [c.id, c.status]), [['C1', 'approved'], ['C2', 'proposed'], ['C3', 'approved'], ['C4', 'rejected']])
  assert.equal((await send({ id: 'C1', status: 'rejected' })).status, 409)
  assert.equal((await send({ id: 'C1', status: 'approved' })).body.error, 'This rule was already approved')
  assert.deepEqual((await send({ id: 'C2', status: 'rejected' })).body, { id: 'C2', status: 'rejected' })
  // the usual boundaries: host, origin, content type, method, size, JSON
  assert.equal((await send({ id: 'C2', status: 'approved' }, { host: 'localhost' })).status, 403)
  assert.equal((await send({ id: 'C2', status: 'approved' }, { origin: 'http://evil.example' })).status, 403)
  assert.equal((await send({ id: 'C2', status: 'approved' }, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await send('not json')).status, 400)
  assert.equal((await send([])).status, 400)
  assert.equal((await send({ id: 'C2', status: 'approved', pad: 'x'.repeat(5000) })).status, 413)
  assert.equal((await call('/api/night/contract')).status, 404)
  // a decision file that cannot be written leaves the rule waiting
  const jam = registry(root, [rule('C7')])
  rmSync(join(jam, 'decisions.json'))
  mkdirSync(join(jam, 'decisions.json'))
  const jammed = await send({ id: 'C7', status: 'approved' })
  assert.deepEqual([jammed.status, jammed.body.error], [409, 'The rule could not be decided'])
  // a linked folder is not a registry
  rmSync(jam, { recursive: true })
  const real = join(root, 'real')
  mkdirSync(real)
  writeFileSync(join(real, 'contracts.json'), JSON.stringify([rule('C8')]))
  symlinkSync(real, jam)
  assert.equal((await send({ id: 'C8', status: 'approved' })).status, 404)
})

test('every module the page imports is served', async t => {
  const { call, root } = await fixture(t)
  cpSync('src/ui', resolve(root, '../src/ui'), { recursive: true })
  const seen = new Set()
  const queue = ['app.js']
  while (queue.length) {
    const name = queue.pop()
    if (seen.has(name)) continue
    seen.add(name)
    const response = await call('/' + name).catch(error => ({ status: 'unreadable: ' + error.message, text: '' }))
    assert.equal(response.status, 200, name + ' is imported by the page but not served')
    for (const match of response.text.matchAll(/from '\.\/([\w-]+\.js)'/g)) queue.push(match[1])
  }
  assert.ok(seen.size > 6)
})
