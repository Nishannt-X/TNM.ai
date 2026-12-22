// TNM.ai Night Shift supervisor: one durable process that runs the whole crew for N hours.
//
//   node src/night-shift.mjs RUN_NAME [--hours 6] [--tick-ms 300000] [--heartbeat-ms 60000]
//
// Lanes (each tick):
//   scout      fetch origin/main, export an exact snapshot of the analyzed commit
//   sentinel   run the full test suite whenever main moves
//   sonar      Sonar Fixer: SonarQube issue -> Tirion repair -> isolated verify -> Tirion review -> appeal
//   mutation   Mutation Hunter: coverage gap -> Tirion writes tests -> must kill planted mutants
//   patrol     Counterexample: Tirion refactors the pricing rule once, then one 8,400-basket audit per tick
// Re-running the same command resumes every lane from its Omega checkpoints.
import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { runCrew, save } from './crew.mjs'
import { auditBatch } from './patrol.mjs'
import { hasNestedTernary, prove } from './proof.mjs'
import { listProjectIssues } from './sonar.mjs'
import { buildTestPrompt, runTestGapCycle } from './testgap.mjs'
import { buildRepairPrompt, buildReviewPrompt, loadQueue, runTriageCycle, verifyCandidate } from './triage.mjs'
import { ask, configureRouter, repair as pricingRepair, routerStatus, scout as pricingScout } from './worker.mjs'

const exec = promisify(execFile)
const repoDir = resolve(import.meta.dirname, '..')
const PATROL_BATCHES = 73
const SHA = /^[0-9a-f]{40}$/

export function parseArgs(argv) {
  const name = argv[0]
  if (!name || !/^[\w-]{1,80}$/.test(name)) {
    throw new Error('Usage: node src/night-shift.mjs RUN_NAME [--hours 6] [--tick-ms 300000] [--heartbeat-ms 60000] [--no-patrol]')
  }
  const opts = { name, hours: 6, tickMs: 300000, heartbeatMs: 60000, patrol: true, project: process.env.SONAR_PROJECT_KEY || 'Nishannt-X_TNM.ai' }
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--hours') opts.hours = Number(argv[++i])
    else if (flag === '--tick-ms') opts.tickMs = Number(argv[++i])
    else if (flag === '--heartbeat-ms') opts.heartbeatMs = Number(argv[++i])
    else if (flag === '--no-patrol') opts.patrol = false
    else throw new Error('Unknown flag ' + flag)
  }
  if (!(opts.hours > 0 && opts.tickMs >= 1000 && opts.heartbeatMs >= 1000)) throw new Error('Invalid timing flags')
  return opts
}

// Alternate the model-heavy lanes to spread Tirion usage across the night; the other lane takes over when one has no work.
export function laneOrder(cycle) {
  return cycle % 2 === 1 ? ['sonar', 'mutation'] : ['mutation', 'sonar']
}

export function summarizeQueue(items) {
  const counts = { total: items.length }
  for (const item of items) counts[item.status] = (counts[item.status] ?? 0) + 1
  return counts
}

function readRows(file) {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(line => {
    try { return [JSON.parse(line)] } catch { return [] }
  })
}

