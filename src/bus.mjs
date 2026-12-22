// TNM.ai event bus: durable hand-offs between crew agents, plus the pure feedback rules that create them.
//
// The supervisor stays the scheduler (pacing, Tirion budget, checkpoints, crash recovery). Agents never call
// each other; they publish tasks here and the supervisor decides when each one runs.
//
//   R1  Sonar fix held at review/tests          -> tests.request  (mutation, priority 1)
//   R2  Sonar fix ready                          -> tests.request  (mutation, priority 3)
//   R3  Mutation tests ready                     -> suite.extend   (supervisor, immediate) [+ sonar.retry for R1]
//   R3b Mutation could not help an R1 request    -> sonar.retry    (sonar, priority 2, reviewer notes only)
//   R4  Sentinel suite failed on main            -> interlock      (supervisor pauses sonar + mutation)
//   R5  Patrol counterexample                    -> regression     (supervisor drafts a test, no model call)
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isTestableTarget } from './testgap.mjs'

export const MAX_REOPENS = 1
export const REGRESSION_TEST = 'pricing-regression.night.test.mjs'
const LIVE = new Set(['open', 'claimed'])
const STATUSES = new Set(['open', 'claimed', 'done', 'failed'])

function writeAtomic(file, body) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file + '.tmp', body, { mode: 0o600 })
  renameSync(file + '.tmp', file)
}

const clip = (text, max) => String(text ?? '').slice(0, max)
const oneLine = (text, max = 160) => clip(String(text ?? '').replace(/\s+/g, ' ').trim(), max)

function validTask(task) {
  return task && typeof task === 'object' && typeof task.id === 'string' && typeof task.type === 'string' &&
    typeof task.key === 'string' && STATUSES.has(task.status)
}

function loadTasks(file) {
  if (!existsSync(file)) return []
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return (Array.isArray(parsed?.tasks) ? parsed.tasks : []).filter(validTask)
  } catch {
    // Keep the damaged file for the morning instead of silently overwriting it.
    renameSync(file, `${file}.corrupt-${Date.now()}`)
    return []
  }
}

function priorityOf(value) {
  const n = Math.round(Number(value))
  return Number.isFinite(n) ? Math.min(9, Math.max(1, n)) : 3
}

const seqOf = task => Number(task.id.slice(1)) || 0

export function briefTask(task) {
  const { id, type, key, from, to, priority, cause, status, attempts, createdAt, updatedAt, result } = task
  const { file = null, issueKey = null, reason = null, testFile = null } = task.payload ?? {}
  return { id, type, key, from, to, priority, cause, status, attempts, createdAt, updatedAt, payload: { file, issueKey, reason, testFile }, result }
}

/** @param {string} file @param {{ clock?: () => number }} [options] */
export function openBus(file, { clock = () => Date.now() } = {}) {
  const tasks = loadTasks(file)
  let seq = tasks.reduce((max, task) => Math.max(max, seqOf(task)), 0)
  const stamp = () => new Date(clock()).toISOString()
  const persist = () => writeAtomic(file, JSON.stringify({ version: 1, tasks }, null, 2))
  const find = id => tasks.find(task => task.id === id)

  function move(id, from, status, changes = {}) {
    const task = find(id)
    if (!task || !from.includes(task.status)) return null
    Object.assign(task, changes, { status, updatedAt: stamp() })
    persist()
    return task
  }

  function publish({ type, key, from = 'supervisor', to = 'supervisor', payload = {}, priority = 3, cause = '', parent = null, notBefore = null }) {
    if (!type || !key) throw new Error('A bus task needs a type and a key')
    if (tasks.some(task => task.type === type && task.key === String(key))) return null
    const at = stamp()
    const task = {
      id: 't' + ++seq, type, key: String(key), from, to, payload, priority: priorityOf(priority), cause: clip(cause, 200),
      parent, status: 'open', attempts: 0, createdAt: at, updatedAt: at, notBefore, result: null
    }
    tasks.push(task)
    persist()
    return task
  }

  function next(to = null, now = clock()) {
    const ready = tasks.filter(task => task.status === 'open' && (!to || task.to === to) && !(Date.parse(task.notBefore ?? '') > now))
    ready.sort((a, b) => (a.priority - b.priority) || (Date.parse(a.createdAt) - Date.parse(b.createdAt)) || (seqOf(a) - seqOf(b)))
    return ready[0] ?? null
  }

  const claim = id => move(id, ['open'], 'claimed', { attempts: (find(id)?.attempts ?? 0) + 1 })
  const complete = (id, result = null) => move(id, ['open', 'claimed'], 'done', { result })
  const fail = (id, result = null) => move(id, ['open', 'claimed'], 'failed', { result })
  const release = (id, result = null, notBefore = null) => move(id, ['claimed'], 'open', { result, notBefore })

  // After a crash, anything claimed but unfinished is run again: every handler is idempotent.
  function reclaim() {
    const stuck = tasks.filter(task => task.status === 'claimed')
    for (const task of stuck) Object.assign(task, { status: 'open', updatedAt: stamp() })
    if (stuck.length) persist()
    return stuck
  }

  function stats() {
    const count = status => tasks.filter(task => task.status === status).length
    const byType = {}
    for (const task of tasks) byType[task.type] = (byType[task.type] ?? 0) + 1
    return { total: tasks.length, open: count('open'), claimed: count('claimed'), done: count('done'), failed: count('failed'), byType }
  }

  return {
    tasks, publish, next, claim, complete, fail, release, reclaim, stats,
    open: () => tasks.filter(task => LIVE.has(task.status)),
    recent: (n = 12) => tasks.slice(-n).map(briefTask)
  }
}

