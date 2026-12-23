import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { generateMutants } from './testgap.mjs'
import { addsSuppression, isCommentOnlyChange, stripComments } from './triage.mjs'
import { CONTRACT_TEST } from './contracts.mjs'
import { applyToCopy, readPatch } from './workspace.mjs'

// Independent checks for the strong crew. Agents never grade their own work: these functions run the
// shop suite, plant bugs (mutants), and judge a patch against the contract in docs/crew-contract.md.
// Everything that runs shop code goes through runNode, which wraps node in a macOS sandbox profile.

const SANDBOX_EXEC = '/usr/bin/sandbox-exec'
const NESTED_SANDBOX = 'sandbox_apply: Operation not permitted'
const DENIED_READS = ['.ssh', '.aws', '.config', 'Library/Keychains', '.claude']
const MAX_OUTPUT = 1 << 20
const MAX_CANDIDATES = 400
const DEFAULT_MUTANTS = 12
const MAX_CHANGED_LINES = 700
const MAX_REMOVED_TEST_LINES = 15
const MAX_FEEDBACK = 3000
const SHOP_FILE = /^shop\/[\w.-]+\.mjs$/
const TEST_FILE = /^test\/shop-[\w.-]+\.test\.mjs$/
const BUG_TEST_FILE = /^test\/shop-bug-[\w.-]+\.test\.mjs$/
const PROTECTED = new Set(['shop/SPEC.md', 'shop/backlog.json'])
const ALLOWED_IMPORTS = new Set(['node:test', 'node:assert', 'node:assert/strict', 'node:crypto', 'node:util'])
const FIX_KINDS = new Set(['bugfix', 'repair'])

let sandboxBroken = false

function clip(text, max = MAX_FEEDBACK) {
  const value = String(text ?? '')
  return value.length > max ? value.slice(0, max - 1) + '…' : value
}

// ---------- sandboxed node ----------

function sbplString(value) {
  return JSON.stringify(value)
}

/** The sandbox-exec profile for a run in `cwd`: no network, writes only inside cwd and /dev/null, no secrets. */
export function sandboxProfile(cwd, home = homedir()) {
  const real = realpathSync(cwd)
  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(deny file-write*)',
    `(allow file-write* (subpath ${sbplString(real)}) (literal "/dev/null"))`,
    ...DENIED_READS.map(rel => `(deny file-read* (subpath ${sbplString(join(home, rel))}))`)
  ].join('\n')
}

function execGroup(command, args, { cwd, env, timeoutMs }) {
  return new Promise(resolve => {
    let output = ''
    let timedOut = false
    let child
    const take = chunk => {
      output += chunk
      if (output.length > MAX_OUTPUT * 2) output = output.slice(-MAX_OUTPUT)
    }
    const killGroup = () => {
      try { process.kill(-child.pid, 'SIGKILL') } catch { child?.kill('SIGKILL') }
    }
    try {
      child = spawn(command, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ ok: false, code: null, output: String(error?.message ?? error), timedOut: false })
      return
    }
    child.stdout.setEncoding('utf8').on('data', take)
    child.stderr.setEncoding('utf8').on('data', take)
    const timer = setTimeout(() => { timedOut = true; killGroup() }, timeoutMs)
    child.on('error', error => {
      clearTimeout(timer)
      resolve({ ok: false, code: null, output: output + String(error.message), timedOut })
    })
    child.on('close', code => {
      clearTimeout(timer)
      resolve({ ok: code === 0 && !timedOut, code, output, timedOut })
    })
  })
}

/**
 * Run this Node with a minimal environment. On macOS it runs under sandbox-exec (no network, writes only
 * inside cwd). A run inside another sandbox cannot nest one, so it falls back to plain node and says so.
 * @param {string[]} args
 * @param {{ cwd: string, timeoutMs?: number }} options
 * @returns {Promise<{ ok: boolean, code: number | null, output: string, timedOut: boolean, sandboxed: boolean }>}
 */
