import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { hasNestedTernary, prove, quote } from './proof.mjs'

import { getSource, inspectRepo, openDraft } from './github.mjs'
import { connections, projectRepo } from './connections.mjs'
import { analyze, propose } from './repository.mjs'

const project = resolve(import.meta.dirname, '..')
const modes = ['demo', 'live', 'patrol']
const runModes = [...modes, 'night', 'triage']
const hours = [1, 6, 12]
const statuses = ['approved', 'rejected']
const safeKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value)
const assets = new Map([
  ['/', ['index.html', 'text/html']], ['/app.js', ['app.js', 'text/javascript']],
  ['/tool-status.js', ['tool-status.js', 'text/javascript']],
  ['/sky.js', ['sky.js', 'text/javascript']], ['/style.css', ['style.css', 'text/css']]
])
const stat = path => lstatSync(path, { throwIfNoEntry: false })
const directory = path => stat(path)?.isDirectory()
const validId = id => typeof id === 'string' && /^[\w-]{1,80}$/.test(id)

function requireThat(ok, status, message) {
  if (!ok) throw Object.assign(new Error(message), { status })
}

function read(path, limit = 1024 * 1024) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = fstatSync(fd)
    if (!info.isFile() || info.size > limit) return null
    const bytes = Buffer.alloc(info.size)
    let offset = 0
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null)
      if (!n) return null
      offset += n
    }
    return new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function parse(text) {
  try { return JSON.parse(text) } catch { return null }
}

function save(path, value) {
  const temp = path + '.' + randomUUID()
  writeFileSync(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
  renameSync(temp, path)
}

// Only publish workflow telemetry, not arbitrary log fields or worker errors.
function telemetry(data) {
  const out = {}
  for (const key of ['step', 'checked', 'index', 'total', 'batches', 'elapsedMs', 'activeMs', 'started',
    'updated', 'lastStart', 'lastUpdate', 'resumed', 'processed', 'next']) {
    if (Number.isFinite(data[key])) out[key] = data[key]
  }
  if (typeof data.ok === 'boolean') out.ok = data.ok
  if ([...modes, 'night', 'triage'].includes(data.mode)) out.mode = data.mode
  if (Array.isArray(data.next)) out.next = data.next.filter(x => typeof x === 'string')
  if (typeof data.baseline === 'string') out.baseline = data.baseline
  if (data.issue) {
    const { key, rule, line } = data.issue
    if (typeof key === 'string' && typeof rule === 'string') out.issue = { key, rule, line: Number.isFinite(line) ? line : null }
  }
  if (data.witness === null) out.witness = null
  if (data.witness?.input) {
    const { input, before, after } = data.witness
    const basket = {}
    for (const key of ['subtotal', 'member', 'express', 'weight']) {
      if (typeof input[key] === 'boolean' || Number.isFinite(input[key])) basket[key] = input[key]
    }
    if (Number.isFinite(before) && Number.isFinite(after)) out.witness = { input: basket, before, after }
  }
  return out
}

function eventsFrom(text) {
  const events = []
  for (const line of (text ?? '').split('\n')) {
    const { at, role, event, data = {} } = parse(line) ?? {}
    if (typeof at !== 'string' || !Number.isFinite(Date.parse(at)) || typeof role !== 'string' ||
        typeof event !== 'string' || !data || typeof data !== 'object' || Array.isArray(data)) continue
    events.push({ at, role, event, data: telemetry(data) })
  }
  return events
}

function snapshot(root, id) {
  if (!validId(id) || !directory(root)) return null
  const dir = join(root, id)
  if (!directory(dir)) return null
  const { config, started } = parse(read(join(dir, 'shift.json'))) ?? {}
  if (!Number.isSafeInteger(started) || !runModes.includes(config?.mode) || typeof config.source !== 'string') return null
  const { mode, source, contract } = config
  const events = eventsFrom(read(join(dir, 'night-shift.jsonl')))
  const file = join(dir, 'candidate.js')
  const published = read(file, 32768)
  const preview = !stat(file) && parse(read(join(dir, 'omega.json')))?.state?.nodes?.verify?.content?.candidate
  const candidate = published ?? (typeof preview === 'string' && preview.length <= 8192 ? preview : null)
  const patch = read(join(dir, 'review.patch'), 65536)
  // The report can embed a raw, multi-line worker exception between these fields.
  const report = read(join(dir, 'morning-report.md'))?.replace(
    /^- Last problem: (?!none$|Review evidence below$)[\s\S]*?(?=\n- SonarQube baseline: |(?![\s\S]))/m,
    '- Last problem: see local log') ?? null
  const released = !!published && !!patch && events.findLast(e => e.role === 'release')?.event === 'review'
  const binding = createHash('sha256').update(JSON.stringify([id, started, mode, source, contract, published, patch])).digest('hex')
  const receipt = join(root, `.decision-${id}.json`)
  const saved = parse(read(receipt, 4096))
  const decision = released && saved?.binding === binding && statuses.includes(saved.status) && typeof saved.at === 'string'
    ? { status: saved.status, at: saved.at } : null
  const run = { id, mode, started, events, source, candidate, patch, report, decision }
  const pr = parse(read(join(dir, 'draft.json'), 2048))
  if (pr?.binding === binding && Number.isSafeInteger(pr.number) && pr.number > 0) {
    Object.assign(run, { pull: 'https://github.com/' + projectRepo + '/pull/' + pr.number })
  }
  return { run, contract, released, binding, receipt }
}

// Check the exact single-file unified diff in memory. Never apply it to disk.
function matchesPatch({ source, candidate, patch }) {
  const header = '--- a/sample/pricing.js\n+++ b/sample/pricing.js\n'
  if (!patch.startsWith(header) || !patch.endsWith('\n') || source === candidate) return false
  const lines = patch.slice(header.length, -1).split('\n')
  const original = source.split(/(?<=\n)/)
  const result = []
  let cursor = 0
  let i = 0
  while (i < lines.length) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(lines[i++])
    if (!hunk) return false
    let removed = Number(hunk[2] ?? 1)
    let added = Number(hunk[4] ?? 1)
    const start = Number(hunk[1]) - (removed ? 1 : 0)
    if (start < cursor || start > original.length) return false
    while (cursor < start) result.push(original[cursor++])
    if (result.length !== Number(hunk[3]) - (added ? 1 : 0)) return false
    while (i < lines.length && !lines[i].startsWith('@@ ')) {
      const line = lines[i++]
      if (!/^[ +\-]/.test(line)) return false
      const noNewline = lines[i] === '\\ No newline at end of file'
      if (noNewline) i++
      const text = line.slice(1) + (noNewline ? '' : '\n')
      if (line[0] !== '+' && (--removed < 0 || original[cursor++] !== text)) return false
      if (line[0] !== '-') {
        if (--added < 0) return false
        result.push(text)
      }
    }
    if (removed || added) return false
  }
  const rebuilt = result.concat(original.slice(cursor))
  return rebuilt.every((line, index) => index === rebuilt.length - 1 || line.endsWith('\n')) && rebuilt.join('') === candidate
}