// ---------- feedback rules (pure) ----------

function changedItems(before, after) {
  const prior = new Map(before.map(item => [item.key, item]))
  return after.filter(item => {
    const old = prior.get(item.key)
    return !old || old.status !== item.status || old.updatedAt !== item.updatedAt
  })
}

function rejection(item) {
  const review = item.verification?.stage === 'review'
  return {
    reason: review ? 'reviewer rejected fix' : 'fix broke tests',
    notes: clip(review ? item.review?.notes || 'Reviewer requested changes' : item.verification?.output || 'Isolated tests failed', 1200)
  }
}

function sonarTasks(item, tests) {
  const file = item.issue?.file
  const line = item.issue?.line
  if (!file) return []
  const stage = item.verification?.stage
  if (item.status === 'held' && (stage === 'review' || stage === 'tests') && (item.reopened ?? 0) < MAX_REOPENS) {
    const { reason, notes } = rejection(item)
    return [{
      type: 'tests.request', key: 'sonar:' + item.key, from: 'sonar', to: 'mutation', priority: 1,
      cause: `R1 ${reason} for ${file}:${line}`,
      payload: { file, line, issueKey: item.key, rule: item.issue.rule, reason, notes }
    }]
  }
  if (item.status === 'pending_approval' && isTestableTarget(file) && !tests.some(t => t.file === file)) {
    return [{
      type: 'tests.request', key: 'file:' + file, from: 'sonar', to: 'mutation', priority: 3,
      cause: `R2 fix ready for ${file}:${line}`,
      payload: { file, line, fixedIssue: item.key, reason: 'harden the fixed area' }
    }]
  }
  return []
}

function extendTasks(item) {
  const { killed = 0, total = 0 } = item.verification ?? {}
  return [{
    type: 'suite.extend', key: item.key, from: 'mutation', to: 'sonar', priority: 1,
    cause: `R3 tests for ${item.file} killed ${killed}/${total}`,
    payload: { file: item.file, testFile: item.testFile, itemKey: item.key, killed, total }
  }]
}

function retryTask(request, item, why) {
  const { file, issueKey, reason = 'rejected', notes = '' } = request.payload ?? {}
  const guard = item
    ? `New mutation-verified tests now guard ${file}: ${item.testFile} (killed ${item.verification?.killed ?? 0}/${item.verification?.total ?? 0} mutants). Make sure your fix keeps them passing.`
    : ''
  const hint = [notes ? `Your previous fix was held (${reason}): ${notes}` : '', guard].filter(Boolean).join('\n\n')
  return {
    type: 'sonar.retry', key: issueKey, from: 'mutation', to: 'sonar', priority: item ? 1 : 2, parent: request.id ?? null,
    cause: item ? `R3 stronger suite for ${file}` : `R3b second chance with feedback (${oneLine(why, 80)})`,
    payload: { issueKey, file, hint, withTests: Boolean(item), testFile: item?.testFile ?? null }
  }
}

// Decide how a tests.request ends, given the Mutation Hunter's queue item for that file (if any).
export function settleRequest(request, item, { reason = '' } = {}) {
  const ready = !reason && item?.status === 'pending_approval'
  const stage = item?.verification?.stage ? ` at ${item.verification.stage}` : ''
  const why = reason || (item ? `tests ${item.status}${stage}` : 'Mutation Hunter produced no tests')
  /** @type {object[]} */
  const tasks = ready ? extendTasks(item) : []
  if (request.payload?.issueKey) tasks.push(retryTask(request, ready ? item : null, why))
  const result = ready
    ? { testFile: item.testFile, killed: item.verification?.killed ?? 0, total: item.verification?.total ?? 0, itemKey: item.key }
    : { reason: why }
  return { ok: ready, result, tasks }
}

