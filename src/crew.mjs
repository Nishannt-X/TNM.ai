import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  AgentWorkflowRunner, FileOmegaDurableTaskJournalStore, OmegaRuntime, ProviderRegistry, ToolRegistry,
  agentStep, defineWorkflow, inputStep, outputStep, tool, toolStep
} from '@future-agi/omega-core'

export function save(file, value) {
  writeFileSync(file + '.tmp', JSON.stringify(value), { mode: 0o600 })
  renameSync(file + '.tmp', file)
}

export async function runCrew(dir, job, workers, log) {
  const file = join(dir, 'omega.json')
  const previous = existsSync(file) && JSON.parse(readFileSync(file, 'utf8'))
  if (previous && JSON.stringify(previous.state.input) !== JSON.stringify(job)) {
    throw new Error('Source, mode or contract changed. Use a fresh run directory.')
  }
  if (previous?.phase === 'finished') return previous.state.nodes.verify.content
  const providers = new ProviderRegistry()
  const tools = new ToolRegistry()
  const agents = []
  function agent(id, instructions, work, input) {
    const model = 'worker-' + id
    providers.register({
      id: model, supports: ['text'],
      async generate(request) {
        const message = request.messages.findLast(m => m.role === 'user').content
        log(id, 'started')
        return { content: await work(message) }
      }
    })
    const spec = { id, name: id, instructions, model, tools: [] }
    agents.push(spec)
    return agentStep(id, spec, { input })
  }
  function check(id, from) {
    tools.register(tool({
      name: id, description: 'Compare both functions on the signed-off input domain',
      inputSchema: { candidate: 'string' },
      async execute({ candidate }) {
        const result = await workers.prove(job.source, candidate, job.contract)
        log(id, result.ok ? 'equivalent' : 'rejected', result)
        return { ...result, candidate }
      }
    }))
    return toolStep(id, id, { arguments: { candidate: '{{nodes.' + from + '.content}}' } })
  }
  const { workflow: graph } = defineWorkflow({
    id: 'counterexample', name: 'Counterexample',
    steps: [
      inputStep(),
      agent('scout', 'Identify behavioral boundaries at risk', workers.scout, '{{input.source}}'),
      agent('repair', 'Refactor with the scout brief', brief => workers.repair(job.source, job.issue, brief), '{{nodes.scout.content}}'),
      check('challenge', 'repair'),
      agent('appeal', 'Revise only when challenged', async message => {
        const result = JSON.parse(message)
        if (result.ok) return result.candidate
        return workers.repair(job.source, job.issue, JSON.stringify(result.witness))
      }, '{{nodes.challenge.content}}'),
      check('verify', 'appeal'),
      outputStep('final', { inputFrom: 'nodes.verify.content' })
    ]
  })
  const runner = new AgentWorkflowRunner({
    agents, runtime: new OmegaRuntime({ providers, tools }), durability: 'sync',
    journal: { store: new FileOmegaDurableTaskJournalStore(join(dir, 'tools.jsonl')), runId: 'counterexample' },
    onCheckpoint(cp) {
      if (cp.phase === 'failed') return
      save(file, cp)
      log('omega', cp.phase, { next: cp.nextNodeIds, step: cp.superstep })
    }
  })
  if (previous) log('omega', 'resume', { next: previous.nextNodeIds })
  const result = previous
    ? await runner.resume(graph, { input: job }, { checkpoint: previous })
    : await runner.run(graph, { input: job })
  if (result.status !== 'succeeded') throw new Error('Workflow stopped: ' + JSON.stringify(result.steps.at(-1)?.error))
  return result.output
}
