// The strong crew: agents with real tools build, break, fix and test a target app all night on their own branch.
//
//   node src/night-crew.mjs RUN_NAME [--base REF] [--hours 6] [--pace-ms 0] [--lanes 3] [--heartbeat-ms 60000] [--no-push]
//
// Several packages move through the crew at once (--lanes). Scout hands work to a maker who is free, src/package.mjs carries
// it through the make room, the check room and repair, and every agent handles one package at a time while others wait in
// line. Accepted work is saved one package after the other and pushed to night/RUN_NAME. A bug that was fixed on the way becomes a rule for a person to
// approve, and every later job must pass the approved rules. main is never touched. Re-running the command resumes.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { mutationScore, provesFix, runNode, runShopSuite, verifyJob, weakestModule } from './checks.mjs'
import { openContracts } from './contracts.mjs'
import { activeAgent, agentRows, renderNightDigest, renderNightReport } from './night-report.mjs'
import { runPackage } from './package.mjs'
import { MAKERS, candidates, followUp, forMakers } from './planner.mjs'
import { chooseJob } from './scout.mjs'
import { ciStatus, ensureDraft, sonarStatus } from './remote.mjs'
import { makeNewFilePatch, parseLcov, summarizeCoverage } from './testgap.mjs'
import { agent, ask, configureRouter, routerStatus } from './worker.mjs'
import { applyToCopy, git, openIntegration } from './workspace.mjs'

const repoDir = resolve(import.meta.dirname, '..')
const LAST_START_MS = 10 * 60000
const POLL_MS = 90000
const MAX_ERRORS = 3
const FOLLOW_UPS = 2
const WAITING = new Set(['quota', 'rate_limit'])
const TEST_FILE = /^shop-[\w-]+\.test\.mjs$/

