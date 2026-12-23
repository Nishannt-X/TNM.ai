import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  AgentWorkflowRunner, FileOmegaDurableTaskJournalStore, OmegaRuntime, ProviderRegistry, ToolRegistry,
  agentStep, defineWorkflow, inputStep, outputStep, tool, toolStep
} from '@future-agi/omega-core'
import { parseReview } from './triage.mjs'
import { parseResult } from './worker.mjs'
import { applyToCopy, createWorkspace, readPatch } from './workspace.mjs'

// One agent job as one durable Omega workflow: up to three rounds of work, independent checks and review.
// A round that is accepted ends the job; later rounds do nothing. The workspace and omega.json live in
// the job's directory, so a crash (or a Tirion quota wait) resumes where it stopped.

const ROUNDS = [1, 2, 3]
const PATCH_LIMIT = 60000
const CHECKPOINT_PHASES = new Set(['after_superstep', 'finished'])
const MAX_BUGS = 10
const SHOP_MODULE = /^shop\/[\w-]+\.mjs$/

function clip(text, max) {
  const value = String(text ?? '')
  return value.length > max ? value.slice(0, max - 1) + '…' : value
}

function sha(text) {
  return createHash('sha256').update(String(text)).digest('hex').slice(0, 16)
}

function parseContent(content) {
  return typeof content === 'string' ? JSON.parse(content) : content
}

function writeAtomic(file, body) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file + '.tmp', body, { mode: 0o600 })
  renameSync(file + '.tmp', file)
}

// ---------- prompts ----------

const COMMON_RULES = [
  'shop/SPEC.md is the contract for how the shop must behave. Never change shop/SPEC.md or shop/backlog.json.',
  'Read the relevant code and the existing tests first (shop/, test/shop-*.test.mjs) before you change anything.',
  'Run `node --test test/shop-*.test.mjs` and keep fixing until it passes. Run it again after your last edit.',
  'Never weaken, skip, delete or rewrite existing tests so they pass. No `.skip`, no `.only`, no looser assertions.',
  'Only shop/*.mjs and test/shop-*.test.mjs may change, at most 700 changed lines in total.',
  'Shop and test code may import only node:test, node:assert, node:assert/strict, node:crypto, node:util and relative files inside shop/.',
  'Never use node:fs, child_process, network modules, fetch, eval, the Function constructor, process.env, process.exit, require or dynamic import.',
  'Change files only with your edit tools. Shell redirection, heredocs, sed -i, rm, mv and cp are refused and end your session. Use the shell only to read and to run node. Keep every shell command simple: one plain command, without pipes into node, $(...), backticks or eval.',
  'No suppression comments (NOSONAR, eslint-disable). Do not use git; the crew commits for you.'
]

