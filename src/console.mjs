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
import { decideContract, readContracts } from './contracts.mjs'
import { buildStory } from './story.mjs'

const project = resolve(import.meta.dirname, '..')
const modes = ['demo', 'live', 'patrol']
const runModes = [...modes, 'night', 'triage']
const hours = [1, 6, 12]
const statuses = ['approved', 'rejected']
const queueStatuses = ['pending_approval', 'held', 'deferred', 'resolved_upstream', 'merged']
const safeKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value)
// Mutation Hunter keys are `tests:<repo-relative file>:<12 hex of the source sha256>` (see testgap.mjs).
export function testKey(value) {
  const match = typeof value === 'string' && /^tests:([\w./-]{1,200}):[0-9a-f]{12}$/.exec(value)
  return !!match && match[1].split('/').every(part => part !== '' && part !== '.' && part !== '..')
}
const queueKey = value => safeKey(value) || testKey(value)
const sha256 = text => createHash('sha256').update(text).digest('hex')
const assets = new Map([
  ['/', ['index.html', 'text/html']], ['/app.js', ['app.js', 'text/javascript']],
  ['/tool-status.js', ['tool-status.js', 'text/javascript']],
  ['/history-format.js', ['history-format.js', 'text/javascript']], ['/history-view.js', ['history-view.js', 'text/javascript']],
  ['/crew-format.js', ['crew-format.js', 'text/javascript']], ['/crew-view.js', ['crew-view.js', 'text/javascript']],
  ['/night-format.js', ['night-format.js', 'text/javascript']], ['/night-view.js', ['night-view.js', 'text/javascript']],
  ['/stage.js', ['stage.js', 'text/javascript']], ['/drawer.js', ['drawer.js', 'text/javascript']],
  ['/dropdown.js', ['dropdown.js', 'text/javascript']], ['/replay.js', ['replay.js', 'text/javascript']], ['/design.css', ['design.css', 'text/css']],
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

// Read at most `limit` bytes from the start (or the end) of a regular file without following links.
function readSlice(path, limit, fromEnd = false) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = fstatSync(fd)
    if (!info.isFile()) return null
    const length = Math.min(info.size, limit)
    const start = fromEnd ? info.size - length : 0
    const bytes = Buffer.alloc(length)
    let offset = 0
    while (offset < length) {
      const n = readSync(fd, bytes, offset, length - offset, start + offset)
      if (!n) break
      offset += n
    }
    let view = bytes.subarray(0, offset)
    if (start > 0) view = view.subarray(view.indexOf(10) + 1 || view.length)
    const text0 = new TextDecoder('utf8', { ignoreBOM: true }).decode(view)
    let end = text0.length
    while (end > 0 && text0[end - 1] === '\uFFFD') end--
    const text = text0.slice(0, end)
    return { text, truncated: info.size > limit }
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

const object = value => !!value && typeof value === 'object' && !Array.isArray(value)
// Sentences that are too long end at a whole word with an ellipsis; short fields are simply cut.
function sentence(value, size) {
  const cut = value.slice(0, size - 1)
  const space = cut.lastIndexOf(' ')
  return (space > 0 ? cut.slice(0, space) : cut).trimEnd() + '…'
}
const clip = (value, size) => typeof value !== 'string' ? null : size >= 100 && value.length > size ? sentence(value, size) : value.slice(0, size)
const number = value => Number.isFinite(value) ? value : 0
const whole = value => Number.isSafeInteger(value) ? value : null
const instant = value => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)) ? value : null
const words = (value, count = 8) => Array.isArray(value) ? value.filter(x => typeof x === 'string').slice(0, count).map(x => x.slice(0, 40)) : []
const crewRoles = new Set(['shift', 'scout', 'sentinel', 'sonar', 'triage', 'repair', 'review', 'appeal', 'challenge', 'reverify',
  'finalReview', 'write', 'verify', 'omega', 'mutation', 'tests', 'patrol', 'tirion', 'release', 'report'])
const crewNumbers = ['index', 'step', 'checked', 'total', 'batches', 'pass', 'fail', 'score', 'killed', 'uncovered', 'selected',
  'skipped', 'retries', 'attempts', 'ms', 'inputTokens', 'outputTokens', 'costUsd', 'gapMs', 'boot', 'cycle', 'cycles', 'boots',
  'remainingMin', 'laneForS', 'tirionCalls', 'hours', 'contractBaskets', 'linesFound', 'linesHit', 'pct', 'files', 'processed', 'tickMs']