export function crewStats(rows) {
  const heartbeats = rows.filter(r => r.event === 'heartbeat')
  const resumes = rows.filter(r => r.role === 'shift' && r.event === 'resume')
  const calls = rows.filter(r => r.role === 'tirion' && r.event === 'call')
  const failovers = rows.filter(r => r.role === 'tirion' && r.event === 'failover')
  const batches = rows.filter(r => r.role === 'patrol' && r.event === 'batch')
  const mismatches = rows.filter(r => r.role === 'patrol' && r.event === 'mismatch')
  const omega = rows.filter(r => r.role === 'omega')
  const times = rows.map(r => Date.parse(r.at)).filter(Number.isFinite)
  let maxGapMs = 0
  for (let i = 1; i < times.length; i++) maxGapMs = Math.max(maxGapMs, times[i] - times[i - 1])
  return {
    spanMs: times.length ? times.at(-1) - times[0] : 0,
    maxGapMs,
    heartbeats: heartbeats.length,
    resumes: resumes.length,
    downtimeMs: resumes.reduce((sum, r) => sum + (r.data?.gapMs ?? 0), 0),
    tirionCalls: calls.length,
    inputTokens: calls.reduce((s, r) => s + (r.data?.inputTokens ?? 0), 0),
    outputTokens: calls.reduce((s, r) => s + (r.data?.outputTokens ?? 0), 0),
    costUsd: Math.round(calls.reduce((s, r) => s + (r.data?.costUsd ?? 0), 0) * 100) / 100,
    failovers: failovers.length,
    failoverKinds: [...new Set(failovers.map(r => r.data?.kind))].filter(Boolean),
    patrolBatches: batches.length,
    basketsChecked: batches.at(-1)?.data?.total ?? 0,
    mismatches: mismatches.length,
    omegaCheckpoints: omega.filter(r => r.event !== 'resume').length,
    omegaResumes: omega.filter(r => r.event === 'resume').length,
    errors: rows.filter(r => r.event === 'error').map(r => ({ at: r.at, role: r.role, message: r.data?.message }))
  }
}

// Pick the most informative line from a test/syntax failure instead of a trailing "Node.js vXX" banner.
export function failureLine(output) {
  const lines = String(output ?? '').split('\n').map(l => l.trim()).filter(l => l && !/^Node\.js v\d/.test(l) && !/^\^+$/.test(l))
  return (lines.find(l => /(Error|error:|not ok|AssertionError|expected|survivor)/i.test(l)) ?? lines.at(-1) ?? 'no output').slice(0, 200)
}

const hours = ms => (ms / 3600000).toFixed(2)
const minutes = ms => Math.round(ms / 60000)