async function verified(projectDir, { run, contract }) {
  const sample = join(projectDir, 'sample')
  try {
    if (!directory(sample) || read(join(sample, 'pricing.js')) !== run.source ||
        !isDeepStrictEqual(parse(read(join(sample, 'contract.json'))), contract) || !matchesPatch(run)) return false
    return !hasNestedTernary(run.candidate, contract) && (await prove(run.source, run.candidate, contract)).ok
  } catch {
    return false
  }
}

function launch(cwd, mode, id) {
  const { PATH, HOME } = process.env
  const child = spawn(process.execPath, ['src/shift.mjs', mode, id], { cwd, env: { PATH, HOME }, stdio: 'ignore' })
  return new Promise((resolve, reject) => child.once('error', reject).once('close', resolve))
}

async function bodyOf(req) {
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    requireThat(length <= 4096, 413, 'Body too large')
    chunks.push(chunk)
  }
  const body = parse(Buffer.concat(chunks).toString('utf8'))
  requireThat(body && typeof body === 'object' && !Array.isArray(body), 400, 'Expected JSON object')
  return body
}

export function createConsole(cwd = project, start = launch, {
  inspect = inspectRepo, readSource = getSource, draft = openDraft, proposeRepair = propose
} = {}) {
  const root = join(cwd, 'runs')
  const authorization = join(root, '.contract.json')
  let busy = false

  function ensureRoot() {
    if (!stat(root)) mkdirSync(root, { mode: 0o700 })
    requireThat(directory(root), 409, 'Unsafe runs directory')
  }

  function active() {
    if (!directory(root)) return null
    const grant = parse(read(authorization, 4096))
    if (!grant || typeof grant.key !== 'string' || !modes.includes(grant.mode) || !hours.includes(grant.hours) ||
        !Number.isSafeInteger(grant.expires) || grant.expires <= Date.now()) return null
    const { mode, hours: duration, expires } = grant
    return { key: grant.key, contract: { mode, hours: duration, expires } }
  }

  function readQueue() {
    const queue = []
    if (!directory(root)) return queue
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !validId(entry.name)) continue
      const dir = join(root, entry.name)
      const list = parse(read(join(dir, 'queue.json'), 512 * 1024))
      if (!Array.isArray(list)) continue
      for (const item of list) {
        if (!safeKey(item?.key) || !item.issue || typeof item.issue.rule !== 'string') continue
        const receipt = parse(read(join(root, `.queue-${entry.name}-${item.key}.json`), 2048))
        const decision = statuses.includes(receipt?.status) && typeof receipt?.at === 'string'
          ? { status: receipt.status, at: receipt.at } : null
        queue.push({
          runId: entry.name,
          key: item.key,
          issue: {
            key: item.key,
            rule: String(item.issue.rule).slice(0, 80),
            severity: String(item.issue.severity ?? 'INFO').slice(0, 20),
            type: String(item.issue.type ?? 'CODE_SMELL').slice(0, 30),
            file: String(item.issue.file ?? '').slice(0, 200),
            line: Number.isInteger(item.issue.line) ? item.issue.line : null,
            message: String(item.issue.message ?? '').slice(0, 300)
          },
          status: ['pending_approval', 'held'].includes(item.status) ? item.status : 'held',
          verification: {
            ok: Boolean(item.verification?.ok),
            stage: String(item.verification?.stage ?? 'pending').slice(0, 30)
          },
          patch: typeof item.patch === 'string' && item.patch.length <= 65536 ? item.patch : '',
          createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
          rationale: String(item.rationale ?? '').slice(0, 240),
          decision
        })
      }
    }
    return queue.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  function state() {
    const runs = []
    if (directory(root)) {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const item = snapshot(root, entry.name)
        if (item) runs.push(item.run)
      }
    }
    return { runs: runs.sort((a, b) => b.started - a.started), contract: active()?.contract ?? null, queue: readQueue() }
  }

  async function decide(id, status, grant = null) {
    const item = snapshot(root, id)
    requireThat(item?.released, 409, 'No released review patch')
    if (status === 'approved') requireThat(await verified(cwd, item), 409, 'Patch verification failed')
    const current = snapshot(root, id)
    requireThat(current?.released && current.binding === item.binding, 409, 'Review changed')
    if (grant && (current.run.decision || current.run.mode !== grant.contract.mode || active()?.key !== grant.key)) return
    const decision = { status, at: new Date().toISOString() }
    save(item.receipt, { ...decision, binding: item.binding })
    return decision
  }

  let publishing = false
  async function publish(id) {
    const item = snapshot(root,id)
    requireThat(item?.released && item.run.decision?.status === 'approved' &&
      ['live','patrol','night'].includes(item.run.mode),409,'Select an approved live repair')
    if (item.run.pull) return { url: item.run.pull }
    requireThat(!publishing,409,'Publication in progress')
    publishing = true
    try {
      requireThat(await verified(cwd,item),409,'Patch verification failed')
      const { sha } = await inspect(projectRepo)
      const current = snapshot(root,id)
      requireThat(current?.binding === item.binding && current.run.decision?.status === 'approved',409,'Approval changed')
      const { source, candidate } = item.run
      const pr = await draft({repo:projectRepo, path:'sample/pricing.js', sha, source, candidate})
      save(join(root,id,'draft.json'), { binding:item.binding, number:pr.number })
      return pr
    } finally { publishing=false }
  }

  async function post(path, body) {
    const { mode, hours: duration, id, status } = body
    const count = Object.keys(body).length
    if (path === '/api/publish') {
      requireThat(count === 2 && validId(id) && body.confirm === projectRepo,400,'Confirm the target repository')
      return publish(id)
    }
    if (path === '/api/inspect') return inspect(body.repo)
    if (path === '/api/analyze' || path === '/api/propose') {
      const { repo, sha, path: file, line } = body
      const source = await readSource(repo,sha,file)
      if (path === '/api/analyze') return { findings:analyze(source,file).map(({line,text})=>({line,text})) }
      requireThat(Number.isSafeInteger(line) && body.confirm === true,400,'Confirm the selected code')
      ensureRoot()
      requireThat(!busy,409,'Another job is running')
      busy=true
      try { return await proposeRepair(root,{repo,sha,path:file,line},source) }
      finally { busy=false }
    }
    if (path === '/api/basket') {
      const { subtotal, weight, member, express } = body
      requireThat(count === 5 && validId(id) && Number.isInteger(subtotal) && subtotal >= 0 && subtotal <= 10000 &&
        Number.isInteger(weight) && weight >= 0 && weight <= 20 &&
        typeof member === 'boolean' && typeof express === 'boolean', 400, 'Invalid basket')
      const run = snapshot(root, id)?.run
      requireThat(run?.candidate, 409, 'No candidate available')
      const input = { subtotal: subtotal / 100, weight, member, express }
      const first = parse(read(join(root, id, 'omega.json')))?.state?.nodes?.challenge?.content
      return {
        original: quote(run.source, input), candidate: quote(run.candidate, input),
        rejected: first?.ok === false && first.candidate ? quote(first.candidate, input) : null
      }
    }
    if (path === '/api/queue/decision') {
      requireThat(count === 3 && validId(body.runId) && safeKey(body.key) && statuses.includes(status), 400, 'Invalid queue decision')
      const match = readQueue().find(q => q.runId === body.runId && q.key === body.key)
      requireThat(match, 404, 'Queue item not found')
      const decision = { status, at: new Date().toISOString() }
      save(join(root, `.queue-${body.runId}-${body.key}.json`), decision)
      return decision
    }
    if (path === '/api/decision') {
      requireThat(count === 2 && validId(id) && statuses.includes(status), 400, 'Invalid decision')
      return decide(id, status)
    }
    if (path === '/api/contract') {
      const revoke = count === 1 && body.revoke === true
      requireThat(revoke || (count === 2 && modes.includes(mode) && hours.includes(duration)), 400, 'Invalid contract')
      ensureRoot()
      save(authorization, revoke ? null : { key: randomUUID(), mode, hours: duration, expires: Date.now() + duration * 3600000 })
      return { contract: active()?.contract ?? null }
    }
    requireThat(path === '/api/launch', 404, 'Not found')
    requireThat(count === 1 && modes.includes(mode), 400, 'Invalid mode')
    requireThat(!busy, 409, 'Shift already running')
    ensureRoot()
    const name = 'web-' + randomUUID()
    mkdirSync(join(root, name), { mode: 0o700 })
    const grant = active()
    const completion = start(cwd, mode, name)
    busy = true
    completion.then(async code => {
      if (code === 0 && grant?.contract.mode === mode && active()?.key === grant.key) {
        await decide(name, 'approved', grant)
      }
    }).catch(() => console.error('Shift or automatic review failed:', name)).finally(() => { busy = false })
    return { id: name }
  }

  return createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    try {
      const host = `127.0.0.1:${req.socket.localPort}`
      requireThat(req.headersDistinct.host?.length === 1 && req.headers.host === host, 403, 'Invalid host')
      const path = req.url
      if (req.method === 'GET') {
        if (path === '/api/tools') return res.end(JSON.stringify(await connections()))
        if (path === '/api/state') return res.end(JSON.stringify(state()))
        const asset = assets.get(path)
        requireThat(asset, 404, 'Not found')
        const ui = join(cwd, 'src', 'ui')
        const text = directory(join(cwd, 'src')) && directory(ui) ? read(join(ui, asset[0])) : null
        requireThat(text !== null, 404, 'Not found')
        res.setHeader('Content-Type', asset[1] + '; charset=utf-8')
        return res.end(text)
      }
      requireThat(req.method === 'POST', 405, 'Method not allowed')
      requireThat(req.headers.origin === `http://127.0.0.1:${req.socket.localPort}`, 403, 'Invalid origin')
      requireThat(req.headersDistinct['content-type']?.length === 1 &&
        /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']), 415, 'Expected application/json')
      res.end(JSON.stringify(await post(path, await bodyOf(req))))
    } catch (error) {
      res.statusCode = error.status ?? 500
      res.end(JSON.stringify({ error: error.status ? error.message : 'Request failed. Check the public repository, file size, CLI access and branch state.' }))
    }
  })
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 4173)
  const server = createConsole()
  server.listen(port, '127.0.0.1', () => {
    const address = server.address()
    if (typeof address === 'object') console.log(`http://127.0.0.1:${address.port}`)
  })
}
