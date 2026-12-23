// The strong crew: agents with real tools build, break, fix and test a target app all night on their own branch.
//
//   node src/night-crew.mjs RUN_NAME [--base REF] [--hours 6] [--pace-ms 0] [--heartbeat-ms 60000] [--no-push]
//
// One job at a time: Scout chooses it, src/package.mjs carries it through the make room, the check room and repair, and
// accepted work is committed and pushed to night/RUN_NAME. A bug that was fixed on the way becomes a rule for a person to
// approve, and every later job must pass the approved rules. main is never touched. Re-running the command resumes.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { mutationScore, provesFix, runNode, runShopSuite, verifyJob, weakestModule } from './checks.mjs'
import { openContracts } from './contracts.mjs'
import { activeAgent, agentRows, renderNightDigest, renderNightReport } from './night-report.mjs'
import { runPackage } from './package.mjs'
import { candidates, followUp } from './planner.mjs'
import { chooseJob } from './scout.mjs'
import { ciStatus, ensureDraft, sonarStatus } from './remote.mjs'
import { makeNewFilePatch, parseLcov, summarizeCoverage } from './testgap.mjs'
import { agent, ask, configureRouter, routerStatus } from './worker.mjs'
import { applyToCopy, git, openIntegration } from './workspace.mjs'

const repoDir = resolve(import.meta.dirname, '..')
const LAST_START_MS = 10 * 60000
const POLL_MS = 90000
const MAX_ERRORS = 3
const WAITING = new Set(['quota', 'rate_limit'])
const TEST_FILE = /^shop-[\w-]+\.test\.mjs$/

export function parseArgs(argv) {
  const opts = { name: argv[0], base: 'origin/main', hours: 6, paceMs: 0, heartbeatMs: 60000, push: true, repo: 'Nishannt-X/TNM.ai', project: 'Nishannt-X_TNM.ai' }
  if (!/^[\w-]{1,60}$/.test(opts.name ?? '')) throw new Error('Usage: node src/night-crew.mjs RUN_NAME [--base REF] [--hours 6] [--pace-ms 0] [--heartbeat-ms 60000] [--no-push]')
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--no-push') opts.push = false
    else if (flag === '--base') opts.base = argv[++i]
    else if (flag === '--hours') opts.hours = Number(argv[++i])
    else if (flag === '--pace-ms') opts.paceMs = Number(argv[++i])
    else if (flag === '--heartbeat-ms') opts.heartbeatMs = Number(argv[++i])
    else throw new Error('Unknown flag ' + flag)
  }
  if (!/^[\w][\w./-]{0,100}$/.test(opts.base ?? '') || !(opts.hours > 0) || !(opts.paceMs >= 0) || !(opts.heartbeatMs >= 100)) throw new Error('Invalid flags')
  return opts
}

const sha = text => createHash('sha256').update(text).digest('hex').slice(0, 12)
function save(file, body) {
  writeFileSync(file + '.tmp', body, { mode: 0o600 })
  renameSync(file + '.tmp', file)
}

export function shopModules(dir) {
  return readdirSync(join(dir, 'shop')).filter(file => /^[\w-]+\.mjs$/.test(file) && file !== 'errors.mjs').map(file => 'shop/' + file).sort()
}

export function hashesOf(dir) {
  return Object.fromEntries(shopModules(dir).map(file => [file, sha(readFileSync(join(dir, file), 'utf8'))]))
}

// Modules whose score may have moved: changed ones, and the ones imported by changed tests.
export function affectedModules(dir, files) {
  const out = new Set()
  for (const { path } of files) {
    if (path.startsWith('shop/')) out.add(path)
    else if (existsSync(join(dir, path))) {
      for (const match of readFileSync(join(dir, path), 'utf8').matchAll(/\.\.\/(shop\/[\w-]+\.mjs)/g)) out.add(match[1])
    }
  }
  return shopModules(dir).filter(file => out.has(file))
}

