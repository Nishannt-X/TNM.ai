// One job as a package that travels through the crew's rooms.
//
//   make room    Builder, Sonar Fixer or Mutation Hunter does the job. When the tests around new code turn out weak, the
//                package goes across the room to Mutation Hunter before it leaves.
//   check room   Sentinel runs every test, Bug Hunter tries to break it, and Reviewer rules on what was reported.
//   repair       A real bug goes to Fixer, who must add a test that fails on the code from before the fix.
//
// Many packages can be on the way at once. Each agent handles one at a time, so a package may wait in line for the next one.
//
// The route is not planned in advance. After each stop, route() looks at what just happened and picks the next one.
// Every stop is a step of one durable Omega workflow, so a crash continues at the stop where it happened.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  AgentWorkflowRunner, FileOmegaDurableTaskJournalStore, OmegaRuntime, ProviderRegistry, ToolRegistry, agentStep, defineWorkflow, inputStep, outputStep
} from '@future-agi/omega-core'
import { buildWorkPrompt } from './job.mjs'
import { parseResult } from './worker.mjs'
import { applyToCopy, createWorkspace, readPatch } from './workspace.mjs'

export const MAX_STOPS = 20
const MAX_TRIES = 3
const WEAK_SCORE = 0.9
const PATCH_LIMIT = 60000
const MODULE = /^shop\/[\w-]+\.mjs$/
const STATION = { make: null, strengthen: 'mutation', check: 'sentinel', hunt: 'hunter', judge: 'reviewer', fix: 'fixer' }
const FIRST = { bugfix: 'fix' }
const WHOLE = new Set(['after_superstep', 'finished'])

const sha = text => createHash('sha256').update(String(text)).digest('hex').slice(0, 16)
const clip = (text, max) => String(text ?? '').slice(0, max)
const oneLine = (text, max = 300) => clip(String(text ?? '').replace(/\s+/g, ' ').trim(), max)

export function startState(job) {
  return {
    at: FIRST[job.kind] ?? 'make', back: FIRST[job.kind] === 'fix' ? 'fix' : 'make', end: null, reason: '', summary: '', feedback: '', proof: '', tries: { make: 0, fix: 0 },
    claims: [], bugs: job.kind === 'bugfix' ? job.data?.bugs ?? [] : [], noticed: [], elsewhere: [], draft: null, weak: null, strengthened: false, hunted: false, rejudged: false, extraKilled: 0, review: null, failures: [], trail: [], shaOk: ''
  }
}

const stop = (state, end, reason = '') => ({ ...state, end, reason })
const goTo = (state, at, feedback = '') => ({ ...state, at, feedback })

// Sends the package back to whoever changed it last, with the exact reason, until the tries are used up.
function sendBack(state, reason) {
  const failures = [...state.failures, clip(reason, 600)]
  if (state.tries[state.back] >= MAX_TRIES) return stop({ ...state, failures }, 'held', reason)
  return goTo({ ...state, failures }, state.back, reason)
}

// A rule is one test file and nothing else, so what its author notices becomes a job of its own.
const needsHunt = (job, state) => !state.hunted && job.kind !== 'contract'

/**
 * The next stop, given what just happened at the current one. Pure, so every turn of the road is tested.
 * @param {any} job @param {any} state @param {any} seen
 */