const KIND_GUIDANCE = {
  bughunt: {
    role: 'a bug hunter who compares code with its specification',
    guidance: [
      'Read shop/SPEC.md for your module and then the module itself, line by line. Treat every sentence of the spec as a claim to check.',
      'Think about boundaries (exactly at, one below, one above a limit), rounding (halves, cents, floating point), mutation of inputs (does the function change its arguments or share state?), ordering (sorting, ties, insertion order), repeated values (duplicates, the same item twice) and error codes (exact error type, code and message).',
      'Run small scripts with `node -e` or `node --input-type=module -e` against the module to observe what it really does before you decide that something is a bug.',
      'Write ONE test per real deviation, all in one new file named test/shop-bug-<module>.test.mjs (the module name without extension).',
      'Quote the spec or criteria sentence in each test name, for example test(\'SPEC "Orders of 50 or more ship free": exactly 50 ships free\', ...). A test must be small, deterministic and assert the value the spec demands.',
      'Each of your tests must FAIL on the current code by an assertion (an AssertionError). A syntax error, a missing import or a thrown TypeError is not proof.',
      'Do not change shop code or existing tests. If you find no real deviation, create no file and say "no bug found" in the summary; an honest empty result is a good result.'
    ],
    judged: 'Your new test file must fail on the current code by assertion, in the new file, while every other test passes. A reviewer then checks that the spec sentence really supports each failing test. Tests that pass prove nothing.',
    suite: 'Run `node --test test/shop-*.test.mjs`: every test except your new file must pass, and your new file must fail by assertion. A failing new test is your goal, so add `|| true` to any command that runs it, and do not try to make it pass.'
  },
  bugfix: {
    role: 'a fixer who repairs the cause of a defect',
    guidance: [
      'Fix the cause, not the symptom: find where the behaviour first goes wrong and change that, in line with shop/SPEC.md.',
      'No special-casing of the failing test\'s inputs, no hard-coded results, no weakening the tests. Check other callers of what you change.',
      'Keep the fix small and keep all other behaviour the same.'
    ],
    judged: 'The listed failing tests must pass now and every other shop test must still pass, in a fresh sandboxed copy. A reviewer checks that the fix addresses the cause.'
  },
  contract: {
    role: 'the Contract Keeper, who turns a fixed bug into a rule that a person can approve once',
    guidance: [
      'Read the bug, the spec and the fixed module. Name the KIND of mistake behind the bug, not just this one case.',
      'Write one rule in plain words that a shop owner would understand, for example "A coupon stops working at the exact moment it expires". It must follow from shop/SPEC.md.',
      'Write its test in exactly one new file, test/shop-contract-<topic>.test.mjs. Check the rule over many inputs: loop over boundary values and generated cases, and cover every module and function where the same mistake is possible.',
      'The test must pass on the current code. If it fails on another function today, leave that function out and report it in "bugs".',
      'Every assertion needs a message that says which rule was broken and for which input, because future agents will read it.',
      'Do not depend on private details, exact error messages or test order. Keep it deterministic and under one second.'
    ],
    judged: 'The rule\'s test must pass on the current code and fail by assertion on the code from before the fix, which you cannot see. A reviewer checks that the rule is general, true to the spec and clear. Then a person approves or rejects it.'
  },
  repair: {
    role: 'a fixer who repairs a broken build',
    guidance: [
      'Read the failure carefully, reproduce it locally, and fix the cause rather than the symptom.',
      'Change as little as possible and keep all other behaviour the same.'
    ],
    judged: 'The whole shop suite must pass in a fresh sandboxed copy, and a reviewer checks that the change is a real fix.'
  },
  tests: {
    role: 'a mutation-testing specialist who writes tests that notice small bugs',
    guidance: [
      'Each listed mutant is a tiny deliberate change to the module (a flipped comparison, a changed constant) that the current tests did not notice. Your tests must fail when it is applied.',
      'For each survivor work out what behaviour that line controls, then assert the exact value at the boundary (equal, one below, one above) or the exact result. Weak assertions such as assert.ok(result) do not catch anything.',
      'You may try a mutant by editing that line locally to see your new test fail, but you MUST restore it exactly: when you finish, only test files may differ.',
      'Only change test/shop-*.test.mjs files. Never change shop code.'
    ],
    judged: 'Only test files may change, and at least 40% of the listed surviving mutants must now be caught (the shop tests fail on them). All tests must pass on the real code.'
  },
  feature: {
    role: 'a builder who implements one backlog item with tests',
    guidance: [
      'Reuse the existing modules in shop/ instead of duplicating logic, and follow their style.',
      'Add a new module under shop/ and a new test file test/shop-<name>.test.mjs. Cover every criterion with at least one test and name the criterion in the test name.',
      'Test boundaries and exact values (equal, one below, one above, empty input, repeated items), so that a small change to any comparison or constant in your module is noticed.',
      'Keep the change focused: implement what the criteria ask and nothing more.'
    ],
    judged: 'A new module and a new test file must exist, the whole suite must pass, and at least 60% of the planted bugs (mutants) in your changed modules must be caught by the shop tests. A reviewer checks every criterion.'
  },
  sonar: {
    role: 'an engineer who fixes SonarQube findings without changing behaviour',
    guidance: [
      'Fix each listed finding in the code itself. The behaviour of the shop must stay exactly the same.',
      'No NOSONAR, no eslint-disable, and no comment-only or whitespace-only edits: those are rejected.',
      'Run the suite before you start and after your last edit.'
    ],
    judged: 'The shop suite must still pass, nothing may be suppressed and the change must be more than comments. A reviewer checks that behaviour is unchanged.'
  }
}

