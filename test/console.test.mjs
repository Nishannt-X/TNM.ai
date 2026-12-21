import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { join, resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { createConsole } from '../src/console.mjs'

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
  assert.deepEqual(response.body, { runs: [], contract: null, queue: [] })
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