function unique(tasks) {
  const seen = new Set()
  return tasks.filter(task => {
    const id = task.type + '\n' + task.key
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

// Diff one lane's queue before/after a run and return the tasks to publish.
export function deriveTasks({ before = [], after = [], lane, request = null, tests = [] }) {
  const out = []
  for (const item of changedItems(before, after)) {
    if (lane === 'sonar') out.push(...sonarTasks(item, tests))
    else if (lane === 'mutation' && item.status === 'pending_approval') out.push(...extendTasks(item))
  }
  if (lane === 'mutation' && request) {
    out.push(...settleRequest(request, after.find(item => item.file === request.payload?.file)).tasks)
  }
  return unique(out)
}

// ---------- regression drafts (R5) ----------

export function regressionTestSource({ input, expected, after }) {
  const basket = JSON.stringify(input)
  return [
    "import { test } from 'node:test'",
    "import assert from 'node:assert/strict'",
    "import price from '../sample/pricing.js'",
    '',
    '// Drafted by the TNM.ai Night Shift supervisor (no model call) from a Counterexample Patrol witness:',
    `// a refactor returned ${JSON.stringify(after)} for this basket; the original rule returns ${JSON.stringify(expected)}.`,
    `test('pricing keeps the original price for patrol counterexample ${basket.replace(/'/g, '')}', () => {`,
    `  assert.equal(price(${basket}), ${JSON.stringify(expected)})`,
    '})',
    ''
  ].join('\n')
}

// ---------- morning narratives ----------

const sha7 = sha => String(sha ?? '').slice(0, 7)
const capital = text => text.charAt(0).toUpperCase() + text.slice(1)
const killedText = result => `killed ${result?.killed ?? 0}/${result?.total ?? 0}`

function itemOutcome(item) {
  if (!item) return 'item missing'
  if (item.status === 'pending_approval') return 'draft ready'
  if (item.status === 'held') return `held again (${item.verification?.stage ?? 'unknown'})`
  if (item.status === 'deferred') return 'retry due'
  return item.status.replace(/_/g, ' ')
}

function retrySteps(retry, item) {
  if (!retry) return []
  if (retry.status === 'failed') return [`Sonar Fixer retry refused (${oneLine(retry.result?.reason, 100)})`]
  if (retry.status !== 'done') return ['Sonar Fixer retry queued']
  return [retry.payload?.withTests ? 'Sonar Fixer retried with stronger suite' : 'Sonar Fixer retried with reviewer feedback', itemOutcome(item)]
}

function rejectionLoop(request, retry, item) {
  const { file, line, reason = 'fix rejected' } = request.payload
  const steps = [`${capital(reason)} for ${file}:${line}`]
  if (request.status === 'done') steps.push(`Mutation Hunter wrote tests (${killedText(request.result)})`)
  else if (request.status === 'failed') steps.push(`Mutation Hunter added no tests (${oneLine(request.result?.reason, 100)})`)
  else steps.push('waiting for Mutation Hunter')
  return [...steps, ...retrySteps(retry, item)].join(' → ')
}

function hardenLine(request) {
  const head = `Fix ready for ${request.payload.file} → `
  if (request.status === 'done') return head + (request.result?.reused ? `already guarded by ${request.result.testFile}` : `Mutation Hunter hardened tests (${killedText(request.result)})`)
  if (request.status === 'failed') return head + `no extra tests (${oneLine(request.result?.reason, 100)})`
  return head + 'queued for Mutation Hunter'
}

function extendLine(task) {
  const { file, testFile } = task.payload
  const tail = task.status === 'done' ? "added to Sonar Fixer's verification suite" : task.status === 'failed' ? `not added (${oneLine(task.result?.reason, 100)})` : 'pending'
  return `Mutation Hunter's ${testFile} for ${file} (${killedText(task.payload)}) → ${tail}`
}

function interlockLine(task) {
  const head = `Sentinel: suite failed on main ${sha7(task.payload.sha)} → Sonar Fixer and Mutation Hunter paused`
  if (task.result?.liftedBy) return `${head} → lifted when ${sha7(task.result.liftedBy)} passed`
  if (task.result?.supersededBy) return `${head} → superseded by ${sha7(task.result.supersededBy)}`
  return task.status === 'failed' ? `${head} → interlock error (${oneLine(task.result?.reason, 100)})` : `${head} (still on)`
}

function regressionLine(task) {
  const { input, before, after } = task.payload
  const head = `Patrol counterexample ${JSON.stringify(input)} (original ${before}, refactor ${after})`
  if (task.status === 'done') return `${head} → regression test drafted: test/${task.result?.testFile ?? REGRESSION_TEST}`
  return `${head} → ${task.status === 'failed' ? `no draft (${oneLine(task.result?.reason, 100)})` : 'drafting'}`
}

export function loopNarratives(tasks, { sonar = [] } = {}) {
  const retries = new Map(tasks.filter(t => t.type === 'sonar.retry').map(t => [t.key, t]))
  const lines = []
  for (const task of tasks) {
    if (task.type === 'tests.request' && task.payload?.issueKey) {
      lines.push(rejectionLoop(task, retries.get(task.payload.issueKey), sonar.find(i => i.key === task.payload.issueKey)))
    } else if (task.type === 'tests.request') lines.push(hardenLine(task))
    else if (task.type === 'suite.extend') lines.push(extendLine(task))
    else if (task.type === 'interlock') lines.push(interlockLine(task))
    else if (task.type === 'regression') lines.push(regressionLine(task))
  }
  return lines
}