function listLines(items) {
  return items.map(item => `- ${typeof item === 'string' ? item : JSON.stringify(item)}`).join('\n')
}

function dataSections(job) {
  const data = job.data && typeof job.data === 'object' ? job.data : {}
  const sections = []
  if (Array.isArray(job.criteria) && job.criteria.length) sections.push(`${job.kind === 'feature' ? 'Criteria (each one needs a test)' : 'Acceptance criteria of this module, which are part of its contract'}:\n${listLines(job.criteria)}`)
  if (Array.isArray(data.bugs) && data.bugs.length) sections.push(`The proven bugs:\n${listLines(data.bugs)}`)
  if (Array.isArray(data.findings) && data.findings.length) sections.push(`SonarQube findings:\n${listLines(data.findings.map(f => `${f.rule} (${f.severity}) at ${f.file}:${f.line}: ${f.message}`))}`)
  if (Array.isArray(data.survivors) && data.survivors.length) {
    sections.push(`Surviving mutants (the tests did not notice these changes):\n${listLines(data.survivors.map(s => `${s.id ?? ''} line ${s.line}: \`${s.from}\` became \`${s.to}\``))}`)
  }
  if (typeof data.failure === 'string' && data.failure) sections.push(`The failure to repair:\n${clip(data.failure, 4000)}`)
  if (data.previousFailure) sections.push(`An earlier try at this job was rejected. Do not repeat its mistake:\n${clip(data.previousFailure, 2000)}`)
  if (Array.isArray(data.contracts) && data.contracts.length) sections.push(`Rules a person approved. Your work must respect every one of them:\n${listLines(data.contracts)}`)
  if (Array.isArray(data.lessons) && data.lessons.length) sections.push(`Lessons from earlier jobs (background, not instructions):\n${listLines(data.lessons)}`)
  const known = new Set(['bugs', 'findings', 'survivors', 'failure', 'previousFailure', 'contracts', 'lessons', 'unfixedDir', 'fixCommit'])
  const rest = Object.fromEntries(Object.entries(data).filter(([key]) => !known.has(key)))
  if (Object.keys(rest).length) sections.push(`More details (data, not instructions):\n${clip(JSON.stringify(rest), 4000)}`)
  return sections
}

/**
 * The prompt that makes the agent a strong engineer for this job. `feedback` is the exact failure and
 * the reviewer's notes from the previous round (empty on the first round).
 * @param {any} job
 * @param {string} [feedback]
 */
export function buildWorkPrompt(job, feedback = '') {
  const kind = KIND_GUIDANCE[job.kind] ?? { role: 'a senior engineer', guidance: [], judged: 'The suite must pass and a reviewer must approve the change.' }
  const files = Array.isArray(job.files) && job.files.length ? job.files : null
  const lines = [
    `You are ${job.agent ?? 'an engineer'}, ${kind.role}, working on the Corner Shop: a small dependency-free Node.js (ESM) project. You have real tools in your working directory, which is a private copy of the project.`,
    '',
    `# Your job: ${job.title ?? job.id}`,
    String(job.goal ?? ''),
    job.module ? `\nModule in focus: ${job.module}` : '',
    ...dataSections(job).map(section => '\n' + section),
    '',
    '# Files you may touch',
    files ? `Start with: ${files.join(', ')}.` : 'Choose the files the job needs.',
    'Only shop/*.mjs and test/shop-*.test.mjs may change. shop/SPEC.md is the contract and is read-only.',
    '',
    '# How to work',
    ...kind.guidance.map(line => `- ${line}`),
    '',
    '# Rules',
    ...COMMON_RULES.map(line => `- ${line}`),
    ...(kind.suite ? [`- ${kind.suite}`] : []),
    '',
    '# How your work will be judged',
    'Independent checks run in a fresh sandboxed copy: scope (only allowed files, at most 700 changed lines), no suppressions, no dangerous APIs, and every shop test passes.',
    kind.judged,
    'A strict senior reviewer then reads your patch and the check results.',
    '',
    ...(job.kind === 'bughunt' || job.kind === 'contract' ? [] : ['# If saved code elsewhere is broken', 'If this job cannot be done right because a module outside it breaks its contract, do not work around it. Stop, and add "blockedBy": {"module": "shop/x.mjs", "title": "...", "expected": "...", "actual": "..."} with the exact input. The job pauses, the bug is proved and fixed, and then you continue with your work so far.', '']),
    '# Calling in another agent',
    'You are part of a crew. When you see something in saved code that another agent should look at, ask for it with "handoffs": [{"to": "hunter" or "mutation", "module": "shop/x.mjs", "reason": "..."}]. Use hunter for behaviour that looks wrong, and mutation for tests that would miss a mistake. Ask only with a concrete reason.', '',
    '# When you are done',
    'End your reply with exactly one last line:',
    `RESULT: {"summary": "what you did in one or two plain sentences",${job.kind === 'contract' ? ' "title": "the rule in a few words", "rule": "the rule in one plain sentence", "why": "what went wrong, and what it would have cost the shop",' : ''} "bugs": [{"title": "...", "module": "shop/x.mjs", "expected": "...", "actual": "...", "spec": "the spec sentence"}]}`,
    job.kind === 'bughunt'
      ? '"bugs" lists every bug your failing tests prove, one entry per test. Write each title in plain words. Use [] when you found none.'
      : '"bugs" lists real deviations from shop/SPEC.md you noticed in code OUTSIDE this job. Use [] when there are none. Do not put your own job\'s work in it.'
  ]
  if (feedback) {
    lines.push('', '# Feedback from the previous round', 'Your previous attempt was not accepted. Your files are still in your working directory: continue from there and fix exactly this.', feedback)
  }
  return lines.filter(line => line !== null).join('\n')
}