export async function runNode(args, { cwd, timeoutMs = 60000 }) {
  const real = realpathSync(cwd)
  const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: real, TMPDIR: real, NO_COLOR: '1' }
  if (process.platform === 'darwin' && existsSync(SANDBOX_EXEC) && !sandboxBroken) {
    const result = await execGroup(SANDBOX_EXEC, ['-p', sandboxProfile(real), process.execPath, ...args], { cwd: real, env, timeoutMs })
    if (!(result.code === 71 && result.output.includes(NESTED_SANDBOX))) return { ...result, sandboxed: true }
    sandboxBroken = true
  }
  return { ...(await execGroup(process.execPath, args, { cwd: real, env, timeoutMs })), sandboxed: false }
}

// ---------- TAP parsing and failure summaries ----------

function unquote(value) {
  const text = value.trim()
  return text.length >= 2 && text.startsWith("'") && text.endsWith("'") ? text.slice(1, -1).replaceAll("''", "'") : text
}

function parseYamlBlock(block) {
  const out = {}
  const base = block.length ? block[0].length - block[0].trimStart().length : 0
  let key = null
  for (const raw of block) {
    const line = raw.slice(Math.min(base, raw.length - raw.trimStart().length))
    const colon = line.indexOf(':')
    if (colon > 0 && line[0] !== ' ' && line[0] !== '-') {
      key = line.slice(0, colon).trim()
      out[key] = [line.slice(colon + 1).trim()]
    } else if (key) {
      out[key].push(line.slice(Math.min(2, line.length - line.trimStart().length)).trimEnd())
    }
  }
  const values = {}
  for (const [name, parts] of Object.entries(out)) {
    const lines = parts[0] === '|-' || parts[0] === '|' ? parts.slice(1) : parts
    values[name] = unquote(lines.join('\n')).trim()
  }
  return values
}

/**
 * Parse Node's TAP reporter output. `failures` holds failing tests only (suites that fail merely because
 * a child failed are left out), each with its YAML diagnostics.
 * @param {string} output
 */
export function parseTap(output) {
  const lines = String(output ?? '').split('\n')
  const counts = { tests: 0, pass: 0, fail: 0 }
  const stack = []
  const failures = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const text = line.trim()
    const indent = line.length - line.trimStart().length
    if (text.startsWith('# Subtest: ')) {
      const depth = Math.floor(indent / 4)
      stack.length = depth
      stack[depth] = text.slice('# Subtest: '.length)
      continue
    }
    if (indent === 0 && text.startsWith('# ')) {
      const [label, number] = text.slice(2).split(' ')
      if (label in counts && /^\d+$/.test(number ?? '')) counts[label] = Number(number)
      continue
    }
    if (!text.startsWith('not ok ')) continue
    const dash = text.indexOf(' - ')
    const name = dash === -1 ? text.slice('not ok '.length) : text.slice(dash + 3)
    const block = []
    if (lines[i + 1]?.trim() === '---') {
      for (let j = i + 2; j < lines.length && lines[j].trim() !== '...'; j++) block.push(lines[j])
    }
    const info = parseYamlBlock(block)
    if (info.failureType === 'subtestsFailed') continue
    const depth = Math.floor(indent / 4)
    failures.push({
      name: [...stack.slice(0, depth), name].join(' > '),
      code: info.code ?? '',
      failureType: info.failureType ?? '',
      location: info.location ?? '',
      exitCode: info.exitCode ?? '',
      error: info.error ?? '',
      expected: info.expected ?? '',
      actual: info.actual ?? '',
      stack: info.stack ?? ''
    })
  }
  return { ...counts, failures }
}

function relativize(text, cwd) {
  let out = String(text)
  if (!cwd) return out
  const roots = new Set([cwd])
  try { roots.add(realpathSync(cwd)) } catch { /* directory is gone: nothing to map */ }
  for (const root of roots) {
    out = out.split(`file://${root}/`).join('').split(`${root}/`).join('')
  }
  return out
}

function isInternalLine(line) {
  return line.includes('node:internal') || line.includes('node_modules') || line.includes('(node:') || line.trimStart().startsWith('at node:')
}