export function renderMorningReport({ name, project, state, stats, sonar, tests, patrol, router, now = Date.now() }) {
  const ready = [...sonar, ...tests].filter(i => i.status === 'pending_approval')
  const held = [...sonar, ...tests].filter(i => i.status === 'held')
  const deferred = [...sonar, ...tests].filter(i => i.status === 'deferred')
  const status = state.ended ? 'Shift complete' : 'Shift in progress'
  const lines = [
    `# TNM.ai Night Shift — morning report (${name})`,
    '',
    `**${status}.** Started ${new Date(state.started).toISOString()}, ${state.ended ? 'ended ' + new Date(state.ended).toISOString() : 'last update ' + new Date(now).toISOString()}.`,
    `Observed span **${hours(stats.spanMs)} h** · longest silence **${minutes(stats.maxGapMs)} min** · heartbeats **${stats.heartbeats}** · restarts **${stats.resumes}** (downtime ${minutes(stats.downtimeMs)} min).`,
    '',
    '## TL;DR',
    '',
    `- **${ready.length}** verified draft(s) waiting for your approval (${sonar.filter(i => i.status === 'pending_approval').length} SonarQube fixes, ${tests.filter(i => i.status === 'pending_approval').length} mutation-proven test files).`,
    `- **${held.length}** held, **${deferred.length}** deferred for retry. Nothing was pushed or merged.`,
    `- Counterexample patrol: **${stats.patrolBatches}/${PATROL_BATCHES}** batches, **${stats.basketsChecked.toLocaleString('en-US')}** baskets, **${stats.mismatches}** mismatches.${patrol?.state === 'rejected' ? ' Refactor rejected: ' + (patrol.reason ?? '') : ''}`,
    `- Tirion: **${stats.tirionCalls}** calls, ${stats.inputTokens.toLocaleString('en-US')} in / ${stats.outputTokens.toLocaleString('en-US')} out tokens, ~$${stats.costUsd.toFixed(2)} metered equivalent. Failovers: ${stats.failovers}${stats.failoverKinds.length ? ' (' + stats.failoverKinds.join(', ') + ')' : ''}.`,
    `- Omega: **${stats.omegaCheckpoints}** durable checkpoints, **${stats.omegaResumes}** workflow resumes.`,
    '',
    '## Ready for review',
    ''
  ]
  if (!ready.length) lines.push('_Nothing passed every gate tonight._', '')
  for (const item of ready) {
    if (item.kind === 'tests') {
      lines.push(`- 🧪 \`${item.testFile}\` for \`${item.file}\` — killed **${item.verification?.killed}/${item.verification?.total}** planted mutants. Patch: \`${item.patchFile}\``)
    } else {
      lines.push(`- 🔧 ${item.issue.rule} (${item.issue.severity}) \`${item.issue.file}:${item.issue.line}\` — tests passed in isolation, reviewer **${item.review?.verdict ?? 'n/a'}** (risk ${item.review?.risk ?? 'n/a'}). Patch: \`${item.patchFile}\``)
    }
  }
  lines.push('', '## What went wrong (honest log)', '')
  const problems = []
  for (const item of held) {
    const label = item.kind === 'tests' ? `tests for \`${item.file}\`` : `${item.issue?.rule} \`${item.issue?.file}:${item.issue?.line}\``
    const why = item.verification?.stage === 'review' ? `reviewer requested changes: ${item.review?.notes ?? ''}` : `${item.verification?.stage}: ${failureLine(item.verification?.output)}`
    problems.push(`- Held ${label} — ${why.slice(0, 240)}`)
  }
  for (const item of deferred) {
    const label = item.kind === 'tests' ? `tests for \`${item.file}\`` : `${item.issue?.rule} \`${item.issue?.file}:${item.issue?.line}\``
    problems.push(`- Deferred ${label} — attempt ${item.attempts}, retry after ${item.retryAfter}`)
  }
  if (stats.resumes) problems.push(`- The shift restarted ${stats.resumes} time(s); ${minutes(stats.downtimeMs)} min unobserved. Omega resumed in-flight workflows from checkpoints.`)
  if (stats.failovers) problems.push(`- Tirion failed ${stats.failovers} time(s): ${stats.failoverKinds.join(', ')}. Items were deferred, not dropped.`)
  for (const error of stats.errors.slice(-8)) problems.push(`- ${error.at} ${error.role} error: ${String(error.message ?? '').slice(0, 200)}`)
  if (stats.maxGapMs > 6 * 60000) problems.push(`- Longest log silence was ${minutes(stats.maxGapMs)} min (expected ≤ 6).`)
  lines.push(...(problems.length ? problems : ['- Nothing. Every lane ran on schedule.']), '')
  lines.push('## Tirion routes', '')
  for (const route of router.routes) lines.push(`- \`${route.id}\`: ${route.parkedUntil ? `parked (${route.reason}) until ${route.parkedUntil}` : 'available'}`)
  lines.push('', `Project \`${project}\`. Drafts live in \`runs/${name}/drafts/\`; approve or reject them in the console. Approval never pushes or merges.`, '')
  return lines.join('\n')
}

export function renderDigest({ name, stats, sonar, tests, state }) {
  const ready = [...sonar, ...tests].filter(i => i.status === 'pending_approval').length
  const held = [...sonar, ...tests].filter(i => i.status === 'held').length
  return [
    `🌙 *TNM.ai Night Shift* \`${name}\` — ${state.ended ? 'done' : 'running'} after ${hours(stats.spanMs)} h`,
    `✅ ${ready} drafts ready · ⏸ ${held} held · 🔁 ${stats.resumes} restarts survived`,
    `🧮 ${stats.basketsChecked.toLocaleString('en-US')} baskets audited, ${stats.mismatches} mismatches · 🤖 ${stats.tirionCalls} Tirion calls`,
    held ? '⚠️ Read "What went wrong" in morning-report.md before approving.' : ''
  ].filter(Boolean).join('\n')
}

async function git(args, timeout = 60000) {
  const { stdout } = await exec('/usr/bin/git', args, { cwd: repoDir, timeout, env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME } })
  return stdout.trim()
}