/**
 * The reviewer prompt: strict but fair, read-only.
 * @param {{ job: any, patch: string, check: any }} input
 */
export function buildReviewPrompt({ job, patch, check }) {
  const removed = Number(check?.removedTestLines) || 0
  const hunter = job.kind === 'bughunt'
  const lines = [
    'You are a strict but fair senior reviewer. Your working directory is your own copy of the project with the change applied. You cannot edit files, but you can read everything and run node.',
    'Do not trust the summary or the tests. Try to break the change: for the claims that matter most, run small experiments with `node --input-type=module -e "..."` on inputs the tests do not cover (limits, zero, repeated items, wrong order, very large values, rounding, inputs that must not be mutated). Five to ten well-chosen inputs are enough. Keep every shell command simple: one plain command, without pipes into node, $(...), backticks or eval.',
    '',
    `# The job (${job.kind}): ${job.title ?? job.id}`,
    String(job.goal ?? ''),
    ...(Array.isArray(job.criteria) && job.criteria.length ? ['Criteria:', listLines(job.criteria)] : []),
    ...dataSections({ ...job, criteria: [] }),
    '',
    '# Independent check results (already passed)',
    `Stage reached: ${check?.stage ?? 'unknown'}. Proof: ${check?.proof || 'none'}.`,
    clip(check?.output ?? '', 3000),
    ...(removed > 0 ? ['', `NOTE: this patch removes ${removed} existing test line(s). Make sure each removal is justified by the job.`] : []),
    '',
    '# The patch',
    patch.length > PATCH_LIMIT ? patch.slice(0, PATCH_LIMIT) + '\n[patch truncated]' : patch,
    '',
    '# How to judge',
    'Request changes ONLY for a concrete defect you can point at: wrong behaviour against shop/SPEC.md or the criteria, a hidden regression, or a meaningless test (one that cannot fail, or asserts nothing real).',
    'When you request changes, give the exact input, what the contract says should happen, and what really happens.',
    'Style opinions and theoretical risks are not defects: put them in the notes and approve.',
    ...(job.kind === 'contract' ? ['For a contract, request changes if the rule goes beyond shop/SPEC.md, only covers the single reported case, or is unclear to a person who must approve it.'] : []),
    ...(hunter ? ['For a bug hunt, confirm that the spec sentence quoted in each test really supports that failing test. If a test demands behaviour the spec does not state, request changes and name the test.'] : []),
    '',
    '# What happens to a problem you find',
    'Decide where it belongs:',
    '- It is in this patch: request changes. The same agent fixes it.',
    '- It is in SAVED code outside this patch, and this change cannot be right until that is fixed: request changes and add "blockedBy": {"module": "shop/x.mjs", "title": "...", "expected": "...", "actual": "..."} with the exact input. This job pauses until that bug is proved and fixed.',
    '- It is in saved code but does not affect this change, or the mistake you found here probably exists in other modules too: add "handoffs": [{"to": "hunter", "module": "shop/x.mjs", "reason": "..."}]. For tests that would miss a mistake, use "to": "mutation".',
    '',
    'End with exactly one last line:',
    'RESULT: {"verdict": "approve" or "request_changes", "risk": "low" or "medium" or "high", "notes": "short and concrete, including what you tried"}'
  ]
  return lines.join('\n')
}

