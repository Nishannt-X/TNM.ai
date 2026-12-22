import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { save } from './crew.mjs'
import { listProjectIssues } from './sonar.mjs'
import { buildRepairPrompt, buildReviewPrompt, runTriageCycle, verifyCandidate } from './triage.mjs'
import { ask } from './worker.mjs'

const exec = promisify(execFile)
const project = process.env.SONAR_PROJECT_KEY || 'Nishannt-X_TNM.ai'
const repoDir = resolve(import.meta.dirname, '..')

function parseArgs(argv) {
  const name = argv[0]
  if (!name || !/^[\w-]{1,80}$/.test(name)) {
    throw new Error('Usage: node src/triage-shift.mjs RUN_NAME [--once] [--hours N] [--interval-ms MS] [--max-issues N] [--source-dir DIR]')
  }
  const opts = { name, once: false, hours: 6, intervalMs: 5 * 60 * 1000, maxIssues: 1, sourceDir: repoDir }
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--once') opts.once = true
    else if (argv[i] === '--hours') opts.hours = Number(argv[++i])
    else if (argv[i] === '--interval-ms') opts.intervalMs = Number(argv[++i])
    else if (argv[i] === '--max-issues') opts.maxIssues = Number(argv[++i])
    else if (argv[i] === '--source-dir') opts.sourceDir = resolve(argv[++i] ?? '')
  }
  return opts
}

async function originMainSha() {
  try {
    const { stdout } = await exec('/usr/bin/git', ['rev-parse', 'origin/main'], { cwd: repoDir, timeout: 10000 })
    return stdout.trim()
  } catch {
    return ''
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (!existsSync(opts.sourceDir)) throw new Error('Source directory not found: ' + opts.sourceDir)
  const dir = join(repoDir, 'runs', opts.name)
  mkdirSync(dir, { recursive: true })
  const metaFile = join(dir, 'shift.json')
  const state = existsSync(metaFile)
    ? JSON.parse(readFileSync(metaFile, 'utf8'))
    : { config: { mode: 'triage', project, source: '', contract: null }, started: Date.now() }
  save(metaFile, state)

  function log(role, event, data = {}) {
    const at = new Date().toISOString()
    appendFileSync(join(dir, 'night-shift.jsonl'), JSON.stringify({ at, role, event, data }) + '\n')
    appendFileSync(join(dir, 'night-shift.log'), [at, role, event, JSON.stringify(data)].join(' ') + '\n')
    console.log(at, role, event, JSON.stringify(data))
  }

  const workers = {
    listIssues: (proj, options) => listProjectIssues(proj, { ...options, token: process.env.SONAR_TOKEN || '' }),
    repair: input => ask(buildRepairPrompt(input), { role: 'repair' }),
    review: input => ask(buildReviewPrompt(input), { role: 'review' }),
    verify: input => verifyCandidate({ repoDir: opts.sourceDir, modulesDir: repoDir, ...input })
  }

  const deadline = state.started + opts.hours * 3600 * 1000
  let cycle = 0
  while (opts.once || Date.now() < deadline) {
    cycle++
    const expectedSha = await originMainSha()
    log('shift', 'cycle', { index: cycle, expectedSha })
    try {
      await runTriageCycle({ dir, repoDir, sourceDir: opts.sourceDir, project, expectedSha, maxIssues: opts.maxIssues, workers, log })
    } catch (error) {
      log('shift', 'error', { message: String(error.message ?? error).slice(0, 240) })
    }
    if (opts.once || Date.now() >= deadline) break
    await sleep(Math.max(0, Math.min(opts.intervalMs, deadline - Date.now())))
  }
  log('shift', 'ended', { started: new Date(state.started).toISOString(), cycles: cycle })
}

main().catch(error => {
  console.error('triage-shift failed:', error.message)
  process.exitCode = 1
})
