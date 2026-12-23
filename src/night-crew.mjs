// The strong crew: agents with real tools build, break, fix and test a target app all night on their own branch.
//
//   node src/night-crew.mjs RUN_NAME [--base REF] [--hours 6] [--pace-ms 0] [--heartbeat-ms 60000] [--no-push]
//
// One job at a time: Scout plans it, an agent works in a sandboxed copy, independent checks and the Reviewer judge it,
// and accepted work is committed and pushed to night/RUN_NAME. main is never touched. Re-running the command resumes.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { mutationScore, runNode, runShopSuite, verifyJob } from './checks.mjs'
import { openContracts } from './contracts.mjs'
import { runJob } from './job.mjs'
import { activeAgent, agentRows, renderNightDigest, renderNightReport } from './night-report.mjs'
import { candidates } from './planner.mjs'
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

// shop/ as it was before a commit, so a contract can prove it would have caught the bug.
async function unfixedCopy({ dir, commit, to }) {
  rmSync(to, { recursive: true, force: true })
  mkdirSync(join(to, 'shop'), { recursive: true })
  const names = (await git(['ls-tree', '--name-only', `${commit}^`, 'shop/'], { cwd: dir })).split('\n').filter(name => /^shop\/[\w-]+\.mjs$/.test(name))
  for (const name of names) writeFileSync(join(to, name), await git(['show', `${commit}^:${name}`], { cwd: dir }))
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
  openIntegration, openContracts, unfixedCopy, runJob, verifyJob, mutationScore, runShopSuite, coverageOf, ciStatus, ensureDraft, sonarStatus, agent, ask, chooseJob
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
    current: null, jobs: [], bugs: [], requests: [], skips: {}, scores: {}, before: null, now: null, ci: null, sonar: null, lastStart: 0, localOnly: null,
    counts: { planned: 0, reviews: 0, approvals: 0, checks: 0, commits: 0, reverts: 0 },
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
    const { config: _config, scores: _scores, pushed: _pushed, skips: _skips, lastStart: _lastStart, ...shown } = state
    const jobs = state.jobs.map(({ patch: _patch, ...job }) => job)
    const bugs = state.bugs.map(({ patch: _patch, ...bug }) => bug)
    save(file('crew.json'), JSON.stringify({
      ...shown, jobs, bugs, contracts: mine.map(({ testSource: _source, memoryId: _memory, ...contract }) => contract), deadline, agents: agentRows(state), router: routerStatus(), updated: Date.now(),
      current: state.current && { jobId: state.current.job.id, agent: activeAgent(state.current), title: state.current.title, step: state.current.step, since: state.current.since }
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
  function jobLog(role, event, data = {}) {
    if (role === 'omega') {
      if (event === 'resume') state.stats.omegaResumes++
      else state.stats.omegaCheckpoints++
      if (data.next?.[0]) step(data.next[0])
      if (event !== 'after_superstep' && event !== 'finished') log(role, event, { job: state.current?.job.id, next: data.next })
      return
    }
    const { job, title } = state.current
    const about = { job: job.id, title }
    if (/^work\d$/.test(role)) log(job.agent, role, about)
    else if (/^check\d$/.test(role)) log('sentinel', role, { ...about, ok: event === 'passed', stage: data.stage })
    else if (role === 'review' && data.round) log('reviewer', `review${data.round}`, { ...about, verdict: event, risk: data.risk })
  }

  // Omega walks through the remaining steps after a job is settled; those are not real work, so they are not logged.
  function onlyRealSteps() {
    let settled = false
    return (role, event, data = {}) => {
      if (role === 'omega') return jobLog(role, event, data)
      if (settled || (event === 'started' && !role.startsWith('work'))) return
      if (role === 'review' && event === 'approve') { jobLog(role, event, data); settled = true; return }
      jobLog(role, event, data)
    }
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

  function noteBugs(job, result) {
    if (job.kind === 'bughunt') return
    for (const bug of result.bugs ?? []) suspect({ ...bug, from: job.agent })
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

  // One open suspicion per module is enough: the Bug Hunter checks the whole module anyway.
  function suspect({ module, title, expected = '', actual = '', from }) {
    if (!hashesOf(integration.dir)[module]) return null
    const known = state.bugs.find(b => b.module === module && ['found', 'noticed'].includes(b.status))
    if (known) return known
    const item = { title, module, expected, actual }
    const bug = { id: 'B' + (state.bugs.length + 1), status: 'noticed', ...item, items: [item], foundBy: from, commit: null }
    state.bugs.push(bug)
    log('bus', 'published', { type: 'bug.noticed', from, to: 'hunter', bug: bug.id, module, title })
    return bug
  }

  // Agents ask each other for help. Scout sees every open request when it chooses.
  function takeHandoffs(result) {
    for (const { to, from, module, reason } of result.handoffs ?? []) {
      if (to === 'hunter') suspect({ module, title: reason, from })
      else if (hashesOf(integration.dir)[module] && !state.requests.some(r => r.module === module && !r.done)) {
        state.requests.push({ to, from, module, reason, done: false })
        log('bus', 'published', { type: 'tests.asked', from, to, module, title: reason })
      }
    }
  }

  function settleHunt(job, result) {
    const suspected = state.bugs.find(bug => bug.id === job.data.bugId)
    if (result.status === 'clean' && suspected) suspected.status = 'dismissed'
    if (result.status !== 'accepted') return
    const items = result.bugs?.length ? result.bugs : [{ title: result.summary || job.title, expected: 'see the test', actual: 'see the test' }]
    const { title, expected, actual, spec } = items[0]
    const found = {
      status: 'found', module: job.module, title: title + (items.length > 1 ? ` (and ${items.length - 1} more)` : ''), expected, actual, spec, items, tests: items.map(item => item.title),
      patch: result.patch, testFile: result.files.find(f => f.path.startsWith('test/'))?.path ?? null, foundBy: 'hunter', commit: null
    }
    if (suspected) Object.assign(suspected, found)
    else state.bugs.push({ id: 'B' + (state.bugs.length + 1), ...found })
    log('bus', 'published', { type: 'bug.proved', from: 'hunter', to: 'fixer', module: job.module, title: found.title, count: items.length })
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
      if (bug) Object.assign(bug, { status: 'fixed', commit })
      if (bug?.contractId) contracts.mark(bug.contractId, opts.name, commit)
      return { commit }
    } catch (error) {
      await integration.reset(before)
      state.counts.reverts++
      log('sentinel', 'reverted', { job: job.id, reason: message(error) })
      return { error: message(error) }
    }
  }

  function workers() {
    return {
      work: (prompt, cwd) => deps.agent(prompt, { cwd, role: state.current.job.agent, mode: 'edit' }),
      review: async (prompt, cwd) => {
        const reply = await deps.agent(prompt, { cwd, role: 'reviewer', mode: 'probe' })
        state.counts.reviews++
        if (reply.result?.verdict === 'approve') state.counts.approvals++
        return reply
      },
      verify: input => deps.verifyJob(input)
    }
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
      if (job.data.unfixedDir && !existsSync(job.data.unfixedDir)) await deps.unfixedCopy({ dir: integration.dir, commit: job.data.fixCommit, to: job.data.unfixedDir })
      if (patch && !existsSync(from)) await applyToCopy({ from: integration.dir, to: from, patch, modulesDir })
      const paused = job.data.resumeFrom ? file(join('jobs', job.data.resumeFrom, 'paused.patch')) : ''
      result = await deps.runJob({ job, dir: jobDir, from, modulesDir, startPatch: paused && existsSync(paused) ? readFileSync(paused, 'utf8') : '', workers: workers(), log: onlyRealSteps() })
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
      findings: job.data.findings?.length ?? 0, killed: job.kind === 'tests' && result.status === 'accepted' ? Number(/^\d+/.exec(result.proof ?? '')?.[0] ?? 0) : 0, commit: null, startedAt, endedAt: null,
      why: job.why ?? '', askedBy: job.askedBy ?? null, waitsFor: null
    }
    if (result.status === 'blocked') {
      const bug = suspect({ ...result.blocked, from: result.blocked.by })
      record.waitsFor = bug?.id ?? null
      record.status = bug ? 'blocked' : 'held'
      if (result.patch) save(join(jobDir, 'paused.patch'), result.patch)
    }
    if (job.kind === 'tests') for (const request of state.requests) if (request.module === job.module) request.done = true
    if (result.status === 'accepted' && !['bughunt', 'contract'].includes(job.kind)) {
      const outcome = await integrate(job, result)
      if (outcome.commit) record.commit = outcome.commit
      else Object.assign(record, { status: 'held', reason: outcome.error })
    }
    if (result.patch && record.status === 'accepted') save(join(jobDir, 'accepted.patch'), result.patch)
    if (job.kind === 'bughunt') settleHunt(job, result)
    if (job.kind === 'contract' && result.status === 'accepted') await propose(job, result)
    if (record.status === 'accepted' && result.failures?.length) {
      await contracts.learn({ module: job.module, text: `${job.title} (${job.module}). First tries failed: ${result.failures.join(' | ')}. What passed: ${result.summary}` })
    }
    noteBugs(job, result)
    takeHandoffs(result)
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
    const { job, why, chosen } = await deps.chooseJob({ options, history: state.jobs, now: state.now, remainingMin, skips: state.skips, ask: deps.ask })
    for (const option of options) state.skips[option.key] = option.key === job.key ? 0 : (state.skips[option.key] ?? 0) + 1
    const earlier = state.jobs.findLast(done => done.key === job.key)
    if (earlier?.status === 'blocked') job.data.resumeFrom = earlier.id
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
      const options = early > 0 || late ? [] : candidates({
        backlog, history: state.jobs, ...currentFindings(), requests: state.requests,
        scores: state.scores, hashes: hashesOf(integration.dir), bugs: state.bugs
      })
      const job = options.length ? await choose(options) : null
      if (!job) {
        if (!late && early <= 0) log('scout', 'no_work', { waitingFor: state.pushedSha && !state.sonar?.fresh ? 'a new SonarQube scan' : 'new work' })
        outputs()
        await deps.sleep(Math.max(100, Math.min(early > 0 ? early : 60000, 60000, deadline - Date.now())))
        continue
      }
      job.data.contracts = contracts.approved().map(contract => contract.rule)
      job.data.lessons = (await contracts.recall(`${job.title} ${job.module}`)).filter(text => !text.startsWith('Approved rule:'))
      if (job.kind === 'contract') job.data.unfixedDir = file(join('jobs', job.id, 'unfixed'))
      state.current = { job, agent: job.agent, title: job.title, step: 'plan', startedAt: Date.now(), since: Date.now(), errors: 0 }
      state.lastStart = Date.now()
      state.counts.planned++
      log('scout', 'planned', { job: job.id, kind: job.kind, agent: job.agent, title: job.title, attempt: job.attempt, module: job.module, reason: job.why, askedBy: job.askedBy, chosen: job.chosen, options: job.options })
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