const crewText = { stage: 40, verdict: 40, risk: 20, route: 80, model: 80, role: 40, kind: 40, lane: 40, signal: 20, baseline: 20,
  mode: 20, reason: 160, message: 160, file: 200, testFile: 200, from: 40, to: 40, sha: 40, revision: 40, lastEvent: 80, project: 80 }
const crewFlags = ['ok', 'stale', 'retry']

function issueOf(issue) {
  if (!object(issue) || typeof issue.key !== 'string' || typeof issue.rule !== 'string') return null
  return { key: issue.key.slice(0, 80), rule: issue.rule.slice(0, 80), severity: clip(issue.severity, 20), file: clip(issue.file, 200),
    line: whole(issue.line), message: clip(issue.message, 160) }
}

// Night-shift rows carry arbitrary worker payloads; publish only a typed allowlist.
function crewData(data) {
  const out = {}
  for (const key of crewNumbers) if (Number.isFinite(data[key])) out[key] = data[key]
  for (const key of crewFlags) if (typeof data[key] === 'boolean') out[key] = data[key]
  for (const [key, size] of Object.entries(crewText)) if (typeof data[key] === 'string') out[key] = data[key].slice(0, size)
  for (const key of ['parkedUntil', 'retryAfter', 'started']) if (instant(data[key])) out[key] = data[key]
  for (const key of ['next', 'lanes', 'parked']) if (Array.isArray(data[key])) out[key] = words(data[key])
  const issue = issueOf(data.issue)
  if (issue) out.issue = issue
  const witness = telemetry({ witness: data.witness }).witness
  if (witness) out.witness = witness
  return out
}

function crewTail(text) {
  const timeline = []
  const latest = {}
  let lastHeartbeat = null
  for (const line of (text ?? '').split('\n')) {
    const { at, role, event, data = {} } = parse(line) ?? {}
    if (!instant(at) || !crewRoles.has(role) || typeof event !== 'string' || !/^\w{1,40}$/.test(event) || !object(data)) continue
    if (event === 'heartbeat') {
      lastHeartbeat = at
      continue
    }
    const row = { at, role, event, data: crewData(data) }
    latest[role] = row
    if (event !== 'after_superstep') timeline.push(row)
  }
  return { timeline: timeline.slice(-60), latest, lastHeartbeat }
}

function tally(value) {
  const out = { total: number(value?.total) }
  for (const status of queueStatuses) out[status] = number(value?.[status])
  return out
}

const busTask = task => ({
  id: clip(task.id, 20), type: clip(task.type, 40), key: clip(task.key, 120), from: clip(task.from, 40), to: clip(task.to, 40),
  cause: clip(task.cause, 200), status: clip(task.status, 12), attempts: number(task.attempts),
  payload: { file: clip(task.payload?.file, 200), testFile: clip(task.payload?.testFile, 200) },
  result: { reason: clip(task.result?.reason, 200) }
})

const typeCounts = value => Object.fromEntries(Object.entries(object(value) ? value : {}).filter(([, n]) => Number.isFinite(n)).slice(0, 12).map(([type, n]) => [type.slice(0, 40), n]))

// Agent-to-agent handoffs: counts plus the newest dozen tasks, with every field bounded.
function busSummary(value) {
  const bus = object(value) ? value : {}
  return {
    ...Object.fromEntries(['total', 'open', 'claimed', 'done', 'failed'].map(key => [key, number(bus[key])])),
    byType: typeCounts(bus.byType),
    recent: (Array.isArray(bus.recent) ? bus.recent : []).filter(object).slice(-12).map(busTask)
  }
}

// ---------- Night crew, version 2: every field is copied through an allow-list with a size or range ----------
const nightAgents = ['scout', 'builder', 'hunter', 'fixer', 'keeper', 'sonar', 'mutation', 'reviewer', 'sentinel']
const nightRoles = new Set([...nightAgents, 'shift', 'tirion', 'release', 'bus', 'job', 'omega', 'report', 'work', 'check', 'review'])
const nightBugStatuses = ['noticed', 'found', 'fixed', 'dismissed']
const nightMetricKeys = ['tests', 'coverage', 'mutationScore', 'sonarIssues', 'features', 'modules']
const nightStatKeys = ['tirionCalls', 'inputTokens', 'outputTokens', 'costUsd', 'waits', 'waitedMin', 'restarts', 'omegaCheckpoints', 'omegaResumes', 'heartbeats', 'maxGapMs']
const nightEventNumbers = ['index', 'step', 'round', 'attempt', 'pass', 'fail', 'tests', 'coverage', 'mutationScore', 'killed', 'total', 'score', 'ms',
  'inputTokens', 'outputTokens', 'costUsd', 'gapMs', 'boot', 'boots', 'cycle', 'cycles', 'hours', 'waitMs', 'waitMin', 'waitedMin', 'remainingMin',
  'findings', 'issues', 'open', 'files', 'added', 'deleted', 'lines', 'count', 'planned', 'number', 'mutants', 'survivors', 'restarts', 'waits', 'options']