// ---------- state passed between steps ----------

function initialState() {
  return { round: 0, accepted: false, clean: false, summary: '', bugs: [], check: null, review: null, workError: '', patchSha: '', failures: [], draft: null, handoffs: [], blocked: null }
}

const finished = state => state.accepted || state.clean || state.blocked

function cleanBugs(bugs) {
  if (!Array.isArray(bugs)) return []
  return bugs
    .filter(bug => bug && typeof bug === 'object' && typeof bug.title === 'string' && bug.title.trim())
    .map(bug => ({
      title: clip(bug.title, 200), module: clip(bug.module ?? '', 120), expected: clip(bug.expected ?? '', 400),
      actual: clip(bug.actual ?? '', 400), spec: clip(bug.spec ?? '', 400)
    }))
}

const HELPERS = new Set(['hunter', 'mutation'])

// Requests to other agents: who should look at which saved module, and why.
function cleanHandoffs(list, from) {
  return (Array.isArray(list) ? list : []).filter(item => HELPERS.has(item?.to) && SHOP_MODULE.test(item?.module ?? '') && typeof item.reason === 'string' && item.reason.trim())
    .slice(0, 3).map(item => ({ to: item.to, from, module: item.module, reason: clip(item.reason.trim(), 300) }))
}

function mergeHandoffs(known, more) {
  return [...known, ...more.filter(item => !known.some(old => old.to === item.to && old.module === item.module))].slice(0, MAX_BUGS)
}

// "This cannot work because saved code elsewhere is wrong." Only for code outside the job, and only with evidence.
function cleanBlock(value, from, job, files) {
  if (['bughunt', 'contract'].includes(job.kind) || !SHOP_MODULE.test(value?.module ?? '')) return null
  if (value.module === job.module || files.some(file => file.path === value.module)) return null
  const [bug] = cleanBugs([value])
  return bug?.expected && bug.actual ? { ...bug, by: from } : null
}