async function coverageOf(dir, scratch, modulesDir) {
  const work = join(scratch, 'coverage')
  await applyToCopy({ from: dir, to: work, patch: '', modulesDir })
  const files = readdirSync(join(work, 'test')).filter(file => TEST_FILE.test(file)).map(file => 'test/' + file)
  await runNode(['--test', '--experimental-test-coverage', '--test-coverage-include=shop/**', '--test-reporter=lcov', '--test-reporter-destination=lcov.info', ...files], { cwd: work, timeoutMs: 120000 })
  const report = join(work, 'lcov.info')
  return existsSync(report) ? summarizeCoverage(parseLcov(readFileSync(report, 'utf8'), { root: [work] })).pct : null
}

const defaults = {
  repoDir, runsDir: join(repoDir, 'runs'), signals: true, pollMs: POLL_MS, lastStartMs: LAST_START_MS, sleep,
  openIntegration, openContracts, runPackage, verifyJob, weakestModule, provesFix, mutationScore, runShopSuite, coverageOf, ciStatus, ensureDraft, sonarStatus, agent, ask, chooseJob
}

/** @param {string[]} argv @param {Partial<typeof defaults>} [overrides] */
export async function runNight(argv, overrides = {}) {
  const deps = { ...defaults, ...overrides }
  const opts = parseArgs(argv)
  const dir = join(deps.runsDir, opts.name)
  const branch = 'night/' + opts.name
  const modulesDir = join(deps.repoDir, 'node_modules')
  const file = name => join(dir, name)
  mkdirSync(dir, { recursive: true })
  const config = { base: opts.base, hours: opts.hours, paceMs: opts.paceMs, push: opts.push }
  const prior = existsSync(file('shift.json')) ? JSON.parse(readFileSync(file('shift.json'), 'utf8')) : null
  if (prior && JSON.stringify(prior.config) !== JSON.stringify(config)) throw new Error('Run settings changed; use a fresh run name')
  if (prior?.ended) return prior
  const state = prior ?? {
    config, version: 2, name: opts.name, target: 'Corner Shop', branch, started: Date.now(), ended: null, cycle: 0, boots: 0, pr: null, headSha: null, pushedSha: null,
    current: null, jobs: [], bugs: [], checked: {}, skips: {}, scores: {}, before: null, now: null, ci: null, sonar: null, lastStart: 0, localOnly: null,
    counts: { planned: 0, reviews: 0, approvals: 0, checks: 0, tested: 0, commits: 0, reverts: 0 },
    stats: { tirionCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, waits: 0, waitedMin: 0, restarts: 0, omegaCheckpoints: 0, omegaResumes: 0, heartbeats: 0 }
  }
  state.boots++
  const deadline = state.started + opts.hours * 3600000
  const persist = () => save(file('shift.json'), JSON.stringify(state))

  function log(role, event, data = {}) {
    const at = new Date().toISOString()
    appendFileSync(file('night-shift.jsonl'), JSON.stringify({ at, role, event, data }) + '\n')
    appendFileSync(file('night-shift.log'), `${at} ${role} ${event} ${JSON.stringify(data)}\n`)
    console.log(at, role, event, JSON.stringify(data))
  }

  function outputs() {
    persist()
    const mine = contracts.all().filter(contract => contract.run === opts.name || contract.commits[opts.name])
    const { config: _config, scores: _scores, pushed: _pushed, skips: _skips, checked: _checked, lastStart: _lastStart, ...shown } = state
    const jobs = state.jobs.map(({ patch: _patch, ...job }) => job)
    const bugs = state.bugs.map(({ patch: _patch, unfixedDir: _unfixed, ...bug }) => bug)
    save(file('crew.json'), JSON.stringify({
      ...shown, jobs, bugs, contracts: mine.map(({ testSource: _source, memoryId: _memory, ...contract }) => contract), deadline, agents: agentRows(state), router: routerStatus(), updated: Date.now(),
      current: state.current && { jobId: state.current.job.id, agent: activeAgent(state.current), title: state.current.title, step: state.current.step, since: state.current.since, trail: state.current.trail ?? [] }
    }, null, 2))
    save(file('morning-report.md'), renderNightReport({ ...state, contracts: mine }))
    save(file('morning-digest.txt'), renderNightDigest({ ...state, contracts: mine }))
  }

  configureRouter({
    stateFile: file('router.json'),
    onEvent(event, data) {
      if (event === 'call') {
        state.stats.tirionCalls++
        for (const key of ['inputTokens', 'outputTokens', 'costUsd']) state.stats[key] += data[key] ?? 0
      }
      log('tirion', event, data)
    }
  })

  if (prior) {
    const lines = existsSync(file('night-shift.jsonl')) ? readFileSync(file('night-shift.jsonl'), 'utf8').trim().split('\n') : []
    const last = lines.length ? JSON.parse(lines.at(-1)) : null
    state.stats.restarts++
    log('shift', 'resume', { boot: state.boots, gapMs: last ? Date.now() - Date.parse(last.at) : 0, job: state.current?.job.id ?? null, step: state.current?.step ?? null })
  } else {
    log('shift', 'start', { mode: 'crew', target: state.target, hours: opts.hours, branch, base: opts.base, paceMs: opts.paceMs })
  }
  persist()

  const heartbeat = setInterval(() => {
    state.stats.heartbeats++
    log('shift', 'heartbeat', { job: state.current?.job?.id ?? null, step: state.current?.step ?? 'idle', remainingMin: Math.max(0, Math.round((deadline - Date.now()) / 60000)) })
    try { outputs() } catch (error) { log('report', 'error', { message: message(error) }) }
  }, opts.heartbeatMs)
  if (deps.signals) {
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { log('shift', 'stopping', { signal }); process.exit(130) })
  }

  const contracts = deps.openContracts({ dir: join(deps.runsDir, '.contracts') })
  const integration = await deps.openIntegration({ repoDir: deps.repoDir, dir: file('integration'), branch, baseRef: opts.base })
  const backlog = JSON.parse(readFileSync(join(integration.dir, 'shop/backlog.json'), 'utf8'))
  state.headSha = await integration.head()

  const step = name => { if (state.current) { state.current.step = name; persist() } }

  // Every stop of the job is written down when it starts and when it ends. The console draws and replays exactly this.
  function jobLog(role, event, data = {}) {
    if (role === 'omega') {
      if (event === 'resume') state.stats.omegaResumes++
      else state.stats.omegaCheckpoints++
      if (event === 'resume') log(role, event, { job: state.current?.job.id })
      return
    }
    const { current } = state
    const about = { job: current.job.id, title: current.title }
    const open = current.trail.at(-1)?.outcome === null ? current.trail.pop() : null
    if (event.endsWith('_done')) {
      const at = event.slice(0, -5)
      current.trail.push({ agent: role, at, start: open?.start ?? Date.now(), end: Date.now(), outcome: data.outcome, note: data.note })
      if (at === 'judge') state.counts.reviews++
      if (at === 'judge' && data.outcome === 'approved') state.counts.approvals++
      if (at === 'check') state.counts.tested++
      log(role, event, { ...about, outcome: data.outcome, notes: data.note, ...(data.count ? { count: data.count } : {}), ...(data.risk ? { risk: data.risk } : {}) })
    } else {
      current.trail.push({ agent: role, at: event, start: Date.now(), end: null, outcome: null, note: '' })
      log(role, event, { ...about, ...(data.round ? { round: data.round } : {}) })
    }
    step(event.replace('_done', ''))
    outputs()
  }

  async function measure(files = null) {
    const suite = await deps.runShopSuite(integration.dir)
    const modules = files ? affectedModules(integration.dir, files) : shopModules(integration.dir)
    for (const module of modules) state.scores[module] = await deps.mutationScore({ dir: integration.dir, module, max: 14 })
    const known = shopModules(integration.dir).map(module => state.scores[module]).filter(score => score?.total)
    const total = known.reduce((sum, score) => sum + score.total, 0)
    state.now = {
      tests: suite.pass, coverage: await deps.coverageOf(integration.dir, file('scratch'), modulesDir),
      mutationScore: total ? known.reduce((sum, score) => sum + score.killed, 0) / total : null,
      sonarIssues: state.now?.sonarIssues ?? null, gate: state.now?.gate ?? null,
      features: backlog.filter(item => existsSync(join(integration.dir, item.module))).length, modules: shopModules(integration.dir).length
    }
    state.before ??= { ...state.now }
    log('sentinel', 'measured', state.now)
  }

  async function push() {
    if (!opts.push || state.pushedSha === state.headSha) return
    try {
      await integration.push()
      state.pushedSha = state.headSha
      state.pushed = { ...Object.fromEntries(Object.entries(state.pushed ?? {}).slice(-30)), [state.headSha]: hashesOf(integration.dir) }
      state.localOnly = null
      state.pr ??= await deps.ensureDraft({
        repo: opts.repo, branch, title: `Night shift ${opts.name}: Corner Shop`,
        body: 'Work by the TNM.ai night crew on the Corner Shop sample app. Each commit passed sandboxed tests, a proof for its kind and an independent Tirion review. The crew never merges; a person decides.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n'
      })
      log('sentinel', 'pushed', { sha: state.headSha, pr: state.pr?.number })
    } catch (error) {
      state.localOnly = message(error)
      log('sentinel', 'error', { message: 'Push failed, will retry: ' + message(error) })
    }
  }

  let polled = 0
  async function poll(force = false) {
    if (!state.pr || (!force && Date.now() - polled < deps.pollMs)) return
    polled = Date.now()
    try {
      const ci = await deps.ciStatus({ repo: opts.repo, sha: state.pushedSha })
      if (ci !== state.ci) log('sentinel', 'ci', { sha: state.pushedSha, status: ci })
      state.ci = ci
      const scan = await deps.sonarStatus({ project: opts.project, pr: state.pr.number, sha: state.pushedSha })
      const before = state.sonar
      state.sonar = scan
      if (scan.revision && scan.revision !== before?.revision) log('scout', 'sonar_scan', { revision: scan.revision, gate: scan.gate, failing: scan.failing, issues: scan.total, coverage: scan.coverage })
      if (!state.pushed?.[scan.revision]) return
      Object.assign(state.now, { sonarIssues: scan.total, gate: scan.gate })
      if (state.before.sonarIssues === null) Object.assign(state.before, { sonarIssues: scan.total, gate: scan.gate })
    } catch (error) {
      log('scout', 'error', { message: message(error) })
    }
  }

  // Agents commit faster than SonarQube scans. A finding still holds while its file is the one that was scanned.
  function currentFindings() {
    const scanned = state.pushed?.[state.sonar?.revision]
    if (!scanned) return { sonarFresh: false, sonarIssues: [] }
    const now = hashesOf(integration.dir)
    return { sonarFresh: true, sonarIssues: state.sonar.issues.filter(issue => scanned[issue.file] && scanned[issue.file] === now[issue.file]) }
  }

  async function propose(job, result) {
    const testFile = result.files[0].path
    const bug = state.bugs.find(b => b.id === job.data.bugId)
    const draft = result.draft ?? {}
    const contract = await contracts.propose({
      title: draft.title || job.title, rule: draft.rule || result.summary, why: draft.why || bug?.title, module: job.module, testFile,
      testSource: readFileSync(join(file(join('jobs', job.id)), 'ws', testFile), 'utf8'), proof: result.proof, run: opts.name, jobId: job.id, bugId: job.data.bugId
    })
    log('bus', 'published', { type: 'contract.proposed', from: 'keeper', to: 'person', title: contract.title, summary: contract.rule })
  }

  // The branch breaks a rule a person approved earlier. That is a proven bug: the rule's own test goes to the Fixer.
  function brokenRule(contract, suite) {
    const actual = suite.output.split('\n').find(line => line.startsWith('FAIL'))?.slice(5, 300) ?? 'Its test fails on this branch'
    const item = { title: `Broken rule: ${contract.title}`, module: contract.module, expected: contract.rule, actual }
    state.bugs.push({ id: 'B' + (state.bugs.length + 1), status: 'found', ...item, items: [item], tests: suite.failures.slice(0, 6), patch: makeNewFilePatch(contract.testFile, contract.testSource), testFile: contract.testFile, contractId: contract.id, foundBy: 'keeper', commit: null })
    contracts.mark(contract.id, opts.name, null, 'This branch broke the rule, so the Fixer got the job')
    log('bus', 'published', { type: 'bug.proved', from: 'keeper', to: 'fixer', module: contract.module, title: item.title })
  }

  // Contracts a person approved, in the console or on an earlier night, join the suite that every later job must pass.
  async function enforceContracts() {
    for (const contract of await contracts.sync()) log('keeper', contract.status, { title: contract.title, summary: contract.rule })
    for (const contract of contracts.missing(integration.dir, opts.name)) {
      const before = await integration.head()
      try {
        writeFileSync(join(integration.dir, contract.testFile), contract.testSource)
        const commit = await integration.commit(`contract(shop): ${contract.title}\n\nApproved by a person: ${contract.rule}\n\nWhy: ${contract.why}\nProof: ${contract.proof}\n\nBuilt-by: Tirion with Claude Sonnet 5.5`)
        const suite = await deps.runShopSuite(integration.dir)
        if (!suite.ok) {
          await integration.reset(before)
          brokenRule(contract, suite)
          continue
        }
        contracts.mark(contract.id, opts.name, commit)
        state.headSha = commit
        state.counts.commits++
        log('keeper', 'enforced', { title: contract.title, commit })
        await measure([{ path: contract.testFile }])
      } catch (error) {
        await integration.reset(before)
        contracts.mark(contract.id, opts.name, null, message(error))
        log('keeper', 'error', { title: contract.title, message: message(error) })
      }
    }
  }

  // The Contract Keeper sees the same mistake elsewhere but may only write one test, so this becomes a job of its own.
  // One open suspicion per module is enough: Bug Hunter checks the whole module anyway.
  function suspect({ module, title, expected = '', actual = '', from }) {
    if (!hashesOf(integration.dir)[module]) return
    const known = state.bugs.find(b => b.module === module && ['found', 'noticed'].includes(b.status))
    if (known) return
    const item = { title, module, expected, actual }
    const bug = { id: 'B' + (state.bugs.length + 1), status: 'noticed', ...item, items: [item], foundBy: from, commit: null }
    state.bugs.push(bug)
    log('bus', 'published', { type: 'bug.noticed', from, to: 'hunter', bug: bug.id, module, title })
  }

  // What the check room confirmed. Bugs fixed on the way are done; a bug in saved code that could not be fixed stays open.
  function recordBugs(job, result, record) {
    const suspected = state.bugs.find(bug => bug.id === job.data.bugId)
    const confirmed = result.bugs ?? []
    if (job.kind === 'bughunt' && suspected && !confirmed.length && result.status === 'clean') suspected.status = 'dismissed'
    if (!confirmed.length || job.kind === 'bugfix') return
    const fixed = Boolean(record.commit)
    const saved = hashesOf(integration.dir)
    const items = fixed ? confirmed : confirmed.filter(bug => saved[bug.module])
    if (!items.length) return
    const { title, module, expected, actual, spec } = items[0]
    const bug = {
      status: fixed ? 'fixed' : 'found', module, title: title + (items.length > 1 ? ` (and ${items.length - 1} more)` : ''), expected, actual, spec, items,
      foundBy: 'hunter', jobId: job.id, commit: record.commit, unfixedDir: fixed ? result.unfixedDir : null
    }
    const known = suspected ?? state.bugs.find(b => b.status === 'found' && !b.contractId && b.items.some(item => items.some(other => other.title === item.title && b.module === module)))
    if (known) Object.assign(known, bug)
    else state.bugs.push({ id: 'B' + (state.bugs.length + 1), ...bug })
    log('bus', 'published', { type: fixed ? 'bug.fixed' : 'bug.proved', from: fixed ? 'fixer' : 'reviewer', to: fixed ? 'keeper' : 'fixer', job: job.id, module, title: bug.title, count: items.length })
  }

  // Commit accepted work, then test the whole branch again. A failure rolls the branch back.
  async function integrate(job, result) {
    step('commit')
    const before = await integration.head()
    const bug = job.kind === 'bugfix' ? state.bugs.find(b => b.id === job.data.bugId) : null
    const marker = `Job: ${opts.name}/${job.id} `
    const earlier = await integration.find(marker)
    try {
      if (bug?.patch && !earlier) await integration.apply(bug.patch)
      if (!earlier) await integration.apply(result.patch)
      const commit = earlier ?? await integration.commit(`${job.kind}(shop): ${job.title}\n\n${result.summary ?? ''}\n\nProof: ${result.proof}\n${marker}(${job.agent}, reviewed by reviewer)\n\nBuilt-by: Tirion with Claude Sonnet 5.5`)
      state.counts.checks++
      const suite = await deps.runShopSuite(integration.dir)
      if (!suite.ok) throw new Error('The night branch failed its tests after the commit: ' + suite.failures.join('; '))
      state.headSha = commit
      state.counts.commits++
      if (bug) Object.assign(bug, { status: 'fixed', commit, unfixedDir: result.unfixedDir })
      if (bug?.contractId) contracts.mark(bug.contractId, opts.name, commit)
      return { commit }
    } catch (error) {
      await integration.reset(before)
      state.counts.reverts++
      log('sentinel', 'reverted', { job: job.id, reason: message(error) })
      return { error: message(error) }
    }
  }

  const workers = {
    work: (role, prompt, cwd) => deps.agent(prompt, { cwd, role, mode: 'edit' }),
    probe: (role, prompt, cwd) => deps.agent(prompt, { cwd, role, mode: 'probe' }),
    verify: input => deps.verifyJob(input), weakness: input => deps.weakestModule(input), regression: input => deps.provesFix(input)
  }

  async function waitForTirion(error) {
    const until = Math.min(...routerStatus().routes.map(route => Date.parse(route.parkedUntil ?? '') || Date.now() + 60000))
    const ms = Math.max(1000, Math.min(until, deadline) - Date.now())
    state.stats.waits++
    state.stats.waitedMin += Math.round(ms / 60000)
    log('shift', 'waiting', { kind: error.kind, until: new Date(Date.now() + ms).toISOString() })
    await deps.sleep(ms)
  }

  // Runs or resumes state.current. Returns false when Tirion is unavailable and the job must be tried again later.
  async function work() {
    const { job, startedAt } = state.current
    // Killed after the result was saved but before the job was closed: only the follow-up is left to do.
    const saved = state.jobs.find(done => done.id === job.id)
    if (saved) {
      if (saved.commit) await measure()
      await push()
      state.current = null
      outputs()
      return true
    }
    const jobDir = file(join('jobs', job.id))
    mkdirSync(jobDir, { recursive: true })
    const patch = job.kind === 'bugfix' ? state.bugs.find(bug => bug.id === job.data.bugId)?.patch : null
    const from = patch ? join(jobDir, 'from') : integration.dir
    let result
    try {
      if (patch && !existsSync(from)) await applyToCopy({ from: integration.dir, to: from, patch, modulesDir })
      result = await deps.runPackage({ job, dir: jobDir, from, modulesDir, workers, log: jobLog })
    } catch (error) {
      log(job.agent, 'error', { job: job.id, message: message(error), kind: error?.kind ?? null })
      if (WAITING.has(error?.kind)) {
        await waitForTirion(error)
        return false
      }
      state.current.errors = (state.current.errors ?? 0) + 1
      persist()
      if (state.current.errors < MAX_ERRORS) return false
      result = { status: 'held', reason: message(error), rounds: 0, files: [] }
    }
    const record = {
      id: job.id, key: job.key, kind: job.kind, agent: job.agent, title: job.title, module: job.module, attempt: job.attempt, status: result.status,
      proof: result.proof ?? null, summary: result.summary ?? '', reason: result.reason ?? null, rounds: result.rounds ?? 0, review: result.review ?? null,
      findings: job.data.findings?.length ?? 0, killed: result.status === 'accepted' ? (result.killed ?? 0) + (job.kind === 'tests' ? Number(/^\d+/.exec(result.proof ?? '')?.[0] ?? 0) : 0) : 0,
      commit: null, startedAt, endedAt: null, why: job.why ?? '', chosen: Boolean(job.chosen), bugs: (result.bugs ?? []).length, bugId: job.data.bugId ?? null, trail: state.current.trail
    }
    if (result.status === 'accepted' && job.kind !== 'contract') {
      const outcome = await integrate(job, result)
      if (outcome.commit) record.commit = outcome.commit
      else Object.assign(record, { status: 'held', reason: outcome.error })
    }
    if (result.patch && record.status === 'accepted') save(join(jobDir, 'accepted.patch'), result.patch)
    recordBugs(job, result, record)
    if (job.kind === 'contract' && result.status === 'accepted') await propose(job, result)
    if (record.status === 'accepted' && result.failures?.length) {
      await contracts.learn({ module: job.module, text: `${job.title} (${job.module}). First tries failed: ${result.failures.join(' | ')}. What passed: ${result.summary}` })
    }
    for (const bug of result.noticed ?? []) suspect({ ...bug, from: job.agent })
    if (record.commit || result.status === 'clean') {
      const saved = hashesOf(integration.dir)
      for (const module of result.checked ?? []) if (saved[module]) state.checked[module] = saved[module]
    }
    record.endedAt = Date.now()
    state.jobs.push(record)
    log('release', record.status, { job: job.id, agent: job.agent, title: job.title, commit: record.commit, proof: record.proof, reason: record.reason, rounds: record.rounds })
    if (record.commit) {
      step('metrics')
      await measure(result.files)
      await push()
    }
    state.current = null
    rmSync(join(jobDir, 'from'), { recursive: true, force: true })
    outputs()
    return true
  }

  // Scout reads the situation and picks one of the jobs that make sense now, with its reason.
  async function choose(options) {
    const remainingMin = Math.round((deadline - Date.now()) / 60000)
    const next = followUp(options)
    if (next) return { ...next, why: next.signal, chosen: false, options: options.length }
    const { job, why, chosen } = await deps.chooseJob({ options, history: state.jobs, now: state.now, remainingMin, skips: state.skips, ask: deps.ask })
    for (const option of options) state.skips[option.key] = option.key === job.key ? 0 : (state.skips[option.key] ?? 0) + 1
    return { ...job, why, chosen, options: options.length }
  }

  if (!state.now) await measure()
  await enforceContracts()
  await push()
  while (Date.now() < deadline) {
    state.cycle++
    log('shift', 'cycle', { index: state.cycle, remainingMin: Math.round((deadline - Date.now()) / 60000) })
    if (!state.current) await enforceContracts()
    await push()
    await poll()
    if (!state.current) {
      const early = state.lastStart + opts.paceMs - Date.now()
      const late = deadline - Date.now() < deps.lastStartMs
      const known = late ? [] : candidates({
        backlog, history: state.jobs, ...currentFindings(), checked: state.checked, scores: state.scores, hashes: hashesOf(integration.dir), bugs: state.bugs
      })
      const options = early > 0 && !followUp(known) ? [] : known
      const thinking = Date.now()
      const job = options.length ? await choose(options) : null
      if (!job) {
        if (!late && early <= 0) log('scout', 'no_work', { waitingFor: state.pushedSha && !state.sonar?.fresh ? 'a new SonarQube scan' : 'new work' })
        outputs()
        await deps.sleep(Math.max(100, Math.min(early > 0 ? early : 60000, 60000, deadline - Date.now())))
        continue
      }
      job.data.contracts = contracts.approved().map(contract => contract.rule)
      job.data.lessons = (await contracts.recall(`${job.title} ${job.module}`)).filter(text => !text.startsWith('Approved rule:'))
      state.current = { job, agent: job.agent, title: job.title, step: 'plan', startedAt: Date.now(), since: Date.now(), errors: 0, trail: [{ agent: 'scout', at: 'plan', start: thinking, end: Date.now(), outcome: 'done', note: job.why }] }
      state.lastStart = Date.now()
      state.counts.planned++
      log('scout', 'planned', { job: job.id, kind: job.kind, agent: job.agent, title: job.title, attempt: job.attempt, module: job.module, reason: job.why, chosen: job.chosen, options: job.options })
      persist()
    }
    await work()
  }
  await poll(true)
  clearInterval(heartbeat)
  state.ended = Date.now()
  outputs()
  log('shift', 'ended', { cycles: state.cycle, accepted: state.jobs.filter(job => job.commit).length, held: state.jobs.filter(job => job.status === 'held').length })
  return state
}

const message = error => String(error?.message ?? error).slice(0, 400)

if (import.meta.main) {
  runNight(process.argv.slice(2)).catch(error => {
    console.error('night-crew failed:', error.message)
    process.exitCode = 1
  }).finally(() => process.exit())
}