const nightEventText = { id: 40, jobId: 40, kind: 20, agent: 20, title: 120, module: 80, file: 160, reason: 240, message: 160, stage: 40, verdict: 40,
  risk: 20, notes: 240, proof: 160, summary: 240, commit: 40, sha: 40, status: 20, type: 40, gate: 20, conclusion: 20, role: 40, model: 80,
  route: 80, expected: 160, actual: 160, name: 80, signal: 20, mode: 20, state: 20, branch: 80, outcome: 20, from: 20, to: 20 }
const nightEventFlags = ['chosen', 'ok', 'retry', 'clean', 'held', 'passed', 'accepted', 'fixed']
const nightEventTimes = ['until', 'parkedUntil', 'retryAfter', 'resumeAt']
const githubUrl = value => typeof value === 'string' && value.length <= 200 && !value.includes('..') &&
  /^https:\/\/github\.com\/[\w./-]{1,160}$/.test(value) ? value : null
const commitOf = value => typeof value === 'string' && /^[0-9a-f]{7,40}$/.test(value) ? value : null
const agentOf = value => nightAgents.includes(value) ? value : null
const measure = value => Number.isFinite(value) ? value : null

function nightRef(value, keys) {
  if (!object(value)) return null
  const out = {}
  for (const [key, size] of keys) if (typeof value[key] === 'string') out[key] = value[key].slice(0, size)
  return out
}

function nightData(data) {
  const out = {}
  for (const key of nightEventNumbers) if (Number.isFinite(data[key])) out[key] = data[key]
  for (const key of nightEventFlags) if (typeof data[key] === 'boolean') out[key] = data[key]
  for (const [key, size] of Object.entries(nightEventText)) if (typeof data[key] === 'string') out[key] = data[key].slice(0, size)
  for (const key of nightEventTimes) if (instant(data[key])) out[key] = data[key]
  const job = nightRef(data.job, [['id', 40], ['kind', 20], ['agent', 20], ['title', 120]])
  if (job) out.job = job
  else if (typeof data.job === 'string') out.job = data.job.slice(0, 120)
  const bug = nightRef(data.bug, [['id', 40], ['title', 120], ['module', 80], ['expected', 160], ['actual', 160]])
  if (bug) out.bug = bug
  else if (typeof data.bug === 'string') out.bug = data.bug.slice(0, 120)
  return out
}

// The longest stretch between any two log lines, heartbeats included, inside the window that was read.
function nightTail(text) {
  const timeline = []
  let lastHeartbeat = null
  let previous = null
  let silenceMs = null
  for (const line of (text ?? '').split('\n')) {
    const { at, role, event, data = {} } = parse(line) ?? {}
    if (!instant(at) || !nightRoles.has(role) || typeof event !== 'string' || !/^\w{1,40}$/.test(event) || !object(data)) continue
    const time = Date.parse(at)
    if (previous !== null && time - previous > (silenceMs ?? 0)) silenceMs = time - previous
    previous = Math.max(previous ?? time, time)
    if (event === 'heartbeat') lastHeartbeat = at
    else if (event !== 'after_superstep') timeline.push({ at, role, event, data: nightData(data) })
  }
  return { timeline: timeline.slice(-60), lastHeartbeat, silenceMs }
}

// The stops a job made. An open stop has no outcome yet.
function nightTrail(trail) {
  return (Array.isArray(trail) ? trail : []).filter(stop => object(stop) && agentOf(stop.agent)).slice(-40)
    .map(stop => ({ agent: stop.agent, at: clip(stop.at, 20), outcome: clip(stop.outcome, 20), note: clip(stop.note, 240), start: whole(stop.start), end: whole(stop.end) }))
}