function usefulFrames(stack) {
  return stack.split('\n').filter(line => !isInternalLine(line) && (line.includes('shop/') || line.includes('test/'))).slice(0, 3)
}

function failureBlock(failure) {
  const out = [`FAIL ${failure.name}`]
  if (failure.location) out.push(`  at ${failure.location}`)
  const error = failure.error.split('\n').filter(line => !isInternalLine(line)).slice(0, 8)
  if (error.length) out.push('  ' + error.join('\n  '))
  if (failure.expected) out.push(`  expected: ${clip(failure.expected, 300)}`)
  if (failure.actual) out.push(`  actual: ${clip(failure.actual, 300)}`)
  for (const frame of usefulFrames(failure.stack)) out.push('  ' + frame.trim())
  return out.join('\n')
}

/**
 * The useful part of a failed run, for the agents: failing test names, expected, actual and locations inside
 * shop/ or test/. No Node internal stack lines, at most 3000 characters.
 * @param {string} output
 * @param {{ cwd?: string, max?: number }} [options]
 */
export function describeFailures(output, { cwd = '', max = MAX_FEEDBACK } = {}) {
  const clean = relativize(output, cwd)
  const tap = parseTap(clean)
  const sections = []
  if (tap.failures.length) {
    sections.push(`${tap.failures.length} failing test${tap.failures.length === 1 ? '' : 's'}`)
    sections.push(...tap.failures.map(failureBlock))
  }
  // A test file that crashes (syntax error, missing import) leaves its message in TAP comment lines.
  if (!tap.failures.length || tap.failures.some(f => f.exitCode !== '')) {
    const isTap = clean.startsWith('TAP version')
    const crash = []
    for (const raw of clean.split('\n')) {
      if (isTap && !raw.startsWith('# ')) continue
      const text = isTap ? raw.slice(2) : raw
      if (text.startsWith('Subtest: ') || /^(?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) /.test(text)) continue
      if (isInternalLine(text) || text.trimStart().startsWith('at ') || !text.trim() || text.startsWith('Node.js v')) continue
      if (!crash.includes(text)) crash.push(text)
    }
    if (crash.length) sections.push(crash.slice(0, 12).join('\n'))
  }
  return clip(sections.join('\n').trim() || 'The run failed without a readable message', max)
}

// ---------- running the suite ----------

function shopTests(dir) {
  const testDir = join(dir, 'test')
  if (!existsSync(testDir)) return []
  return readdirSync(testDir).filter(name => /^shop-[\w.-]+\.test\.mjs$/.test(name)).sort().map(name => `test/${name}`)
}

/**
 * Run the shop tests (or just `files`) in a sandbox.
 * @param {string} cwd
 * @param {string[]} [files]
 * @param {{ timeoutMs?: number }} [options]
 */
export async function runShopSuite(cwd, files, { timeoutMs = 120000 } = {}) {
  try {
    const list = files ?? shopTests(cwd)
    if (!list.length) return { ok: true, pass: 0, fail: 0, failures: [], output: 'No shop tests to run', details: [] }
    const run = await runNode(['--test', '--test-reporter=tap', ...list], { cwd, timeoutMs })
    const tap = parseTap(run.output)
    const failures = tap.failures.map(f => f.name)
    if (run.timedOut) failures.push('(the run timed out)')
    const ok = run.ok && tap.failures.length === 0
    if (!ok && failures.length === 0) failures.push(`(node exited with code ${run.code})`)
    return {
      ok, pass: tap.pass, fail: failures.length, failures,
      output: ok ? `${tap.pass} tests passed` : (run.timedOut ? `The test run timed out after ${Math.round(timeoutMs / 1000)}s\n` : '') + describeFailures(run.output, { cwd }),
      details: tap.failures
    }
  } catch (error) {
    return { ok: false, pass: 0, fail: 1, failures: ['(could not run)'], output: clip(String(error?.message ?? error)), details: [] }
  }
}

// ---------- imports and dangerous APIs ----------