export function parseArgs(argv) {
  const opts = { name: argv[0], base: 'origin/main', hours: 6, paceMs: 0, lanes: 3, heartbeatMs: 60000, push: true, repo: 'Nishannt-X/TNM.ai', project: 'Nishannt-X_TNM.ai' }
  if (!/^[\w-]{1,60}$/.test(opts.name ?? '')) throw new Error('Usage: node src/night-crew.mjs RUN_NAME [--base REF] [--hours 6] [--pace-ms 0] [--heartbeat-ms 60000] [--no-push]')
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--no-push') opts.push = false
    else if (flag === '--base') opts.base = argv[++i]
    else if (flag === '--hours') opts.hours = Number(argv[++i])
    else if (flag === '--pace-ms') opts.paceMs = Number(argv[++i])
    else if (flag === '--lanes') opts.lanes = Number(argv[++i])
    else if (flag === '--heartbeat-ms') opts.heartbeatMs = Number(argv[++i])
    else throw new Error('Unknown flag ' + flag)
  }
  if (!/^[\w][\w./-]{0,100}$/.test(opts.base ?? '') || !(opts.hours > 0) || !(opts.paceMs >= 0) || !(opts.heartbeatMs >= 100) || !(Number.isInteger(opts.lanes) && opts.lanes >= 1 && opts.lanes <= 5)) throw new Error('Invalid flags')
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
  const config = { base: opts.base, hours: opts.hours, paceMs: opts.paceMs, lanes: opts.lanes, push: opts.push }
  const prior = existsSync(file('shift.json')) ? JSON.parse(readFileSync(file('shift.json'), 'utf8')) : null
  if (prior && JSON.stringify(prior.config) !== JSON.stringify(config)) throw new Error('Run settings changed; use a fresh run name')
  if (prior?.ended) return prior
  const state = prior ?? {
    config, version: 2, name: opts.name, target: 'Corner Shop', branch, started: Date.now(), ended: null, cycle: 0, boots: 0, pr: null, headSha: null, pushedSha: null,
    active: [], jobs: [], bugs: [], checked: {}, scores: {}, before: null, now: null, ci: null, sonar: null, lastStart: 0, localOnly: null,
    counts: { planned: 0, reviews: 0, approvals: 0, checks: 0, tested: 0, commits: 0, reverts: 0 },
    stats: { tirionCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, waits: 0, waitedMin: 0, restarts: 0, omegaCheckpoints: 0, omegaResumes: 0, heartbeats: 0 }
  }
  state.boots++
  state.thinking = false
  for (const item of state.active) item.waiting = null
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
    const { config: _config, scores: _scores, pushed: _pushed, checked: _checked, lastStart: _lastStart, ...shown } = state
    const jobs = state.jobs.map(({ patch: _patch, ...job }) => job)
    const bugs = state.bugs.map(({ patch: _patch, unfixedDir: _unfixed, ...bug }) => bug)
    save(file('crew.json'), JSON.stringify({
      ...shown, jobs, bugs, contracts: mine.map(({ testSource: _source, memoryId: _memory, ...contract }) => contract), deadline, agents: agentRows(state), router: routerStatus(), updated: Date.now(),
      active: state.active.map(item => ({ jobId: item.job.id, agent: activeAgent(item), title: item.title, step: item.step, since: item.since, waiting: item.waiting ?? null, trail: item.trail }))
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
    log('shift', 'resume', { boot: state.boots, gapMs: last ? Date.now() - Date.parse(last.at) : 0, jobs: state.active.map(item => item.job.id) })
  } else {
    log('shift', 'start', { mode: 'crew', target: state.target, hours: opts.hours, branch, base: opts.base, paceMs: opts.paceMs, lanes: opts.lanes })
  }
  persist()

  const heartbeat = setInterval(() => {
    state.stats.heartbeats++
    log('shift', 'heartbeat', { jobs: state.active.map(item => item.job.id), waiting: state.active.filter(item => item.waiting).length, remainingMin: Math.max(0, Math.round((deadline - Date.now()) / 60000)) })
    try { outputs() } catch (error) { log('report', 'error', { message: message(error) }) }
  }, opts.heartbeatMs)
  if (deps.signals) {
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { log('shift', 'stopping', { signal }); process.exit(130) })
  }

  const contracts = deps.openContracts({ dir: join(deps.runsDir, '.contracts') })
  const integration = await deps.openIntegration({ repoDir: deps.repoDir, dir: file('integration'), branch, baseRef: opts.base })
  const backlog = JSON.parse(readFileSync(join(integration.dir, 'shop/backlog.json'), 'utf8'))
  state.headSha = await integration.head()

  // A stop at half a save when the plug was pulled is undone; the job itself still knows what to do.
  if (prior) await integration.clean?.()

  const step = (item, name) => { item.step = name; persist() }

  // Each agent is a station with one line of packages. First come, first served; nobody else has to stop for it.
  const stations = new Map()
  async function enter(item, agent) {
    const line = stations.get(agent) ?? stations.set(agent, []).get(agent)
    const leave = () => { line.shift(); line[0]?.() }
    if (line.length) {
      item.waiting = agent
      log(agent, 'queued', { job: item.job.id, title: item.title, ahead: line.length })
      await new Promise(resolve => { line.push(() => resolve(null)); outputs() })
      item.waiting = null
    } else line.push(null)
    return leave
  }

  // The night branch is saved to by one package at a time.
  let door = Promise.resolve()
  function alone(work) {
    const turn = door.then(work)
    door = turn.then(() => {}, () => {})
    return turn
  }

  // Every stop of the job is written down when it starts and when it ends. The console draws and replays exactly this.
  const jobLog = current => (role, event, data = {}) => {
    if (role === 'omega') {
      if (event === 'resume') state.stats.omegaResumes++
      else state.stats.omegaCheckpoints++
      if (event === 'resume') log(role, event, { job: current.job.id })
      return
    }
    const about = { job: current.job.id, title: current.title }
    const open = current.trail.at(-1)?.outcome === null ? current.trail.pop() : null
    if (event.endsWith('_done')) {
      const at = event.slice(0, -5)
      current.trail.push({ agent: role, at, start: open?.start ?? Date.now(), end: Date.now(), outcome: data.outcome, note: data.note })
      if (at === 'judge') state.counts.reviews++
      if (at === 'judge' && data.outcome === 'approved') state.counts.approvals++
      if (at === 'check') state.counts.tested++
      if (at === 'make' || at === 'strengthen') stir() // This maker is free for the next package.
      log(role, event, { ...about, outcome: data.outcome, notes: data.note, ...(data.count ? { count: data.count } : {}), ...(data.risk ? { risk: data.risk } : {}) })
    } else {
      current.trail.push({ agent: role, at: event, start: Date.now(), end: null, outcome: null, note: '' })
      log(role, event, { ...about, ...(data.round ? { round: data.round } : {}) })
    }
    step(current, event.replace('_done', ''))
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
    log('bus', 'published', { type: 'contract.proposed', job: job.id, from: 'keeper', to: 'person', title: contract.title, summary: contract.rule })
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

  // A confirmed bug in a module that the package was not about. One open bug per module is enough: its repair is checked by
  // Bug Hunter as a whole. If the module changed since the package took its copy, it has to be seen again first.
  function repairElsewhere(job, bugs, seenIn) {
    const now = hashesOf(integration.dir)
    const then = existsSync(join(seenIn, 'shop')) ? hashesOf(seenIn) : now
    for (const module of new Set(bugs.map(bug => bug.module))) {
      if (!now[module]) continue
      const items = bugs.filter(bug => bug.module === module)
      if (then[module] !== now[module]) { suspect({ ...items[0], from: 'reviewer' }); continue }
      if (state.bugs.some(bug => bug.module === module && bug.status === 'found') || state.active.some(item => item.job.id !== job.id && item.job.module === module)) continue
      const { title, expected, actual, spec } = items[0]
      const known = state.bugs.find(bug => bug.module === module && bug.status === 'noticed')
      const bug = { status: 'found', module, title: title + (items.length > 1 ? ` (and ${items.length - 1} more)` : ''), expected, actual, spec, items, foundBy: 'hunter', jobId: job.id, commit: null, unfixedDir: null }
      if (known) Object.assign(known, bug)
      else state.bugs.push({ id: 'B' + (state.bugs.length + 1), ...bug })
      log('bus', 'published', { type: 'bug.proved', from: 'reviewer', to: 'fixer', job: job.id, module, title: bug.title, count: items.length })
    }
  }

  // What the check room confirmed. Bugs fixed on the way are done; a bug in saved code that could not be fixed stays open.
  function recordBugs(job, result, record) {
    const suspected = state.bugs.find(bug => bug.id === job.data.bugId)
    const confirmed = result.bugs ?? []
    if (job.data.suspicion && suspected?.status === 'noticed' && !confirmed.length && result.checked?.includes(suspected.module)) suspected.status = 'dismissed'
    if (!confirmed.length || job.kind === 'bugfix' || job.kind === 'contract') return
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

  // Every lane runs into the same limit, so they all wait for the same moment.
  let pause = null
  const waitForTirion = error => pause ??= waitOnce(error).finally(() => { pause = null })
  async function waitOnce(error) {
    const until = Math.min(...routerStatus().routes.map(route => Date.parse(route.parkedUntil ?? '') || Date.now() + 60000))
    const ms = Math.max(1000, Math.min(until, deadline) - Date.now())
    state.stats.waits++
    state.stats.waitedMin += Math.round(ms / 60000)
    log('shift', 'waiting', { kind: error.kind, until: new Date(Date.now() + ms).toISOString() })
    await deps.sleep(ms)
  }

  // The package works on its own copy of the branch, taken once, so what others save meanwhile cannot shift under it.
  async function startCopy(item, jobDir) {
    const from = join(jobDir, 'from')
    if (existsSync(from)) return from
    const { job } = item
    const patch = job.kind === 'bugfix' ? state.bugs.find(bug => bug.id === job.data.bugId)?.patch ?? '' : ''
    await alone(async () => {
      rmSync(from + '.tmp', { recursive: true, force: true })
      await applyToCopy({ from: integration.dir, to: from + '.tmp', patch, modulesDir })
      item.base = await integration.head()
      persist()
      renameSync(from + '.tmp', from)
    })
    return from
  }

  // Runs or resumes one package. Returns false when it must be tried again, for example after Tirion was unavailable.
  async function work(item) {
    const { job, startedAt } = item
    const jobDir = file(join('jobs', job.id))
    const close = () => {
      state.active = state.active.filter(other => other !== item)
      rmSync(join(jobDir, 'from'), { recursive: true, force: true })
      outputs()
      return true
    }
    // Killed after the result was saved but before the job was closed: only the follow-up is left to do.
    const saved = state.jobs.find(done => done.id === job.id)
    if (saved) {
      await alone(async () => {
        if (saved.commit) await measure()
        await push()
      })
      return close()
    }
    mkdirSync(jobDir, { recursive: true })
    let result
    try {
      const from = await startCopy(item, jobDir)
      result = await deps.runPackage({ job, dir: jobDir, from, modulesDir, workers: { ...workers, enter: agent => enter(item, agent) }, log: jobLog(item) })
    } catch (error) {
      log(job.agent, 'error', { job: job.id, message: message(error), kind: error?.kind ?? null })
      if (WAITING.has(error?.kind)) {
        await waitForTirion(error)
        return false
      }
      item.errors = (item.errors ?? 0) + 1
      persist()
      if (item.errors < MAX_ERRORS) return false
      result = { status: 'held', reason: message(error), rounds: 0, files: [] }
    }
    return alone(() => finish(item, result, { jobDir, startedAt, close }))
  }

  // Another package was saved while this one was on its way, and the two do not fit together. It starts once more from
  // the branch as it is now, instead of being blamed for it.
  async function startOver(item, jobDir, reason) {
    if (item.again || !item.base || item.base === await integration.head()) return false
    item.again = true
    item.job.data.previousFailure = `Nothing was wrong with it, but other work was saved in the meantime and the two did not fit together: ${reason}`
    log('sentinel', 'start_over', { job: item.job.id, title: item.title, reason })
    rmSync(jobDir, { recursive: true, force: true })
    persist()
    return true
  }

  async function finish(item, result, { jobDir, startedAt, close }) {
    const { job } = item
    const caught = item.trail.map(stop => /^(\d+) of \d+ surviving/.exec(stop.note ?? '')?.[1]).findLast(Boolean)
    const record = {
      id: job.id, key: job.key, kind: job.kind, agent: job.agent, title: job.title, module: job.module, attempt: job.attempt, status: result.status,
      proof: result.proof ?? null, summary: result.summary ?? '', reason: result.reason ?? null, rounds: result.rounds ?? 0, review: result.review ?? null,
      findings: job.data.findings?.length ?? 0, killed: result.status === 'accepted' ? (result.killed ?? 0) + Number(caught ?? 0) : 0,
      commit: null, startedAt, endedAt: null, why: job.why ?? '', chosen: Boolean(job.chosen), bugs: (result.bugs ?? []).length, bugId: job.data.bugId ?? null, trail: item.trail
    }
    if (result.status === 'accepted' && job.kind !== 'contract') {
      step(item, 'commit')
      const outcome = await integrate(job, result)
      if (outcome.commit) record.commit = outcome.commit
      else if (await startOver(item, jobDir, outcome.error)) return false
      else Object.assign(record, { status: 'held', reason: outcome.error })
    }
    if (result.patch && record.status === 'accepted') save(join(jobDir, 'accepted.patch'), result.patch)
    recordBugs(job, result, record)
    if (job.kind === 'contract' && result.status === 'accepted') await propose(job, result)
    if (record.status === 'accepted' && result.failures?.length) {
      await contracts.learn({ module: job.module, text: `${job.title} (${job.module}). First tries failed: ${result.failures.join(' | ')}. What passed: ${result.summary}` })
    }
    repairElsewhere(job, result.elsewhere ?? [], join(jobDir, 'from'))
    for (const bug of result.noticed ?? []) suspect({ ...bug, from: job.agent })
    if (record.commit || result.status === 'clean') {
      const now = hashesOf(integration.dir)
      for (const module of result.checked ?? []) if (now[module]) state.checked[module] = now[module]
    }
    record.endedAt = Date.now()
    state.jobs.push(record)
    log('release', record.status, { job: job.id, agent: job.agent, title: job.title, commit: record.commit, proof: record.proof, reason: record.reason, rounds: record.rounds })
    if (record.commit) {
      step(item, 'metrics')
      await measure(result.files)
      await push()
    }
    return close()
  }

  // Scout reads the situation and picks work for a maker who is free, with its reason.
  async function choose(options) {
    const started = Date.now()
    state.thinking = true
    outputs()
    try {
      const { job, why, chosen } = await deps.chooseJob({ options, history: state.jobs, now: { ...state.now, inProgress: state.active.map(item => item.title) }, remainingMin: Math.round((deadline - Date.now()) / 60000), ask: deps.ask })
      return { job: { ...job, why, chosen, options: options.length }, started }
    } finally { state.thinking = false }
  }

  const HANDS_OVER = { contract: 'fixer', bugfix: 'reviewer' }
  async function start(job, started) {
    job.data.contracts = contracts.approved().map(contract => contract.rule)
    job.data.lessons = (await contracts.recall(`${job.title} ${job.module}`)).filter(text => !text.startsWith('Approved rule:'))
    const by = MAKERS[job.kind] ? 'scout' : job.data.testFile ? 'keeper' : HANDS_OVER[job.kind]
    const item = { job, agent: job.agent, title: job.title, step: 'plan', startedAt: Date.now(), since: Date.now(), errors: 0, waiting: null, trail: [{ agent: by, at: 'plan', start: started, end: Date.now(), outcome: 'done', note: job.why }] }
    state.active.push(item)
    if (by === 'scout') {
      state.lastStart = Date.now()
      state.counts.planned++
    }
    log(by, 'planned', { job: job.id, kind: job.kind, agent: job.agent, title: job.title, attempt: job.attempt, module: job.module, reason: job.why, chosen: job.chosen, options: job.options })
    persist()
    drive(item)
  }

  // Every package walks on its own. The loop below wakes up when a maker is free or a package is done, and to look around.
  const walking = new Set()
  const trouble = { error: null }
  let stirred = false
  let wake = () => {}
  function stir() {
    stirred = true
    wake()
  }
  function drive(item) {
    const walk = async () => { while (!await work(item) && Date.now() < deadline && !trouble.error); }
    const going = walk().catch(error => { trouble.error ??= error }).finally(() => { walking.delete(going); stir() })
    walking.add(going)
  }
  // Whatever happened while the loop was busy counts too, so nothing waits for the next look.
  async function rest(ms) {
    if (!stirred) await Promise.race([deps.sleep(ms), new Promise(resolve => { wake = () => resolve(null) })])
    stirred = false
  }

  // A package belongs to its maker until it leaves the make room, and to the maker's line when it waits there.
  const atMaker = item => item.waiting ?? (['plan', 'make', 'strengthen'].includes(item.step) ? activeAgent(item) ?? item.agent : null)

  // Gives out as much work as there is room for right now.
  async function handOut() {
    while (Date.now() < deadline - deps.lastStartMs && !trouble.error) {
      const known = candidates({
        backlog, history: [...state.jobs, ...state.active.filter(item => !state.jobs.some(job => job.id === item.job.id)).map(item => ({ ...item.job, status: 'active' }))],
        ...currentFindings(), checked: state.checked, scores: state.scores, hashes: hashesOf(integration.dir), bugs: state.bugs
      })
      // Repairs and new rules have places of their own, so they never keep the makers waiting, nor the other way round.
      const made = state.active.filter(item => MAKERS[item.job.kind]).length
      const next = followUp(known)
      if (next && state.active.length - made < FOLLOW_UPS) {
        await start({ ...next, why: next.signal, chosen: false, options: known.length }, Date.now())
        continue
      }
      if (made >= opts.lanes || state.lastStart + opts.paceMs > Date.now()) return
      const options = forMakers(known, { busy: state.active.map(atMaker).filter(Boolean), onTheWay: state.active.map(item => item.agent) })
      if (!options.length) {
        if (!state.active.length) log('scout', 'no_work', { waitingFor: state.pushedSha && !state.sonar?.fresh ? 'a new SonarQube scan' : 'new work' })
        return
      }
      const { job, started } = await choose(options)
      await start(job, started)
    }
  }

  if (!state.now) await measure()
  await enforceContracts()
  await push()
  for (const item of state.active) drive(item)
  while (Date.now() < deadline && !trouble.error) {
    state.cycle++
    log('shift', 'cycle', { index: state.cycle, active: state.active.length, remainingMin: Math.round((deadline - Date.now()) / 60000) })
    await alone(async () => {
      await enforceContracts()
      await push()
      await poll()
    })
    await handOut()
    outputs()
    const early = state.lastStart + opts.paceMs - Date.now()
    await rest(Math.max(20, Math.min(early > 0 ? early : 60000, 60000, deadline - Date.now())))
  }
  await Promise.all(walking)
  if (trouble.error) {
    clearInterval(heartbeat)
    throw trouble.error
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
