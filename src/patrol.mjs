import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  AgentWorkflowRunner, FileOmegaDurableTaskJournalStore, OmegaRuntime, ProviderRegistry,
  ToolRegistry, defineWorkflow, inputStep, outputStep, tool, toolStep
} from '@future-agi/omega-core'
import { save } from './crew.mjs'
import { prove } from './proof.mjs'

const batches = 73
const interval = 5 * 60 * 1000
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function identity(source, candidate) {
  if (typeof source !== 'string' || typeof candidate !== 'string') throw new TypeError('Expected pricing sources')
  return digest(['patrol-v1', source, candidate])
}

// Bind even an unfinished run before Omega can write its first journal entry.
function checkpoint(file, key, initial) {
  function persist(data) {
    save(file, { key, data, checksum: digest([key, data]) })
  }
  if (!existsSync(file)) persist(initial)
  const record = JSON.parse(readFileSync(file, 'utf8'))
  if (record.key !== key || record.checksum !== digest([key, record.data])) {
    throw new Error('Patrol inputs changed or receipt damaged; use a fresh run directory')
  }
  return { data: record.data, persist }
}

export async function auditBatch(dir, source, candidate, index) {
  if (!Number.isInteger(index) || index < 0 || index >= batches) throw new RangeError('Expected slice index 0..72')
  const contract = {
    subtotal: Array.from({ length: 100 }, (_, cent) => (100 * index + cent) / 100),
    member: [false, true], express: [false, true],
    weight: Array.from({ length: 21 }, (_, weight) => weight)
  }
  const key = digest([identity(source, candidate), index, contract])
  mkdirSync(dir, { recursive: true })
  const base = join(dir, `batch-${index}`)
  const receipt = checkpoint(base + '.json', key, null)
  if (receipt.data !== null) return receipt.data

  const tools = new ToolRegistry()
  tools.register(tool({
    name: 'compare', description: 'Compare shipping prices for one dollar of cent subtotals',
    inputSchema: { key: 'string' },
    async execute(args) {
      if (args.key !== key) throw new Error('Unexpected batch input')
      return { key, result: await prove(source, candidate, contract) }
    }
  }))
  const { workflow } = defineWorkflow({
    id: 'patrol', name: 'Shadow pricing audit',
    steps: [inputStep(), toolStep('compare', 'compare', { arguments: { key } }),
      outputStep('final', { inputFrom: 'nodes.compare.content' })]
  })
  const runner = new AgentWorkflowRunner({
    agents: [], runtime: new OmegaRuntime({ providers: new ProviderRegistry(), tools }), durability: 'sync',
    journal: { store: new FileOmegaDurableTaskJournalStore(base + '.jsonl'), runId: key }
  })
  const run = await runner.run(workflow, { input: { key } })
  if (run.status !== 'succeeded') throw new Error('Audit failed: ' + JSON.stringify(run.steps.at(-1)?.error))
  const result = batchResult(run.output, key)
  receipt.persist(result)
  return result
}

function batchResult(output, key) {
  if (output?.key !== key) throw new Error('Unexpected audit output')
  const { ok, checked, witness } = output.result
  if (!(ok === true && checked === 8400 && witness === null) &&
      !(ok === false && Number.isInteger(checked) && checked > 0 && checked <= 8400 && witness?.input)) {
    throw new Error('Invalid audit result')
  }
  return { ok, checked, witness }
}

export async function patrol(dir, source, candidate, log) {
  const key = identity(source, candidate)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'patrol.json')
  const restarting = existsSync(file)
  const started = Date.now()
  const clock = performance.now()
  const { data: state, persist } = checkpoint(file, key, {
    started, updated: started, elapsedMs: 0, activeMs: 0, interruptions: [],
    batches: 0, checked: 0, witness: null, ok: false
  })
  if (state.ok || state.witness) return state

  // Only count time observed by this process. The gap since the last durable
  // update is unknown, even if the restart happened before the next deadline.
  const prior = state.activeMs
  let due = clock
  if (restarting) {
    const gap = { lastUpdate: state.updated, resumed: started }
    state.interruptions.push(gap)
    state.updated = started
    state.elapsedMs = started - state.started
    persist(state)
    log('patrol', 'resume', { ...gap, next: state.batches })
    if (state.batches) due += Math.max(0, interval - Math.max(0, started - state.lastStart))
  }
  while (state.batches < batches) {
    while (performance.now() < due) await sleep(Math.ceil(due - performance.now()))
    const index = state.batches
    state.lastStart = Date.now()
    const result = await auditBatch(dir, source, candidate, index)
    state.batches++
    state.checked += result.checked
    state.witness = result.witness
    state.ok = result.ok && state.batches === batches
    state.updated = Date.now()
    state.elapsedMs = state.updated - state.started
    state.activeMs = prior + Math.floor(performance.now() - clock)
    persist(state)
    log('patrol', result.ok ? 'batch' : 'mismatch', { index, ...result, total: state.checked })
    if (!result.ok) break
    due += interval
    // Don't replay missed slots in a burst after a long stall.
    if (performance.now() >= due) due = performance.now() + interval
  }
  log('patrol', 'summary', state)
  return state
}