// A package that is on its way right now. Runs from before the lanes had one at a time, called current.
function nightActive(item) {
  return {
    jobId: clip(item.jobId, 80), agent: agentOf(item.agent), title: clip(item.title, 120), step: clip(item.step, 20), since: whole(item.since),
    waiting: agentOf(item.waiting), trail: nightTrail(item.trail)
  }
}

function nightJob(job) {
  if (!object(job) || !validId(job.id)) return null
  const review = object(job.review) && typeof job.review.verdict === 'string'
    ? { verdict: job.review.verdict.slice(0, 40), risk: clip(job.review.risk, 20), notes: clip(job.review.notes, 300) } : null
  return {
    id: job.id, kind: clip(job.kind, 20), agent: agentOf(job.agent), title: clip(job.title, 120), status: clip(job.status, 12),
    proof: clip(job.proof, 160), summary: clip(job.summary, 240), reason: clip(job.reason, 240), rounds: whole(job.rounds),
    attempt: whole(job.attempt), killed: measure(job.killed), findings: measure(job.findings), commit: commitOf(job.commit),
    startedAt: whole(job.startedAt), endedAt: whole(job.endedAt), why: clip(job.why, 400), bugs: whole(job.bugs), trail: nightTrail(job.trail), review
  }
}

function nightBug(bug) {
  if (!object(bug) || !nightBugStatuses.includes(bug.status)) return null
  const items = (Array.isArray(bug.items) ? bug.items : []).filter(object).slice(0, 6)
    .map(item => ({ title: clip(item.title, 160), expected: clip(item.expected, 160), actual: clip(item.actual, 160) }))
  return {
    id: clip(bug.id, 40), title: clip(bug.title, 160), module: clip(bug.module, 80), status: bug.status, expected: clip(bug.expected, 160),
    actual: clip(bug.actual, 160), foundBy: agentOf(bug.foundBy), commit: commitOf(bug.commit), items
  }
}

function nightAgent(agent) {
  if (!object(agent) || !agentOf(agent.id)) return null
  return {
    id: agent.id, name: clip(agent.name, 40), does: clip(agent.does, 120), status: ['working', 'idle', 'waiting'].includes(agent.status) ? agent.status : 'idle',
    doing: clip(agent.doing, 160), accepted: number(agent.accepted), held: number(agent.held), tried: number(agent.tried), metric: clip(agent.metric, 60)
  }
}

const contractStatuses = ['proposed', 'approved', 'rejected']

// Rules the Contract Keeper proposed. Only these named fields leave the server; the test source and memory ids stay behind.
function nightContract(item) {
  if (!object(item) || !validId(item.id) || !contractStatuses.includes(item.status)) return null
  const commits = {}
  if (object(item.commits)) for (const [run, sha] of Object.entries(item.commits).slice(0, 8)) if (validId(run) && commitOf(sha)) commits[run] = sha
  return {
    id: item.id, status: item.status, title: clip(item.title, 120), rule: clip(item.rule, 400), why: clip(item.why, 400), module: clip(item.module, 80),
    testFile: clip(item.testFile, 200), proof: clip(item.proof, 200), run: validId(item.run) ? item.run : null, jobId: validId(item.jobId) ? item.jobId : null,
    bugId: clip(item.bugId, 40), commits, proposedAt: instant(item.proposedAt), decidedAt: instant(item.decidedAt), note: clip(item.note, 300)
  }
}

const nightContracts = list => (Array.isArray(list) ? list : []).slice(-40).map(nightContract).filter(Boolean)

// All contracts across nights live in runs/.contracts; a click there shows at once, before the supervisor's next cycle.
function registryOf(root) {
  const dir = join(root, '.contracts')
  try {
    return directory(dir) ? nightContracts(readContracts(dir)) : []
  } catch {
    return []
  }
}

function withDecisions(list, registry) {
  const fresh = new Map(registry.map(item => [item.id, item]))
  return list.map(item => {
    const decided = fresh.get(item.id)
    return item.status === 'proposed' && decided && decided.status !== 'proposed' ? { ...item, status: decided.status, decidedAt: decided.decidedAt ?? item.decidedAt } : item
  })
}

function nightMetrics(value) {
  const source = object(value) ? value : {}
  return { ...Object.fromEntries(nightMetricKeys.map(key => [key, measure(source[key])])), gate: clip(source.gate, 20) }
}