/** Module specifiers of static imports and re-exports, read from comment-stripped code. */
export function importSpecs(source) {
  const code = stripComments(source)
  const specs = []
  for (const match of code.matchAll(/\b(?:import|export)\b/g)) {
    const start = match.index + match[0].length
    for (let i = start; i < Math.min(code.length, start + 4000); i++) {
      const ch = code[i]
      if (ch === ';' || ch === '=' || ch === '(' || ch === ')') break
      if (ch !== '"' && ch !== "'") continue
      const end = code.indexOf(ch, i + 1)
      if (end === -1) break
      const before = code.slice(start, i).trim()
      const sideEffect = match[0] === 'import' && before === ''
      const fromClause = before.endsWith('from') && (before.length === 4 || /[\s}*]/.test(before.at(-5)))
      if (sideEffect || fromClause) specs.push(code.slice(i + 1, end))
      break
    }
  }
  return specs
}

function resolveSpec(file, spec) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null
  return posix.normalize(posix.join(posix.dirname(file), spec))
}

/** @type {Array<[RegExp, string]>} */
const DANGEROUS = [
  [/\bchild_process\b/, 'child_process'],
  [/['"`](?:node:)?(?:net|http|https|http2|dgram|tls|dns|worker_threads|cluster|vm|inspector)['"`]/, 'a network, process or vm module'],
  [/['"`](?:node:)?fs(?:\/promises)?['"`]/, 'node:fs'],
  [/(?<![\w$.])fetch\s*\(|\b(?:globalThis|global|window|self)\s*\.\s*fetch\b/, 'fetch'],
  [/(?<![\w$.])eval\s*\(/, 'eval'],
  [/\bnew\s+Function\b|(?<![\w$.])Function\s*\(/, 'the Function constructor'],
  [/\bprocess\s*(?:\.\s*(?:env|exit|kill|binding|dlopen|chdir|abort|reallyExit)\b|\[)/, 'process.env, process.exit or similar'],
  [/\bimport\s*\(|\bimport\s*\.\s*meta\s*\.\s*resolve\b/, 'dynamic import'],
  [/(?<![\w$.])require\s*\(|\bcreateRequire\b/, 'require']
]

/**
 * Reasons a shop or test file is unsafe to run, empty when it is fine.
 * @param {string} file repo-relative path, used to resolve relative imports
 * @param {string} source
 */
export function dangerousApis(file, source) {
  const code = stripComments(source)
  const reasons = []
  for (const [pattern, label] of DANGEROUS) if (pattern.test(code)) reasons.push(`${file}: uses ${label}, which is not allowed`)
  for (const spec of importSpecs(source)) {
    if (ALLOWED_IMPORTS.has(spec)) continue
    const target = resolveSpec(file, spec)
    if (target && target.startsWith('shop/') && target.endsWith('.mjs')) continue
    reasons.push(`${file}: import of '${spec}' is not allowed (only node:test, node:assert, node:assert/strict, node:crypto, node:util and files inside shop/)`)
  }
  return reasons
}

// ---------- mutation score ----------

function copyTree(dir, dest) {
  cpSync(dir, dest, { recursive: true, filter: src => !/(?:^|\/)(?:\.git|node_modules)$/.test(src) })
  const modules = join(dir, 'node_modules')
  if (existsSync(modules)) symlinkSync(realpathSync(modules), join(dest, 'node_modules'))
}

async function mapPool(items, size, fn) {
  const out = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      out[index] = await fn(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker))
  return out
}

/** Shop tests that exercise `target`: those importing it directly or through other shop modules. */
function testsFor(dir, target) {
  const importsOf = file => importSpecs(readFileSync(join(dir, file), 'utf8')).map(spec => resolveSpec(file, spec)).filter(Boolean)
  const shopDir = join(dir, 'shop')
  const modules = existsSync(shopDir) ? readdirSync(shopDir).filter(name => name.endsWith('.mjs')).map(name => `shop/${name}`) : []
  const graph = new Map(modules.map(file => [file, importsOf(file)]))
  const affected = new Set([target])
  for (let grown = true; grown;) {
    grown = false
    for (const [file, imports] of graph) {
      if (!affected.has(file) && imports.some(imported => affected.has(imported))) {
        affected.add(file)
        grown = true
      }
    }
  }
  const all = shopTests(dir)
  const direct = all.filter(file => importsOf(file).some(imported => affected.has(imported)))
  return direct.length ? direct : all
}

function spreadPick(list, count) {
  if (list.length <= count) return list
  return Array.from({ length: count }, (_, i) => list[Math.floor((i * list.length) / count)])
}

async function evaluateMutant(mutant, { dir, target, tests, timeoutMs }) {
  const work = mkdtempSync(join(tmpdir(), 'tnm-mutant-'))
  try {
    copyTree(dir, work)
    writeFileSync(join(work, target), mutant.source)
    // new vm.Script cannot check ESM, so ask node itself
    if (!(await runNode(['--check', target], { cwd: work, timeoutMs: 15000 })).ok) return { mutant, valid: false, killed: false }
    const run = await runNode(['--test', ...tests], { cwd: work, timeoutMs })
    return { mutant, valid: true, killed: !run.ok }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/**
 * Plant bugs (mutants) in `module` and see whether the shop tests that cover it notice. Mutants that do not
 * parse are dropped. A timeout counts as killed. Ids are stable for the same source, so `only` can rerun survivors.
 * @param {{ dir: string, module: string, max?: number, only?: string[], timeoutMs?: number, concurrency?: number, baseline?: boolean }} options
 */
export async function mutationScore({ dir, module, max = DEFAULT_MUTANTS, only, timeoutMs = 30000, concurrency = 3, baseline = true }) {
  const target = posix.normalize(module)
  const empty = (extra = {}) => ({ killed: 0, total: 0, score: 0, survivors: [], ...extra })
  const source = readFileSync(join(dir, target), 'utf8')
  const tests = testsFor(dir, target)
  if (!tests.length) return empty({ error: 'There are no shop tests to run' })
  if (baseline) {
    const base = await runNode(['--test', ...tests], { cwd: dir, timeoutMs })
    if (!base.ok) return empty({ error: 'The tests fail on the unchanged module: ' + describeFailures(base.output, { cwd: dir, max: 800 }) })
  }
  const all = generateMutants(source, { max: MAX_CANDIDATES })
  const wanted = only ? new Set(only) : null
  const pool = wanted ? all.filter(mutant => wanted.has(mutant.id)) : spreadPick(all, max * 2)
  const results = []
  const enough = () => !wanted && results.filter(r => r.valid).length >= max
  for (let i = 0; i < pool.length && !enough(); i += concurrency) {
    results.push(...(await mapPool(pool.slice(i, i + concurrency), concurrency, mutant => evaluateMutant(mutant, { dir, target, tests, timeoutMs }))))
  }
  const used = results.filter(r => r.valid).slice(0, wanted ? undefined : max)
  const killed = used.filter(r => r.killed).length
  const total = used.length
  return {
    killed, total, score: total ? Math.round((killed / total) * 100) / 100 : 0,
    survivors: used.filter(r => !r.killed).map(({ mutant }) => ({ line: mutant.line, from: mutant.from, to: mutant.to, id: mutant.id }))
  }
}

// ---------- the contract: scope, suppression, safety, suite, proof ----------

function checkScope(job, files) {
  const kind = job.kind
  if (!files.length) return { problems: kind === 'bughunt' || job.data?.inspect ? [] : ['No files were changed'], removedTestLines: 0 }
  const problems = []
  for (const file of files) {
    if (PROTECTED.has(file.path)) problems.push(`${file.path} is part of the contract and must not change`)
    else if (!SHOP_FILE.test(file.path) && !TEST_FILE.test(file.path)) problems.push(`${file.path} is outside the allowed files (only shop/*.mjs and test/shop-*.test.mjs may change)`)
    else if (CONTRACT_TEST.test(file.path) && !(kind === 'contract' && file.status === 'added')) problems.push(`${file.path} is a contract a person approved and must not change`)
    else if (file.status === 'deleted' && SHOP_FILE.test(file.path)) problems.push(`${file.path} was deleted; shop modules may not be removed`)
  }
  const changed = files.reduce((sum, file) => sum + file.added + file.deleted, 0)
  if (changed > MAX_CHANGED_LINES) problems.push(`${changed} lines changed; the limit is ${MAX_CHANGED_LINES}`)
  const removedTestLines = files.filter(file => TEST_FILE.test(file.path)).reduce((sum, file) => sum + file.deleted, 0)
  if (removedTestLines > 0 && !FIX_KINDS.has(kind)) problems.push(`${removedTestLines} existing test lines were removed; only bugfix and repair jobs may remove test lines`)
  if (removedTestLines > MAX_REMOVED_TEST_LINES) problems.push(`${removedTestLines} existing test lines were removed; the limit is ${MAX_REMOVED_TEST_LINES}`)
  if (kind === 'bughunt' && !files.every(file => BUG_TEST_FILE.test(file.path) && file.status === 'added')) {
    problems.push('A bug hunt may only add new files named test/shop-bug-<module>.test.mjs')
  }
  if (kind === 'contract' && !(files.length === 1 && files[0].status === 'added' && CONTRACT_TEST.test(files[0].path))) {
    problems.push('A contract is exactly one new file named test/shop-contract-<topic>.test.mjs')
  }
  if (kind === 'tests' && !files.every(file => TEST_FILE.test(file.path))) problems.push('A mutation job may only change test/shop-*.test.mjs files')
  if (kind === 'feature') {
    if (!files.some(file => SHOP_FILE.test(file.path) && file.status === 'added')) problems.push('A feature needs a new module in shop/')
    if (!files.some(file => TEST_FILE.test(file.path) && file.status === 'added')) problems.push('A feature needs a new test file test/shop-<name>.test.mjs')
  }
  return { problems, removedTestLines }
}

function readOr(file, fallback = '') {
  return existsSync(file) ? readFileSync(file, 'utf8') : fallback
}

function checkSuppressions(job, files, from, copy) {
  const problems = []
  for (const file of files.filter(f => f.status !== 'deleted')) {
    const before = readOr(join(from, file.path))
    const after = readFileSync(join(copy, file.path), 'utf8')
    if (addsSuppression(before, after)) problems.push(`${file.path} adds a NOSONAR or eslint-disable suppression instead of fixing the code`)
    if (job.kind === 'sonar' && before && SHOP_FILE.test(file.path) && isCommentOnlyChange(before, after)) {
      problems.push(`${file.path} only changes comments or whitespace; fix the code`)
    }
  }
  return problems
}

function survivorList(survivors) {
  return survivors.slice(0, 10).map(s => `line ${s.line}: ${s.from} -> ${s.to}`).join('\n')
}

async function proveFeature(files, copy, options) {
  const modules = files.filter(f => SHOP_FILE.test(f.path) && f.status !== 'deleted').map(f => f.path)
  let killed = 0
  let total = 0
  const survivors = []
  for (const module of modules) {
    const score = await mutationScore({ dir: copy, module, baseline: false, ...options })
    killed += score.killed
    total += score.total
    survivors.push(...score.survivors.map(s => ({ ...s, from: `${module} ${s.from}` })))
  }
  if (total === 0) return { ok: true, proof: 'No mutants could be planted in the changed modules' }
  const proof = `${killed} of ${total} planted bugs caught`
  if (killed * 5 >= total * 3) return { ok: true, proof }
  return { ok: false, proof, output: `${proof}; at least 60% are needed. Tests that would catch these survivors:\n${survivorList(survivors)}` }
}

async function proveMutation(job, copy, options) {
  const ids = (job.data?.survivors ?? []).map(s => s?.id).filter(Boolean)
  if (job.data?.inspect && !ids.length) return { ok: true, proof: 'New tests for its contract pass' }
  if (!job.module || ids.length === 0) return { ok: false, proof: '', output: 'The job lists no surviving mutants to kill' }
  const score = await mutationScore({ dir: copy, module: job.module, only: ids, baseline: false, ...options })
  const proof = `${score.killed} of ${ids.length} surviving mutants now caught`
  if (score.killed * 5 >= ids.length * 2) return { ok: true, proof }
  return { ok: false, proof, output: `${proof}; at least 40% are needed. Still surviving:\n${survivorList(score.survivors)}` }
}

async function proveHunt(files, copy, timeoutMs) {
  const fresh = files.filter(f => f.status === 'added' && BUG_TEST_FILE.test(f.path)).map(f => f.path)
  if (!fresh.length) return { ok: true, proof: 'No bug found' }
  const run = await runNode(['--test', '--test-reporter=tap', ...fresh], { cwd: copy, timeoutMs })
  const failures = parseTap(run.output).failures
  const byAssertion = failures.filter(f => f.code === 'ERR_ASSERTION' && fresh.some(file => f.location.includes(file)))
  if (byAssertion.length > 0 && byAssertion.length === failures.length && !run.timedOut) {
    return { ok: true, proof: `${byAssertion.length} new test${byAssertion.length === 1 ? '' : 's'} fail by assertion on the current code`, output: describeFailures(run.output, { cwd: copy }) }
  }
  const why = failures.length === 0 && run.ok
    ? 'The new tests all pass on the current code, so they prove nothing. A bug-hunt test must fail by assertion where the code deviates from shop/SPEC.md.'
    : 'A bug-hunt test must fail by an assertion (AssertionError) inside the new test file. A syntax error, missing import or thrown error is not proof.'
  return { ok: false, proof: '', output: `${why}\n${describeFailures(run.output, { cwd: copy })}` }
}

// A contract must really guard: its test passes today, and fails by assertion on the code from before the fix.
async function proveContract(job, files, copy, timeoutMs) {
  const old = mkdtempSync(join(dirname(copy), 'unfixed-'))
  try {
    copyTree(copy, old)
    cpSync(join(job.data.unfixedDir, 'shop'), join(old, 'shop'), { recursive: true })
    const run = await runNode(['--test', '--test-reporter=tap', files[0].path], { cwd: old, timeoutMs })
    const { failures, pass } = parseTap(run.output)
    const caught = failures.filter(f => f.code === 'ERR_ASSERTION')
    if (caught.length && !run.timedOut) {
      return { ok: true, proof: `${caught.length} of its ${caught.length + (failures.length - caught.length) + pass} tests fail on the code from before the fix, and all pass now`, output: describeFailures(run.output, { cwd: old }) }
    }
    return { ok: false, proof: '', output: 'The contract test also passes on the code from before the fix, or fails there without an assertion, so it would not have caught this bug. Assert the general rule on inputs like the ones in the bug.\n' + (run.ok ? '' : describeFailures(run.output, { cwd: old })) }
  } finally {
    rmSync(old, { recursive: true, force: true })
  }
}

/**
 * Judge a patch with the contract's checks, in order: scope, suppression, safety, suite, proof. Never throws.
 * @param {{ job: any, from: string, patch: string, files?: Array<{ path: string, added: number, deleted: number, status: string }>, modulesDir?: string, scratch?: string, timeoutMs?: number, mutationTimeoutMs?: number }} input
 * @returns {Promise<{ ok: boolean, stage: string, output: string, proof: string, removedTestLines?: number }>}
 */
export async function verifyJob({ job, from, patch, files, modulesDir, scratch, timeoutMs = 120000, mutationTimeoutMs = 30000 }) {
  let stage = 'scope'
  let removedTestLines = 0
  const parent = scratch ?? tmpdir()
  mkdirSync(parent, { recursive: true })
  const work = mkdtempSync(join(parent, 'verify-'))
  const done = (ok, output, proof = '') => ({ ok, stage, output: clip(output), proof, removedTestLines })
  try {
    const copy = join(work, 'copy')
    try {
      await applyToCopy({ from, to: copy, patch, modulesDir })
    } catch (error) {
      return done(false, 'The patch does not apply to the current code: ' + String(error?.message ?? error))
    }
    const changed = (await readPatch(copy)).files
    const list = changed.length || !files ? changed : files
    const scope = checkScope(job, list)
    removedTestLines = scope.removedTestLines
    if (scope.problems.length) return done(false, scope.problems.join('\n'))
    if (!list.length) return done(true, 'No changes', job.data?.inspect ? 'Its tests already cover the contract' : 'No bug found')

    stage = 'suppression'
    const suppressed = checkSuppressions(job, list, from, copy)
    if (suppressed.length) return done(false, suppressed.join('\n'))

    stage = 'safety'
    const unsafe = list.filter(f => f.status !== 'deleted').flatMap(f => dangerousApis(f.path, readFileSync(join(copy, f.path), 'utf8')))
    if (unsafe.length) return done(false, unsafe.join('\n'))

    stage = 'suite'
    const fresh = job.kind === 'bughunt' ? list.filter(f => f.status === 'added').map(f => f.path) : []
    const suite = await runShopSuite(copy, shopTests(copy).filter(file => !fresh.includes(file)), { timeoutMs })
    if (!suite.ok) return done(false, suite.output)

    stage = 'proof'
    const options = { timeoutMs: mutationTimeoutMs }
    /** @type {{ ok: boolean, proof: string, output?: string }} */
    let proved = { ok: true, proof: `${suite.pass} tests pass`, output: suite.output }
    if (job.kind === 'feature') proved = await proveFeature(list, copy, options)
    else if (job.kind === 'tests') proved = await proveMutation(job, copy, options)
    else if (job.kind === 'bughunt') proved = await proveHunt(list, copy, timeoutMs)
    else if (job.kind === 'contract') proved = await proveContract(job, list, copy, timeoutMs)
    else if (job.kind === 'bugfix') {
      const missing = (job.files ?? []).filter(file => BUG_TEST_FILE.test(file) && !existsSync(join(copy, file)))
      proved = missing.length
        ? { ok: false, proof: '', output: `The failing tests to fix are missing: ${missing.join(', ')}` }
        : { ok: true, proof: `The hunter's tests and the other ${suite.pass} tests pass`, output: suite.output }
    }
    return done(proved.ok, proved.ok ? (proved.output ?? suite.output) : (proved.output ?? 'The proof failed'), proved.proof)
  } catch (error) {
    return done(false, String(error?.message ?? error))
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/**
 * The most weakly tested of `modules`, with the planted bugs that got away. With `ids`, only those bugs are tried again.
 * @param {{ dir: string, modules: string[], ids?: string[] }} input
 */
export async function weakestModule({ dir, modules, ids }) {
  const scores = []
  for (const module of modules) {
    const score = await mutationScore({ dir, module, baseline: false, ...(ids ? { only: ids } : {}) })
    if (score.total) scores.push({ module, ...score })
  }
  return scores.sort((a, b) => a.score - b.score)[0] ?? null
}

/**
 * A fix needs a test that would have caught the bug: one of `tests` must fail by assertion on the code from before it.
 * @param {{ dir: string, before: string, tests: string[], timeoutMs?: number }} input
 */
export async function provesFix({ dir, before, tests, timeoutMs = 60000 }) {
  const missing = { ok: false, proof: '', output: 'No new or changed test fails on the code from before the fix. Add one per bug, using the exact input from the report.' }
  if (!tests.length) return missing
  const old = mkdtempSync(join(tmpdir(), 'tnm-before-'))
  try {
    copyTree(dir, old)
    cpSync(join(before, 'shop'), join(old, 'shop'), { recursive: true })
    const run = await runNode(['--test', '--test-reporter=tap', ...tests], { cwd: old, timeoutMs })
    const caught = parseTap(run.output).failures.filter(f => f.code === 'ERR_ASSERTION').length
    return caught ? { ok: true, proof: `${caught} test${caught === 1 ? ' fails' : 's fail'} without the fix and pass${caught === 1 ? 'es' : ''} with it`, output: '' } : missing
  } finally {
    rmSync(old, { recursive: true, force: true })
  }
}