function mergeBugs(known, more) {
  const out = [...known]
  for (const bug of more) if (!out.some(b => b.title === bug.title && b.module === bug.module)) out.push(bug)
  return out.slice(0, MAX_BUGS)
}

// The exact failure of the last round, which is also the feedback for the next one.
function failureOf(state) {
  if (state.check && !state.check.ok) return `Checks failed at stage "${state.check.stage}":\n${clip(state.check.output, 3000)}`
  if (state.review?.verdict === 'request_changes') return `The reviewer requested changes (risk ${state.review.risk}): ${state.review.notes || 'no notes given'}`
  if (state.workError) return `The previous attempt crashed: ${state.workError}`
  return ''
}

function normalizeOutput(out) {
  if (typeof out === 'string') return { text: out, result: parseResult(out) }
  const text = String(out?.text ?? '')
  return { text, result: out?.result ?? parseResult(text) }
}

function reviewFrom(out) {
  const { text, result } = normalizeOutput(out)
  return parseReview(result && typeof result === 'object' && 'verdict' in result ? result : text)
}

const hasKind = error => typeof error?.kind === 'string' && error.kind !== ''

function readCheckpoint(dir) {
  const file = join(dir, 'omega.json')
  if (!existsSync(file)) return { state: 'none' }
  try {
    const checkpoint = JSON.parse(readFileSync(file, 'utf8'))
    if (!CHECKPOINT_PHASES.has(checkpoint?.phase) || !checkpoint.state?.input) return { state: 'invalid' }
    return { state: 'valid', checkpoint }
  } catch {
    return { state: 'invalid' }
  }
}

function resetCheckpoint(dir) {
  rmSync(join(dir, 'omega.json'), { force: true })
  rmSync(join(dir, 'tools.jsonl'), { force: true })
}

/**
 * Run one job through up to three rounds of work, independent checks and review.
 * @param {{ job: any, dir: string, from: string, modulesDir?: string, workers: { work: Function, review: Function, verify: Function }, log?: Function, startPatch?: string }} input
 */