async function snapshot(dir, sha) {
  if (!SHA.test(sha)) throw new Error('Invalid main SHA')
  const target = join(dir, 'base', sha)
  if (existsSync(join(target, '.complete'))) return target
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  await exec('/bin/sh', ['-c', '/usr/bin/git archive --format=tar "$1" | /usr/bin/tar -x -C "$2"', 'sh', sha, target], { cwd: repoDir, timeout: 60000 })
  const modules = join(repoDir, 'node_modules')
  if (existsSync(modules)) symlinkSync(modules, join(target, 'node_modules'))
  writeFileSync(join(target, '.complete'), sha)
  return target
}

async function runSuite(baseDir) {
  try {
    const { stdout } = await exec(process.execPath, ['--test', 'test/*.test.mjs'], { cwd: baseDir, env: { PATH: '/usr/bin:/bin', HOME: baseDir }, timeout: 240000, maxBuffer: 4 << 20 })
    const pass = /# pass (\d+)/.exec(stdout)?.[1]
    return { ok: true, pass: Number(pass ?? 0), fail: 0 }
  } catch (error) {
    const out = String(error.stdout ?? '')
    return { ok: false, pass: Number(/# pass (\d+)/.exec(out)?.[1] ?? 0), fail: Number(/# fail (\d+)/.exec(out)?.[1] ?? 0) }
  }
}

function writeAtomic(file, body) {
  writeFileSync(file + '.tmp', body, { mode: 0o600 })
  renameSync(file + '.tmp', file)
}

const defaultDeps = { git, snapshot, runSuite, runTriageCycle, runTestGapCycle, runCrew, auditBatch, listProjectIssues, ask, scout: pricingScout, repair: pricingRepair, runsDir: join(repoDir, 'runs'), signals: true }

/** @param {string[]} argv @param {Partial<typeof defaultDeps>} [overrides] */
export async function runShift(argv, overrides = {}) {
  const deps = { ...defaultDeps, ...overrides }
  const opts = parseArgs(argv)
  const dir = join(deps.runsDir, opts.name)
  mkdirSync(dir, { recursive: true })
  const metaFile = join(dir, 'shift.json')
  const logFile = join(dir, 'night-shift.jsonl')
  const config = { mode: 'crew', project: opts.project, hours: opts.hours, tickMs: opts.tickMs, patrol: opts.patrol }
  const prior = existsSync(metaFile) ? JSON.parse(readFileSync(metaFile, 'utf8')) : null
  if (prior && JSON.stringify(prior.config) !== JSON.stringify(config)) throw new Error('Run settings changed; use a fresh run name')
  if (prior?.ended) {
    console.log('Shift already ended at', new Date(prior.ended).toISOString())
    return
  }
  const state = prior ?? { config, started: Date.now(), cycle: 0, mainSha: null, patrol: { state: 'pending', batches: 0 }, boots: 0 }
  state.boots = (state.boots ?? 0) + 1
  save(metaFile, state)

  function log(role, event, data = {}) {
    const at = new Date().toISOString()
    appendFileSync(logFile, JSON.stringify({ at, role, event, data }) + '\n')
    appendFileSync(join(dir, 'night-shift.log'), [at, role, event, JSON.stringify(data)].join(' ') + '\n')
    console.log(at, role, event, JSON.stringify(data))
  }

  configureRouter({ stateFile: join(dir, 'router.json'), onEvent: (event, data) => log('tirion', event, data) })

  if (prior) {
    const last = readRows(logFile).at(-1)
    const gapMs = last ? Date.now() - Date.parse(last.at) : 0
    log('shift', 'resume', { boot: state.boots, cycle: state.cycle, gapMs, lastEvent: last ? `${last.role} ${last.event}` : null })
  } else {
    log('shift', 'start', { mode: 'crew', project: opts.project, hours: opts.hours, tickMs: opts.tickMs, lanes: ['scout', 'sentinel', 'sonar', 'mutation', opts.patrol ? 'patrol' : null].filter(Boolean) })
  }

  const deadline = state.started + opts.hours * 3600000
  const lane = { current: 'idle', since: Date.now() }
  const setLane = name => { lane.current = name; lane.since = Date.now() }

  function writeOutputs() {
    const rows = readRows(logFile)
    const stats = crewStats(rows)
    const sonar = loadQueue(join(dir, 'queue.json'))
    const tests = loadQueue(join(dir, 'tests-queue.json'))
    const router = routerStatus()
    const input = { name: opts.name, project: opts.project, state, stats, sonar, tests, patrol: state.patrol, router }
    writeAtomic(join(dir, 'morning-report.md'), renderMorningReport(input))
    writeAtomic(join(dir, 'morning-digest.txt'), renderDigest(input) + '\n')
    writeAtomic(join(dir, 'crew.json'), JSON.stringify({
      name: opts.name, started: state.started, deadline, ended: state.ended ?? null, cycle: state.cycle, mainSha: state.mainSha,
      lane, patrol: state.patrol, stats, router, sonar: summarizeQueue(sonar), tests: summarizeQueue(tests), updated: Date.now()
    }, null, 2))
  }

  const heartbeat = setInterval(() => {
    const status = routerStatus()
    log('shift', 'heartbeat', { cycle: state.cycle, lane: lane.current, laneForS: Math.round((Date.now() - lane.since) / 1000), remainingMin: Math.max(0, Math.round((deadline - Date.now()) / 60000)), tirionCalls: status.usage.calls, parked: status.routes.filter(r => r.parkedUntil).map(r => r.id) })
    try { writeOutputs() } catch (error) { log('report', 'error', { message: String(error.message).slice(0, 200) }) }
  }, opts.heartbeatMs)

  let stopping = false
  for (const signal of deps.signals ? ['SIGINT', 'SIGTERM'] : []) {
    process.on(signal, () => {
      if (stopping) return
      stopping = true
      log('shift', 'stopping', { signal, cycle: state.cycle })
      clearInterval(heartbeat)
      process.exit(130)
    })
  }

  const sonarWorkers = sourceDir => ({
    listIssues: (proj, options) => deps.listProjectIssues(proj, { ...options, token: process.env.SONAR_TOKEN || '' }),
    repair: input => deps.ask(buildRepairPrompt(input), { role: 'repair' }),
    review: input => deps.ask(buildReviewPrompt(input), { role: 'review' }),
    verify: input => verifyCandidate({ repoDir: sourceDir, modulesDir: join(repoDir, 'node_modules'), ...input })
  })
  const testWorkers = { writeTests: input => deps.ask(buildTestPrompt(input), { role: 'tests' }) }

  async function patrolLane() {
    const pdir = join(dir, 'patrol')
    mkdirSync(pdir, { recursive: true })
    const source = readFileSync(join(repoDir, 'sample/pricing.js'), 'utf8')
    const contract = JSON.parse(readFileSync(join(repoDir, 'sample/contract.json'), 'utf8'))
    if (state.patrol.state === 'pending' || state.patrol.state === 'repairing') {
      state.patrol.state = 'repairing'
      save(metaFile, state)
      setLane('patrol:repair')
      const job = { source, issue: { key: 'sample', rule: 'javascript:S3358', line: 4 }, contract, mode: 'crew' }
      const result = await deps.runCrew(pdir, job, { scout: deps.scout, repair: deps.repair, prove }, (role, event, data) => log(role, event, data))
      const ok = result.ok && !hasNestedTernary(result.candidate, contract) && (await prove(source, result.candidate, contract)).ok
      if (!ok) {
        state.patrol = { state: 'rejected', batches: 0, reason: result.witness ? 'counterexample ' + JSON.stringify(result.witness.input) : 'candidate failed contract' }
        log('release', 'held', { lane: 'patrol', reason: state.patrol.reason })
      } else {
        writeAtomic(join(pdir, 'candidate.js'), result.candidate)
        state.patrol = { state: 'auditing', batches: 0 }
        log('patrol', 'candidate', { contractBaskets: result.checked })
      }
      save(metaFile, state)
      return
    }
    if (state.patrol.state !== 'auditing' || state.patrol.batches >= PATROL_BATCHES) return
    setLane('patrol:audit')
    const candidate = readFileSync(join(pdir, 'candidate.js'), 'utf8')
    const index = state.patrol.batches
    const result = await deps.auditBatch(pdir, source, candidate, index)
    state.patrol.batches = index + 1
    state.patrol.checked = (state.patrol.checked ?? 0) + result.checked
    if (!result.ok) state.patrol.state = 'mismatch'
    else if (state.patrol.batches === PATROL_BATCHES) state.patrol.state = 'passed'
    save(metaFile, state)
    log('patrol', result.ok ? 'batch' : 'mismatch', { index, ok: result.ok, checked: result.checked, witness: result.witness, total: state.patrol.checked })
  }

  async function guarded(name, fn) {
    try {
      await fn()
    } catch (error) {
      log(name, 'error', { message: String(error?.message ?? error).slice(0, 300), kind: error?.kind ?? null })
    } finally {
      setLane('idle')
    }
  }

  while (Date.now() < deadline && !stopping) {
    const tickStart = Date.now()
    state.cycle++
    save(metaFile, state)
    log('shift', 'cycle', { index: state.cycle, remainingMin: Math.round((deadline - Date.now()) / 60000) })
    let baseDir = null

    await guarded('scout', async () => {
      setLane('scout')
      await deps.git(['fetch', 'origin', 'main', '--quiet'])
      const sha = await deps.git(['rev-parse', 'origin/main'])
      baseDir = await deps.snapshot(dir, sha)
      if (sha !== state.mainSha) {
        log('scout', 'main_moved', { from: state.mainSha, to: sha })
        state.mainSha = sha
        save(metaFile, state)
        setLane('sentinel')
        const suite = await deps.runSuite(baseDir)
        log('sentinel', suite.ok ? 'suite_passed' : 'suite_failed', { sha, ...suite })
      }
    })

    if (baseDir && !stopping) {
      const lanes = {
        sonar: async () => {
          const result = await deps.runTriageCycle({ dir, repoDir, sourceDir: baseDir, project: opts.project, expectedSha: state.mainSha, maxIssues: 1, workers: sonarWorkers(baseDir), log })
          return result?.processed ?? 0
        },
        mutation: async () => {
          const result = await deps.runTestGapCycle({ dir, baseDir, modulesDir: join(repoDir, 'node_modules'), workers: testWorkers, log, maxTargets: 1, coverage: undefined })
          return result?.processed ?? 0
        }
      }
      for (const name of laneOrder(state.cycle)) {
        let processed = 0
        await guarded(name, async () => {
          setLane(name)
          processed = await lanes[name]()
        })
        if (processed > 0 || stopping) break
        log('shift', 'handoff', { from: name, reason: 'no work due' })
      }
    }

    if (opts.patrol && !stopping) await guarded('patrol', patrolLane)
    try { writeOutputs() } catch (error) { log('report', 'error', { message: String(error.message).slice(0, 200) }) }
    const wait = Math.max(0, Math.min(tickStart + opts.tickMs, deadline) - Date.now())
    if (wait > 0) await sleep(wait)
  }

  clearInterval(heartbeat)
  state.ended = Date.now()
  save(metaFile, state)
  log('shift', 'ended', { started: new Date(state.started).toISOString(), cycles: state.cycle, boots: state.boots })
  writeOutputs()
  for (const entry of existsSync(join(dir, 'base')) ? readdirSync(join(dir, 'base'), { withFileTypes: true }) : []) {
    if (entry.isDirectory() && entry.name !== state.mainSha) rmSync(join(dir, 'base', entry.name), { recursive: true, force: true })
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runShift(process.argv.slice(2)).catch(error => {
    console.error('night-shift failed:', error.message)
    process.exitCode = 1
  })
}