function nightSnapshot(crew, id, dir, registry) {
  const stats = object(crew.stats) ? crew.stats : {}
  const active = (Array.isArray(crew.active) ? crew.active : [crew.current]).filter(object).slice(0, 8).map(nightActive)
  const tail = nightTail(readSlice(join(dir, 'night-shift.jsonl'), 256 * 1024, true)?.text)
  const report = readSlice(join(dir, 'morning-report.md'), 32 * 1024)
  const digest = readSlice(join(dir, 'morning-digest.txt'), 4096)
  const url = object(crew.pr) ? githubUrl(crew.pr.url) : null
  const agents = []
  for (const item of Array.isArray(crew.agents) ? crew.agents : []) {
    const agent = nightAgent(item)
    if (agent && !agents.some(known => known.id === agent.id)) agents.push(agent)
  }
  return {
    version: 2,
    id,
    name: clip(crew.name, 80) || id,
    target: clip(crew.target, 60),
    started: crew.started,
    deadline: whole(crew.deadline),
    ended: whole(crew.ended),
    updated: whole(crew.updated),
    cycle: whole(crew.cycle) ?? 0,
    branch: clip(crew.branch, 80),
    pr: url ? { number: whole(crew.pr.number), url } : null,
    headSha: commitOf(crew.headSha),
    active,
    agents,
    before: nightMetrics(crew.before),
    now: nightMetrics(crew.now),
    jobs: (Array.isArray(crew.jobs) ? crew.jobs : []).slice(-120).map(nightJob).filter(Boolean),
    bugs: (Array.isArray(crew.bugs) ? crew.bugs : []).slice(-60).map(nightBug).filter(Boolean),
    stats: Object.fromEntries(nightStatKeys.map(key => [key, number(stats[key])])),
    contracts: withDecisions(nightContracts(crew.contracts), registry),
    ...tail,
    report: report ? report.text + (report.truncated ? '\n\n_Report truncated. Read the full file locally._\n' : '') : null,
    digest: digest?.text ?? null
  }
}