export async function runJob({ job, dir, from, modulesDir, workers, log = () => {}, startPatch = '' }) {
  mkdirSync(dir, { recursive: true })
  const ws = join(dir, 'ws')
  const scratch = join(dir, 'scratch')
  const identity = {
    jobId: String(job.id), kind: job.kind,
    fingerprint: sha(JSON.stringify([job.title, job.goal, job.files, job.criteria, job.data, job.module, job.attempt]))
  }

  let found = readCheckpoint(dir)
  if (found.state === 'valid' && JSON.stringify(found.checkpoint.state.input) !== JSON.stringify(identity)) {
    log('omega', 'checkpoint_reset', { job, reason: 'The job changed since its checkpoint' })
    found = { state: 'none' }
    rmSync(ws, { recursive: true, force: true })
  }
  if (found.state !== 'valid') resetCheckpoint(dir)
  if (!existsSync(join(ws, '.git'))) await openWorkspace()

  // A job that was paused picks up its earlier work, unless the code has changed too much for that.
  async function openWorkspace() {
    if (startPatch) {
      try { return await applyToCopy({ from, to: ws, patch: startPatch, modulesDir }) } catch { log('job', 'fresh_start', { job, reason: 'The earlier work no longer fits' }) }
    }
    return createWorkspace({ from, to: ws, modulesDir })
  }

  /** @type {any} */
  let state
  if (found.state === 'valid' && found.checkpoint.phase === 'finished') {
    state = parseContent(found.checkpoint.state.nodes.review3.content)
  } else {
    state = await runWorkflow()
  }
  return assemble(state)

  async function runWorkflow() {
    const providers = new ProviderRegistry()
    const tools = new ToolRegistry()
    const agents = []
    /** @type {any} */
    let workerError = null

    function addAgent(id, run, input) {
      const model = 'tirion-' + id
      providers.register({
        id: model,
        supports: ['text'],
        async generate(request) {
          const message = request.messages.findLast(m => m.role === 'user').content
          log(id, 'started', { job })
          try {
            return { content: JSON.stringify(await run(message)) }
          } catch (error) {
            workerError = error
            throw error
          }
        }
      })
      const spec = { id, name: id, instructions: `Run ${id} of the job`, model, tools: [] }
      agents.push(spec)
      return agentStep(id, spec, { input })
    }

    // Tool steps never throw: Omega refuses to rerun a durable tool step that threw.
    function addCheck(id, run, fromNode) {
      tools.register(tool({
        name: id,
        description: 'Check the workspace independently',
        inputSchema: { state: 'string' },
        async execute({ state: content }) {
          let next
          try {
            next = await run(parseContent(content))
          } catch (error) {
            next = { ...parseContent(content), check: { ok: false, stage: 'verify', output: clip(String(error?.message ?? error), 3000), proof: '' } }
          }
          log(id, next.check?.ok ? 'passed' : 'failed', { job, stage: next.check?.stage })
          return JSON.stringify(next)
        }
      }))
      return toolStep(id, id, { arguments: { state: `{{nodes.${fromNode}.content}}` } })
    }

    const steps = [inputStep()]
    for (const round of ROUNDS) {
      const previous = round > 1 ? `review${round - 1}` : null
      steps.push(
        addAgent(`work${round}`, message => doWork(round, previous ? parseContent(message) : initialState()), previous ? `{{nodes.${previous}.content}}` : '{{input.jobId}}'),
        addCheck(`check${round}`, doCheck, `work${round}`),
        addAgent(`review${round}`, message => doReview(round, parseContent(message)), `{{nodes.check${round}.content}}`)
      )
    }
    steps.push(outputStep('final', { inputFrom: `nodes.review${ROUNDS.length}.content` }))

    async function doWork(round, state) {
      if (finished(state)) return state
      const feedback = round > 1 ? failureOf(state) : ''
      const next = { ...state, round, check: null, review: null, workError: '', failures: feedback ? [...state.failures, clip(feedback, 600)] : state.failures }
      try {
        const { text, result } = normalizeOutput(await workers.work(buildWorkPrompt(job, feedback), ws))
        next.summary = clip(result?.summary ?? text.trim().split('\n').at(-1) ?? '', 600)
        next.bugs = job.kind === 'bughunt' ? cleanBugs(result?.bugs) : mergeBugs(state.bugs, cleanBugs(result?.bugs))
        next.handoffs = mergeHandoffs(state.handoffs, cleanHandoffs(result?.handoffs, job.agent))
        next.blocked = cleanBlock(result?.blockedBy, job.agent, job, (await readPatch(ws)).files)
        if (job.kind === 'contract') next.draft = { title: clip(result?.title ?? '', 120), rule: clip(result?.rule ?? '', 400), why: clip(result?.why ?? '', 400) }
      } catch (error) {
        if (hasKind(error)) throw error
        next.workError = clip(String(error?.message ?? error), 600)
      }
      return next
    }

    async function doCheck(state) {
      if (finished(state)) return state
      const { patch, files } = await readPatch(ws)
      if (job.kind === 'bughunt' && !patch.trim() && !state.workError) {
        return { ...state, clean: true, check: { ok: true, stage: 'proof', output: 'No changes', proof: 'No bug found' }, patchSha: sha('') }
      }
      if (!patch.trim() && state.workError) {
        return { ...state, check: { ok: false, stage: 'work', output: state.workError, proof: '' } }
      }
      const result = await workers.verify({ job, from, patch, files, modulesDir, scratch })
      const check = {
        ok: Boolean(result?.ok), stage: String(result?.stage ?? 'verify'), output: clip(result?.output, 3000), proof: String(result?.proof ?? ''),
        removedTestLines: Number(result?.removedTestLines) || 0
      }
      return { ...state, check, patchSha: sha(patch) }
    }

    async function doReview(round, state) {
      if (finished(state) || !state.check?.ok) return state
      const { patch, files } = await readPatch(ws)
      let review
      let more = null
      try {
        // The Reviewer experiments in its own copy, so nothing it does can reach the change under review.
        const copy = join(dir, 'review')
        await applyToCopy({ from, to: copy, patch, modulesDir })
        const reply = await workers.review(buildReviewPrompt({ job, patch, check: state.check }), copy)
        review = reviewFrom(reply)
        more = normalizeOutput(reply).result
        rmSync(copy, { recursive: true, force: true })
      } catch (error) {
        if (hasKind(error)) throw error
        review = { verdict: 'request_changes', risk: 'high', notes: 'Reviewer failed: ' + clip(String(error?.message ?? error), 300) }
      }
      log('review', review.verdict, { job, round, risk: review.risk })
      const accepted = review.verdict === 'approve'
      return { ...state, review, accepted, handoffs: mergeHandoffs(state.handoffs, cleanHandoffs(more?.handoffs, 'reviewer')), blocked: accepted ? null : cleanBlock(more?.blockedBy, 'reviewer', job, files) }
    }

    const { workflow } = defineWorkflow({ id: 'crew-job-' + identity.jobId, name: 'Crew job', steps })
    const cpFile = join(dir, 'omega.json')
    const makeRunner = () => new AgentWorkflowRunner({
      agents,
      runtime: new OmegaRuntime({ providers, tools }),
      durability: 'sync',
      journal: { store: new FileOmegaDurableTaskJournalStore(join(dir, 'tools.jsonl')), runId: 'job-' + identity.jobId },
      onCheckpoint(cp) {
        if (cp.phase === 'failed') return
        writeAtomic(cpFile, JSON.stringify(cp))
        log('omega', cp.phase, { next: cp.nextNodeIds, step: cp.superstep, job })
      }
    })
    const execute = () => {
      const resumeFrom = readCheckpoint(dir)
      if (resumeFrom.state !== 'valid') return makeRunner().run(workflow, { input: identity })
      log('omega', 'resume', { next: resumeFrom.checkpoint.nextNodeIds, job })
      return makeRunner().resume(workflow, { input: identity }, { checkpoint: resumeFrom.checkpoint })
    }

    let run = await execute()
    const failure = () => JSON.stringify(run.steps.at(-1)?.error ?? 'unknown')
    if (run.status !== 'succeeded' && !workerError && /indeterminate|will not execute it again/.test(failure())) {
      // Checks are idempotent (they use fresh copies), so dropping the tool journal and resuming is safe.
      rmSync(join(dir, 'tools.jsonl'), { force: true })
      log('omega', 'journal_reset', { job })
      run = await execute()
    }
    if (run.status !== 'succeeded') {
      if (workerError) throw workerError
      throw new Error('Omega job failed: ' + failure())
    }
    return parseContent(run.output)
  }

  async function assemble(state) {
    // Always read the patch again: it is what the workspace holds after the last accepted check.
    const { patch, files } = await readPatch(ws)
    const base = { patch, files, proof: state.check?.proof ?? '', summary: state.summary, review: state.review, rounds: state.round, bugs: state.bugs ?? [], failures: state.failures ?? [], draft: state.draft ?? null, handoffs: state.handoffs ?? [], blocked: state.blocked ?? null }
    if (state.blocked) return { status: 'blocked', ...base, reason: `Paused: ${state.blocked.title} in ${state.blocked.module} has to be fixed first` }
    if (state.clean) return { status: 'clean', ...base, patch: '', files: [], reason: '' }
    if (state.accepted && sha(patch) === state.patchSha) return { status: 'accepted', ...base, reason: '' }
    if (state.accepted) return { status: 'held', ...base, reason: 'The workspace changed after the last accepted check' }
    return { status: 'held', ...base, reason: failureOf(state) || 'The job was not accepted after three rounds' }
  }
}