export function route(job, state, seen) {
  if (state.at === 'make' || state.at === 'fix') return goTo({ ...state, back: state.at }, 'check')
  if (state.at === 'strengthen') return goTo({ ...state, strengthened: true }, 'check')
  if (state.at === 'check') {
    if (!seen.ok) return sendBack(state, `Checks failed at "${seen.stage}":\n${seen.output}`)
    const next = { ...state, proof: seen.proof || state.proof, extraKilled: state.extraKilled + (seen.extraKilled ?? 0) }
    if (seen.weak && !next.strengthened) return goTo({ ...next, weak: seen.weak }, 'strengthen')
    return goTo(next, needsHunt(job, next) ? 'hunt' : 'judge')
  }
  if (state.at === 'hunt') {
    const next = { ...state, hunted: true, claims: seen.bugs }
    return goTo(next, 'judge')
  }
  // Reviewer has ruled. An answer nobody can read is asked for once more; it is not the maker's fault.
  if (seen.unread && !state.rejudged) return { ...state, rejudged: true }
  // A real bug in a module this package does not work on becomes a repair of its own. Otherwise every package that meets
  // the same bug would fix it again, each in its own way.
  const mine = seen.real.filter(bug => !seen.scope || seen.scope.includes(bug.module))
  const elsewhere = [...state.elsewhere, ...seen.real.filter(bug => !mine.includes(bug))]
  if (mine.length) {
    const reason = mine.map(bug => `${bug.title}. Expected ${bug.expected}, got ${bug.actual}.`).join('\n')
    const next = { ...state, claims: [], elsewhere, bugs: [...state.bugs, ...mine.filter(bug => !state.bugs.some(old => old.title === bug.title))], back: 'fix', failures: [...state.failures, clip(reason, 600)] }
    return next.tries.fix >= MAX_TRIES ? stop(next, 'held', reason) : goTo(next, 'fix', reason)
  }
  const next = { ...state, claims: [], elsewhere }
  if (seen.verdict === 'approve') return stop(next, 'accepted')
  return sendBack(next, `The reviewer asked for changes: ${seen.notes || 'no notes given'}`)
}

// ---------- prompts for the check room ----------

function material(job, patch, modules) {
  return [
    `# The job (${job.kind}): ${job.title}`, String(job.goal ?? ''),
    ...(job.criteria?.length ? ['Acceptance criteria:', ...job.criteria.map(line => '- ' + line)] : []),
    ...(job.data?.contracts?.length ? ['Rules a person approved, which must hold:', ...job.data.contracts.map(line => '- ' + line)] : []),
    `Modules to look at: ${modules.join(', ') || 'none'}`,
    '', '# The change', patch.trim() ? clip(patch, PATCH_LIMIT) : 'Nothing was changed. This is a check-up of code that is already saved.'
  ]
}

const SHELL = 'You cannot edit files. Run experiments with one plain `node --input-type=module -e "..."` command at a time, without pipes into node, $(...), backticks or eval.'

export function buildHuntPrompt({ job, patch, modules, noticed = [] }) {
  return [
    'You are Bug Hunter, in the check room of a coding crew. Your working directory is your own copy of a small shop backend with the change already in it. All its tests pass, so look for what they miss.',
    SHELL, '',
    ...material(job, patch, modules), '',
    '# What to do',
    '- shop/SPEC.md, plus the acceptance criteria above, are the contract. Read it and the modules listed.',
    '- Check the WHOLE of each listed module, not only the changed lines. Older bugs in it count too.',
    '- Try the inputs where mistakes hide: exact limits and one either side, zero, repeated items, wrong order, very large values, halves of a cent, inputs that must not be changed.',
    '- Report only what you saw happen. Give the exact input, what the contract says, and what the code did. A style opinion is not a bug. Finding nothing is a good result.',
    ...(noticed.length ? ['', 'Teammates suspect these, so settle them first:', ...noticed.map(bug => '- ' + JSON.stringify(bug))] : []),
    '', 'End with exactly one last line:',
    'RESULT: {"tried": "what you tried, in one or two sentences", "bugs": [{"title": "plain words", "module": "shop/x.mjs", "expected": "...", "actual": "...", "spec": "the sentence of the contract", "input": "exact input"}]}'
  ].join('\n')
}