function crewSnapshot(root, id, registry) {
  const dir = join(root, id)
  const crew = parse(read(join(dir, 'crew.json'), 1024 * 1024))
  if (!object(crew) || !Number.isSafeInteger(crew.started)) return null
  if (crew.version === 2) return nightSnapshot(crew, id, dir, registry)
  const stats = object(crew.stats) ? crew.stats : {}
  const router = object(crew.router) ? crew.router : {}
  const usage = object(router.usage) ? router.usage : {}
  const patrol = object(crew.patrol) ? crew.patrol : {}
  const lane = object(crew.lane) ? crew.lane : {}
  const tail = readSlice(join(dir, 'night-shift.jsonl'), 256 * 1024, true)
  const report = readSlice(join(dir, 'morning-report.md'), 32 * 1024)
  const digest = readSlice(join(dir, 'morning-digest.txt'), 4096)
  const errors = Array.isArray(stats.errors) ? stats.errors.filter(object) : []
  const summary = {
    id,
    name: validId(crew.name) ? crew.name : id,
    started: crew.started,
    deadline: whole(crew.deadline),
    ended: whole(crew.ended),
    updated: whole(crew.updated),
    cycle: whole(crew.cycle) ?? 0,
    mainSha: typeof crew.mainSha === 'string' && /^[0-9a-f]{40}$/.test(crew.mainSha) ? crew.mainSha : null,
    lane: { current: typeof lane.current === 'string' && /^[\w:-]{1,40}$/.test(lane.current) ? lane.current : 'idle', since: whole(lane.since) },
    patrol: {
      state: ['pending', 'repairing', 'auditing', 'passed', 'mismatch', 'rejected'].includes(patrol.state) ? patrol.state : 'pending',
      batches: number(patrol.batches), checked: number(patrol.checked), reason: clip(patrol.reason, 200)
    },
    stats: {
      ...Object.fromEntries(['spanMs', 'maxGapMs', 'heartbeats', 'resumes', 'downtimeMs', 'tirionCalls', 'inputTokens', 'outputTokens',
        'costUsd', 'failovers', 'patrolBatches', 'basketsChecked', 'mismatches', 'omegaCheckpoints', 'omegaResumes'].map(key => [key, number(stats[key])])),
      failoverKinds: words(stats.failoverKinds),
      handoffs: {
        ...Object.fromEntries(['published', 'completed', 'failed', 'reclaimed', 'interlocks'].map(key => [key, number(stats.handoffs?.[key])])),
        byType: typeCounts(stats.handoffs?.byType)
      },
      errorCount: errors.length,
      errors: errors.slice(-5).map(e => ({ at: instant(e.at), role: clip(e.role, 40), message: clip(e.message, 160) }))
    },
    router: {
      routes: (Array.isArray(router.routes) ? router.routes : []).filter(r => object(r) && typeof r.id === 'string').slice(0, 12)
        .map(r => ({ id: r.id.slice(0, 80), parkedUntil: instant(r.parkedUntil), reason: clip(r.reason, 60) })),
      usage: {
        calls: number(usage.calls), inputTokens: number(usage.inputTokens), outputTokens: number(usage.outputTokens), costUsd: number(usage.costUsd),
        byModel: Object.entries(object(usage.byModel) ? usage.byModel : {}).filter(([, n]) => Number.isFinite(n)).slice(0, 10)
          .map(([model, calls]) => ({ model: model.slice(0, 80), calls }))
      }
    },
    sonar: tally(crew.sonar),
    tests: tally(crew.tests),
    bus: busSummary(crew.bus),
    ...crewTail(tail?.text),
    report: report ? report.text + (report.truncated ? '\n\n_Report truncated. Read the full file locally._\n' : '') : null,
    digest: digest?.text ?? null
  }
  return summary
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

  // Sonar receipts keep their legacy name; test keys contain path separators, so their receipt name is a hash.
  function receiptFor(runId, key) {
    return testKey(key) ? join(root, `.tests-${sha256(runId + '\n' + key)}.json`) : join(root, `.queue-${runId}-${key}.json`)
  }

  function decisionFor(runId, key, patch) {
    const receipt = parse(read(receiptFor(runId, key), 2048))
    if (!statuses.includes(receipt?.status) || typeof receipt.at !== 'string') return null
    if (receipt.binding !== undefined && receipt.binding !== sha256(patch)) return null
    return { status: receipt.status, at: receipt.at }
  }

  function common(runId, item) {
    const patch = typeof item.patch === 'string' && item.patch.length <= 65536 ? item.patch : ''
    return {
      runId,
      key: item.key,
      status: queueStatuses.includes(item.status) ? item.status : 'held',
      patch,
      createdAt: instant(item.createdAt) ?? '',
      rationale: String(item.rationale ?? '').slice(0, 240),
      retryAfter: instant(item.retryAfter),
      attempts: whole(item.attempts),
      decision: decisionFor(runId, item.key, patch)
    }
  }

  function sonarItem(runId, item) {
    if (!safeKey(item?.key) || !item.issue || typeof item.issue.rule !== 'string' || item.status === 'merged') return null
    const review = object(item.review) && typeof item.review.verdict === 'string'
      ? { verdict: item.review.verdict.slice(0, 40), risk: clip(item.review.risk, 20), notes: String(item.review.notes ?? '').slice(0, 300) } : null
    const base = common(runId, item)
    return {
      ...base,
      kind: 'sonar',
      issue: {
        key: item.key,
        rule: String(item.issue.rule).slice(0, 80),
        severity: String(item.issue.severity ?? 'INFO').slice(0, 20),
        type: String(item.issue.type ?? 'CODE_SMELL').slice(0, 30),
        file: String(item.issue.file ?? '').slice(0, 200),
        line: Number.isInteger(item.issue.line) ? item.issue.line : null,
        message: String(item.issue.message ?? '').slice(0, 300)
      },
      verification: {
        ok: Boolean(item.verification?.ok),
        stage: String(item.verification?.stage ?? 'pending').slice(0, 30)
      },
      review
    }
  }

  function testItem(runId, item) {
    if (!testKey(item?.key) || item.kind !== 'tests' || typeof item.file !== 'string' || typeof item.testFile !== 'string') return null
    const v = object(item.verification) ? item.verification : {}
    return {
      ...common(runId, item),
      kind: 'tests',
      file: item.file.slice(0, 200),
      testFile: item.testFile.slice(0, 200),
      verification: {
        ok: Boolean(v.ok),
        stage: String(v.stage ?? 'pending').slice(0, 30),
        killed: number(v.killed),
        total: number(v.total),
        score: number(v.score),
        survivors: (Array.isArray(v.survivors) ? v.survivors : []).filter(object).slice(0, 12)
          .map(s => ({ line: whole(s.line), from: String(s.from ?? '').slice(0, 80), to: String(s.to ?? '').slice(0, 80) }))
      },
      coverage: Number.isFinite(item.coverageBefore?.pct) ? item.coverageBefore.pct : null
    }
  }

  function readQueue() {
    const queue = []
    if (!directory(root)) return queue
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !validId(entry.name)) continue
      const dir = join(root, entry.name)
      const sources = [{ file: 'queue.json', limit: 512 * 1024, project: sonarItem }, { file: 'tests-queue.json', limit: 2 * 1024 * 1024, project: testItem }]
      for (const { file, limit, project } of sources) {
        const list = parse(read(join(dir, file), limit))
        if (!Array.isArray(list)) continue
        for (const item of list) {
          const projected = project(entry.name, item)
          if (projected) queue.push(projected)
        }
      }
    }
    return queue.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  // One accepted patch per job. Every path part is a plain directory (no links) and the file is a bounded regular file.
  // The recorded steps of a past run, for the replay page.
  function storyFor(query) {
    const runs = query.getAll('run')
    requireThat(runs.length === 1 && validId(runs[0]), 400, 'Invalid run')
    const dir = join(root, runs[0])
    requireThat(directory(root) && directory(dir), 404, 'Not found')
    const log = readSlice(join(dir, 'night-shift.jsonl'), 8 * 1024 * 1024)
    requireThat(log, 404, 'Not found')
    const crew = parse(read(join(dir, 'crew.json'))) ?? {}
    const list = key => (Array.isArray(crew[key]) ? crew[key].filter(object) : [])
    return buildStory(log.text.split('\n').map(line => parse(line)), { jobs: list('jobs'), bugs: list('bugs'), contracts: list('contracts') })
  }

  function patchFor(query) {
    const runs = query.getAll('run')
    const jobs = query.getAll('job')
    requireThat(runs.length === 1 && jobs.length === 1 && validId(runs[0]) && validId(jobs[0]), 400, 'Invalid run or job')
    const [run] = runs
    const [job] = jobs
    const jobDir = join(root, run, 'jobs', job)
    requireThat(directory(root) && directory(join(root, run)) && directory(join(root, run, 'jobs')) && directory(jobDir), 404, 'Not found')
    const patch = read(join(jobDir, 'accepted.patch'), 256 * 1024)
    requireThat(patch !== null, 404, 'Not found')
    return { patch }
  }

  function state() {
    const runs = []
    const crews = []
    const registry = registryOf(root)
    if (directory(root)) {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const item = snapshot(root, entry.name)
        if (item) runs.push(item.run)
        const crew = validId(entry.name) ? crewSnapshot(root, entry.name, registry) : null
        if (crew) crews.push(crew)
      }
    }
    return {
      runs: runs.sort((a, b) => b.started - a.started), contract: active()?.contract ?? null, queue: readQueue(),
      crews: crews.sort((a, b) => b.started - a.started), nightContracts: registry
    }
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
      requireThat(count === 3 && validId(body.runId) && queueKey(body.key) && statuses.includes(status), 400, 'Invalid queue decision')
      const match = readQueue().find(q => q.runId === body.runId && q.key === body.key)
      requireThat(match, 404, 'Queue item not found')
      requireThat(status === 'rejected' || match.status === 'pending_approval', 409, 'Only verified drafts can be approved')
      const decision = { status, at: new Date().toISOString() }
      save(receiptFor(body.runId, body.key), { ...decision, binding: sha256(match.patch) })
      return decision
    }
    if (path === '/api/decision') {
      requireThat(count === 2 && validId(id) && statuses.includes(status), 400, 'Invalid decision')
      return decide(id, status)
    }
    if (path === '/api/night/contract') {
      requireThat(count === 2 && validId(id) && statuses.includes(status), 400, 'Invalid rule decision')
      const dir = join(root, '.contracts')
      const known = directory(dir) ? registryOf(root).find(item => item.id === id) : null
      requireThat(known, 404, 'Rule not found')
      requireThat(known.status === 'proposed', 409, 'This rule was already ' + known.status)
      try {
        decideContract(dir, id, status)
      } catch {
        requireThat(false, 409, 'The rule could not be decided')
      }
      return { id, status }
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
        if (path.startsWith('/api/story?')) return res.end(JSON.stringify(storyFor(new URLSearchParams(path.slice(11)))))
        if (path.startsWith('/api/patch?')) return res.end(JSON.stringify(patchFor(new URLSearchParams(path.slice(11)))))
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
