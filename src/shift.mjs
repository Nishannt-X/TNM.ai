import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { runCrew, save } from './crew.mjs'
import { patrol } from './patrol.mjs'
import { makePatch } from './patch.mjs'
import { inspect } from './sonar.mjs'
import { hasNestedTernary, prove } from './proof.mjs'
import { writeReport } from './report.mjs'
import { scout, repair } from './worker.mjs'

const [mode, name] = process.argv.slice(2)
if (!['demo', 'live', 'night', 'patrol'].includes(mode) || !name || !/^[\w-]{1,80}$/.test(name)) {
  throw new Error('Usage: node src/shift.mjs demo|live|night|patrol RUN_NAME')
}
const dir = join('runs', name)
const path = 'sample/pricing.js'
const source = readFileSync(path, 'utf8')
const contract = JSON.parse(readFileSync('sample/contract.json', 'utf8'))
const project = mode === 'night' ? process.env.SONAR_PROJECT_KEY : undefined
if (mode === 'night' && (!project || !process.env.SONAR_TOKEN)) throw new Error('Set SONAR_PROJECT_KEY and SONAR_TOKEN')
mkdirSync(dir, { recursive: true })
const file = join(dir, 'shift.json')
const config = { mode, project, source, contract }
const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8'))
  : { config, started: Date.now(), done: [], pending: null }
if (JSON.stringify(state.config) !== JSON.stringify(config)) throw new Error('Run changed; use a fresh name')
save(file, state)

function log(role, event, data = {}) {
  const at = new Date().toISOString()
  appendFileSync(join(dir, 'night-shift.jsonl'), JSON.stringify({ at, role, event, data }) + '\n')
  appendFileSync(join(dir, 'night-shift.log'), [at, role, event, JSON.stringify(data)].join(' ') + '\n')
  console.log(at, role, event, JSON.stringify(data))
  if (role === 'omega' && data.next?.includes('appeal') && process.env.PAUSE_AFTER === 'challenge') {
    console.log('Paused after challenge. PID:', process.pid)
    process.kill(process.pid, 'SIGSTOP')
  }
}

const demo = {
  scout: async () => 'Check the inclusive free shipping threshold.',
  repair: async (_, __, brief) => `export default function price(input) {
  if (input.express) return 12 + input.weight * 2
  if (input.subtotal ${brief.startsWith('{') ? '>=' : '>'} (input.member ? 35 : 50)) return 0
  return 5 + input.weight
}
`,
  prove
}

async function act(issue) {
  if (state.done.includes(issue.key)) return
  state.pending = issue
  save(file, state)
  const work = mode === 'night' ? join(dir, `finding-${state.done.length + 1}`) : dir
  mkdirSync(work, { recursive: true })
  log('shift', 'finding', { mode, issue })
  const job = { source, issue, contract, mode }
  try {
    const result = await runCrew(work, job, mode === 'demo' ? demo : { scout, repair, prove }, log)
    const { candidate } = result
    const review = result.ok && !hasNestedTernary(candidate, contract) && (await prove(source, candidate, contract)).ok
    if (review && mode === 'patrol') {
      log('shift', 'auditing', { checked: result.checked })
      const audit = await patrol(dir, source, candidate, (role, event, data) => {
        log(role, event, data)
        writeReport(dir)
      })
      if (!audit.ok) {
        log('release', 'held', { issue, checked: audit.checked })
        process.exitCode = 1
        return
      }
    }
    if (review) {
      const target = join(dir, 'candidate.js')
      writeFileSync(target + '.tmp', candidate)
      renameSync(target + '.tmp', target)
      makePatch(dir, source)
    }
    log('release', review ? 'review' : 'held', { issue, checked: result.checked, witness: result.witness })
  } catch (error) {
    if (mode !== 'night') throw error
    log('release', 'held', { issue, message: error.message })
  }
  state.done.push(issue.key)
  state.pending = null
  save(file, state)
}

async function night() {
  const end = state.started + 6 * 60 * 60 * 1000
  const interval = 5 * 60 * 1000
  while (Date.now() < end) {
    const next = Date.now() + interval
    try {
      if (state.pending) await act(state.pending)
      if (Date.now() >= end) break
      const scan = await inspect(project, process.env.SONAR_TOKEN, path)
      log('sonar', 'poll', scan)
      if (scan.issue?.key) await act(scan.issue)
    } catch (error) {
      log('shift', 'error', { message: error.message })
    }
    writeReport(dir)
    await sleep(Math.max(0, Math.min(next, end) - Date.now()))
  }
  log('shift', 'ended', { started: new Date(state.started).toISOString(), processed: state.done.length })
}

try {
  if (mode === 'night') await night()
  else await act({ key: 'sample', rule: 'javascript:S3358', line: 4 })
} catch (error) {
  log('release', 'held', { message: error.message })
  process.exitCode = 1
} finally {
  writeReport(dir)
}