export function buildJudgePrompt({ job, patch, modules, claims, bugs, proof }) {
  return [
    'You are Reviewer, the last person in the check room of a coding crew. Your working directory is your own copy with the change in it. Be strict and fair.',
    SHELL, '',
    ...material(job, patch, modules), '', `Checks passed. Proof: ${proof || 'the suite passes'}.`, '',
    ...(claims.length ? ['# Bug Hunter reports', ...claims.map((bug, i) => `${i + 1}. ${JSON.stringify(bug)}`), '', 'Run each reported input yourself. A bug is real only if the contract clearly demands the expected result and the code really does something else. Put the numbers of the real ones in "real".']
      : bugs.length ? ['# Bugs that were just fixed', ...bugs.map(bug => '- ' + JSON.stringify(bug)), '', 'Run the original inputs and a few like them. If one is still wrong, list it in "stillWrong".']
        : ['Bug Hunter found nothing.']),
    '', '# Then judge the change itself',
    `Judge only what this change is about. A bug in another module than ${modules.join(', ') || 'these'} gets its own repair, so it is no reason to refuse this change.`,
    'Ask for changes only for a concrete defect: a criterion that is not met, a test that cannot fail, or behaviour that got worse. Give the exact input or line. Opinions go in the notes, with approve.',
    ...(job.kind === 'contract' ? ['This is a rule that a person will be asked to approve. Ask for changes if it goes beyond shop/SPEC.md, only covers the single reported case, or is hard to understand.'] : []),
    '', 'End with exactly one last line:',
    'RESULT: {"verdict": "approve" or "request_changes", "real": [1], "stillWrong": [{"title": "...", "module": "shop/x.mjs", "expected": "...", "actual": "..."}], "risk": "low" or "medium" or "high", "notes": "short, with what you tried"}'
  ].join('\n')
}

export function cleanBugs(list) {
  return (Array.isArray(list) ? list : []).filter(bug => typeof bug?.title === 'string' && bug.title.trim() && MODULE.test(bug.module ?? '') && bug.expected && bug.actual)
    .slice(0, 5).map(bug => ({ title: oneLine(bug.title, 200), module: bug.module, expected: oneLine(bug.expected, 400), actual: oneLine(bug.actual, 400), spec: oneLine(bug.spec, 400), input: oneLine(bug.input, 400) }))
}

// ---------- the walk ----------

const hasKind = error => typeof error?.kind === 'string' && error.kind !== ''

// The normalized text of a JSON file, or null when it is missing or was cut off by a crash.
function readJson(file) {
  try { return JSON.stringify(JSON.parse(readFileSync(file, 'utf8'))) } catch { return null }
}

// A copy of shop/ from before a visit. It is made once and survives a crash, so a half-finished edit never counts as the original.
function keepShop(ws, to) {
  if (existsSync(to)) return
  rmSync(to + '.tmp', { recursive: true, force: true })
  cpSync(join(ws, 'shop'), join(to + '.tmp', 'shop'), { recursive: true })
  renameSync(to + '.tmp', to)
}

function restoreShop(ws, from) {
  rmSync(join(ws, 'shop'), { recursive: true, force: true })
  cpSync(join(from, 'shop'), join(ws, 'shop'), { recursive: true })
}

/**
 * Carry one job through the rooms until it is accepted, held or found clean.
 * @param {{ job: any, dir: string, from: string, modulesDir?: string, workers: any, log?: Function }} input
 *   workers: enter(agent) waits in line and returns how to leave, work(agent, prompt, cwd), probe(agent, prompt, cwd), verify(input), weakness({ dir, modules, ids }), regression({ dir, before, tests })
 */
export async function runPackage({ job, dir, from, modulesDir, workers, log = () => {} }) {
  mkdirSync(dir, { recursive: true })
  const ws = join(dir, 'ws')
  const unfixed = join(dir, 'unfixed')
  const file = join(dir, 'omega.json')
  const identity = { jobId: String(job.id), kind: job.kind, fingerprint: sha(JSON.stringify([job.title, job.goal, job.criteria, job.data, job.attempt])) }
  // A different job in the same place starts clean. The same job keeps its workspace, even if it stopped at its first stop.
  if (readJson(join(dir, 'package.json')) !== JSON.stringify(identity)) {
    for (const name of ['omega.json', 'tools.jsonl', 'ws', 'unfixed', 'untested']) rmSync(join(dir, name), { recursive: true, force: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify(identity))
  }
  const checkpoint = readJson(file)
  const saved = checkpoint ? JSON.parse(checkpoint) : null
  if (!existsSync(join(ws, '.git'))) await createWorkspace({ from, to: ws, modulesDir })

  const changed = async (noticed = []) => {
    const { patch, files } = await readPatch(ws)
    const touched = files.map(f => f.path).filter(path => MODULE.test(path))
    const about = [job.module, ...noticed.map(bug => bug.module), ...touched].filter(path => MODULE.test(path ?? '') && existsSync(join(ws, path)))
    return { patch, files, modules: [...new Set(about)] }
  }

  async function probe(agent, prompt) {
    const copy = join(dir, 'probe')
    const { patch } = await readPatch(ws)
    await applyToCopy({ from, to: copy, patch, modulesDir })
    try {
      const reply = await workers.probe(agent, prompt, copy)
      return reply?.result ?? parseResult(String(reply?.text ?? reply ?? '')) ?? null
    } finally { rmSync(copy, { recursive: true, force: true }) }
  }

  const stations = {
    async make(state) {
      const reply = await workers.work(job.agent, buildWorkPrompt(job, state.feedback), ws)
      const { summary, title, rule, why, bugs } = reply?.result ?? {}
      return { summary: oneLine(summary || state.summary, 600), noticed: cleanBugs(bugs), draft: job.kind === 'contract' ? { title: oneLine(title, 120), rule: oneLine(rule, 400), why: oneLine(why, 400) } : null }
    },
    async strengthen(state) {
      const untested = join(dir, 'untested')
      keepShop(ws, untested)
      const { module, survivors } = state.weak
      const reply = await workers.work('mutation', buildWorkPrompt({
        ...job, kind: 'tests', agent: 'mutation', title: `Strengthen the tests of ${module}`, module, files: [module], criteria: [],
        goal: `A teammate just changed ${module} for "${job.title}". The tests miss ${survivors.length} planted bugs in it. Write tests that catch them. Do not touch shop code.`,
        data: { survivors, contracts: job.data?.contracts }
      }), ws)
      // This visit is about tests only, so shop code always leaves as it came.
      restoreShop(ws, untested)
      return { note: oneLine(reply?.result?.summary), noticed: cleanBugs(reply?.result?.bugs) }
    },
    async check(state) {
      const { patch, files, modules } = await changed()
      const kind = state.bugs.length && job.kind !== 'feature' ? 'bugfix' : job.kind
      const seen = await workers.verify({ job: { ...job, kind, files: [] }, from, patch, files, modulesDir, scratch: join(dir, 'scratch') })
      if (!seen.ok) return seen
      if (state.back === 'fix' && !job.data?.testFile) {
        const proof = await workers.regression({ dir: ws, before: unfixed, tests: files.map(f => f.path).filter(path => path.startsWith('test/')) })
        if (!proof.ok) return { ...proof, stage: 'regression test' }
        seen.proof = `${proof.proof}. ${seen.proof}`
      }
      const extraKilled = state.strengthened && state.weak && !state.extraKilled ? (await workers.weakness({ dir: ws, modules: [state.weak.module], ids: state.weak.survivors.map(s => s.id) }))?.killed ?? 0 : 0
      const weak = !state.strengthened && ['feature', 'sonar'].includes(job.kind) ? await workers.weakness({ dir: ws, modules }) : null
      return { ...seen, extraKilled, weak: weak && weak.score < WEAK_SCORE && weak.survivors.length > 1 ? { module: weak.module, survivors: weak.survivors } : null, patchSha: sha(patch) }
    },
    async hunt(state) {
      const noticed = [...(job.data?.suspicion ? [job.data.suspicion] : []), ...state.noticed]
      const { patch, modules } = await changed(noticed)
      const result = await probe('hunter', buildHuntPrompt({ job, patch, modules, noticed }))
      return { bugs: cleanBugs(result?.bugs), note: oneLine(result?.tried || (result ? '' : 'No readable answer')), unread: !result, modules }
    },
    async judge(state) {
      const { patch, modules } = await changed()
      const result = await probe('reviewer', buildJudgePrompt({ job, patch, modules, claims: state.claims, bugs: state.bugs, proof: state.proof }))
      const picked = Array.isArray(result?.real) ? state.claims.filter((_, i) => result.real.includes(i + 1)) : []
      const real = [...picked, ...(state.bugs.length ? cleanBugs(result?.stillWrong) : [])]
      return { real, scope: modules, unread: !result, verdict: result?.verdict === 'approve' ? 'approve' : 'request_changes', risk: ['low', 'medium', 'high'].includes(result?.risk) ? result.risk : 'high', notes: oneLine(result?.notes || (result ? '' : 'The review could not be read'), 500), patchSha: sha(patch) }
    },
    async fix(state) {
      keepShop(ws, unfixed)
      const reply = await workers.work('fixer', buildWorkPrompt({
        ...job, kind: 'bugfix', agent: 'fixer', title: `Fix: ${state.bugs[0]?.title ?? job.title}`, criteria: [],
        goal: 'The check room confirmed the bugs below. Fix their cause, and add at least one new test per bug that fails without your fix. Do not change what the job itself was meant to do.',
        data: { bugs: state.bugs, contracts: job.data?.contracts, lessons: job.data?.lessons }
      }, state.feedback), ws)
      return { note: oneLine(reply?.result?.summary) }
    }
  }

  const outcomeOf = (at, seen) => at === 'check' ? (seen.ok ? 'passed' : 'failed') : at === 'hunt' ? (seen.unread ? 'unread' : seen.bugs.length ? 'found' : 'nothing')
    : at === 'judge' ? (seen.unread ? 'unread' : seen.real.length ? 'confirmed' : seen.verdict === 'approve' ? 'approved' : 'sent_back') : 'done'

  async function visit(state) {
    if (state.end) return state
    const { at } = state
    const agent = STATION[at] ?? job.agent
    const counted = at in state.tries ? { ...state, tries: { ...state.tries, [at]: state.tries[at] + 1 } } : state
    const leave = await workers.enter?.(agent)
    log(agent, at, { round: counted.tries[at] ?? null })
    let seen
    try {
      seen = await stations[at](counted)
    } catch (error) {
      if (hasKind(error)) throw error
      seen = at === 'check' ? { ok: false, stage: 'check', output: oneLine(error?.message ?? error) } : at === 'hunt' ? { bugs: [], unread: true, note: 'The hunt crashed' } : at === 'judge' ? { real: [], unread: true, verdict: 'request_changes', risk: 'high', notes: 'The review crashed' } : { note: oneLine(error?.message ?? error) }
    } finally { leave?.() }
    const outcome = outcomeOf(at, seen)
    const note = oneLine(at === 'check' ? (seen.ok ? seen.proof : seen.output) : at === 'hunt' ? seen.bugs.map(bug => bug.title).join('; ') || seen.note : at === 'judge' ? seen.real.map(bug => bug.title).join('; ') || seen.notes : seen.summary || seen.note, 240)
    log(agent, at + '_done', { outcome, note, count: seen.bugs?.length ?? seen.real?.length ?? null, risk: seen.risk ?? null })
    const next = route(job, {
      ...counted, summary: at === 'make' ? seen.summary ?? counted.summary : counted.summary, draft: (at === 'make' && seen.draft) || counted.draft,
      noticed: [...counted.noticed, ...(seen.noticed ?? [])].slice(0, 5), checked: at === 'hunt' && !seen.unread ? seen.modules : counted.checked, review: at === 'judge' ? { verdict: seen.verdict, risk: seen.risk, notes: seen.notes } : counted.review
    }, seen)
    return { ...next, shaOk: at === 'judge' ? seen.patchSha : next.shaOk, trail: [...state.trail, { agent, at, outcome, note }] }
  }

  async function walk() {
    const providers = new ProviderRegistry()
    const agents = []
    let workerError = null
    let settled = false // The stops after the end do nothing, so they are not counted.
    const steps = [inputStep()]
    for (let i = 1; i <= MAX_STOPS; i++) {
      const id = 'stop' + i
      providers.register({
        id: 'crew-' + id, supports: ['text'],
        async generate(request) {
          const message = request.messages.findLast(m => m.role === 'user').content
          try {
            const next = await visit(i === 1 ? startState(job) : JSON.parse(String(message)))
            settled = Boolean(next.end) && next.trail.length < i
            return { content: JSON.stringify(next) }
          } catch (error) { workerError = error; throw error }
        }
      })
      const spec = { id, name: id, instructions: 'Take the package to its next stop', model: 'crew-' + id, tools: [] }
      agents.push(spec)
      steps.push(agentStep(id, spec, { input: i === 1 ? '{{input.jobId}}' : `{{nodes.stop${i - 1}.content}}` }))
    }
    steps.push(outputStep('final', { inputFrom: `nodes.stop${MAX_STOPS}.content` }))
    const { workflow } = defineWorkflow({ id: 'crew-package-' + identity.jobId, name: 'Crew package', steps })
    const runner = new AgentWorkflowRunner({
      agents, runtime: new OmegaRuntime({ providers, tools: new ToolRegistry() }), durability: 'sync',
      journal: { store: new FileOmegaDurableTaskJournalStore(join(dir, 'tools.jsonl')), runId: 'package-' + identity.jobId },
      onCheckpoint(cp) {
        if (!WHOLE.has(cp.phase)) return
        writeFileSync(file + '.tmp', JSON.stringify(cp), { mode: 0o600 })
        renameSync(file + '.tmp', file)
        if (!settled) log('omega', cp.phase)
      }
    })
    if (saved) log('omega', 'resume')
    const run = saved ? await runner.resume(workflow, { input: identity }, { checkpoint: saved }) : await runner.run(workflow, { input: identity })
    if (run.status !== 'succeeded') throw workerError ?? new Error('Omega package failed: ' + JSON.stringify(run.steps.at(-1)?.error ?? 'unknown'))
    return typeof run.output === 'string' ? JSON.parse(run.output) : run.output
  }

  const state = saved?.phase === 'finished' ? JSON.parse(saved.state.nodes['stop' + MAX_STOPS].content) : await walk()
  const { patch, files } = await readPatch(ws)
  const accepted = state.end === 'accepted' && Boolean(patch.trim()) && sha(patch) === state.shaOk
  // Everything was covered already and nobody could break it.
  const clean = state.end === 'accepted' && job.kind === 'tests' && !patch.trim()
  const status = accepted ? 'accepted' : clean ? 'clean' : 'held'
  return {
    status, patch: status === 'accepted' ? patch : '', files: status === 'clean' ? [] : files, proof: state.proof, summary: state.summary || state.trail.findLast(t => ['fix', 'hunt'].includes(t.at))?.note || '', review: state.review,
    rounds: state.tries.make + state.tries.fix, bugs: state.bugs, elsewhere: state.elsewhere ?? [], noticed: state.hunted ? [] : state.noticed, checked: state.checked ?? [], draft: state.draft, failures: state.failures, trail: state.trail, killed: state.extraKilled, unfixedDir: existsSync(unfixed) ? unfixed : null,
    reason: status === 'held' ? state.reason || (state.end ? 'The change was altered after its review' : `Not settled after ${MAX_STOPS} stops`) : ''
  }
}
