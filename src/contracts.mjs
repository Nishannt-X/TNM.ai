// Contracts: rules a person approves once, enforced on every later change.
//
// After a bug is fixed, the Contract Keeper proposes a rule with a real test that fails on the old code and passes on
// the fixed code. Until a person approves it, the rule sits in Omega's memory quarantine and no agent can recall it.
// Once approved, its test joins the suite every job must pass, and its rule is given to every agent, on later nights too.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  FileMemoryStore, MEMORY_QUARANTINE_MAX_IMPORTANCE, MEMORY_QUARANTINE_METADATA_KEY, createMemoryRecord, memoryQuarantineVerdict
} from '@future-agi/omega-memory'

export const CONTRACT_TEST = /^test\/shop-contract-[\w-]{1,60}\.test\.mjs$/
const DECISIONS = ['approved', 'rejected']
const SCOPE = { scope: /** @type {const} */ ('workspace'), workspaceId: 'corner-shop' }
const clip = (text, max) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return fallback }
}

function writeJson(file, value) {
  writeFileSync(file + '.tmp', JSON.stringify(value, null, 2), { mode: 0o600 })
  renameSync(file + '.tmp', file)
}

export function readContracts(dir) {
  const list = readJson(join(dir, 'contracts.json'), [])
  const decisions = readJson(join(dir, 'decisions.json'), {})
  return (Array.isArray(list) ? list : []).map(contract => {
    const decision = contract.status === 'proposed' ? decisions[contract.id] : null
    return DECISIONS.includes(decision?.status) ? { ...contract, status: decision.status, decidedAt: decision.at } : contract
  })
}

// Called by the console when a person decides. The supervisor picks it up on its next cycle.
export function decideContract(dir, id, status, now = Date.now()) {
  if (!DECISIONS.includes(status)) throw new Error('Decision must be approved or rejected')
  const contract = readContracts(dir).find(item => item.id === id)
  if (!contract) throw new Error('Unknown contract')
  if (contract.status !== 'proposed') throw new Error('This contract was already ' + contract.status)
  const file = join(dir, 'decisions.json')
  writeJson(file, { ...readJson(file, {}), [id]: { status, at: new Date(now).toISOString() } })
  return { ...contract, status }
}

export function openContracts({ dir, clock = () => Date.now() }) {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'contracts.json')
  const memory = new FileMemoryStore(join(dir, 'memory.json'))
  const save = list => writeJson(file, list)
  const stored = () => readJson(file, [])

  return {
    all: () => readContracts(dir),
    approved: () => readContracts(dir).filter(contract => contract.status === 'approved'),

    async propose({ title, rule, why, module, testFile, testSource, proof, run, jobId, bugId }) {
      const list = stored()
      const known = list.find(item => item.run === run && item.jobId === jobId)
      if (known) return known
      const record = await memory.put(createMemoryRecord({
        ...SCOPE, content: 'Approved rule: ' + clip(rule, 400), tags: ['contract', clip(module, 80)], importance: MEMORY_QUARANTINE_MAX_IMPORTANCE,
        metadata: { [MEMORY_QUARANTINE_METADATA_KEY]: memoryQuarantineVerdict({ reason: 'needs_review', status: 'proposed' }) }
      }))
      const contract = {
        id: 'C' + (list.length + 1), status: 'proposed', title: clip(title, 120), rule: clip(rule, 400), why: clip(why, 400), module, testFile, testSource,
        proof: clip(proof, 200), run, jobId, bugId, memoryId: record.id, commits: {}, proposedAt: new Date(clock()).toISOString(), decidedAt: null, note: null
      }
      save([...list, contract])
      return contract
    },

    // Applies new human decisions to the registry and to Omega's memory. Returns the contracts that changed.
    async sync() {
      const decided = readContracts(dir)
      const before = new Map(stored().map(contract => [contract.id, contract.status]))
      const changed = decided.filter(contract => before.get(contract.id) !== contract.status)
      if (!changed.length) return []
      for (const contract of changed) {
        if (contract.status === 'approved') await memory.update(contract.memoryId, { metadata: {}, importance: 0.9 })
        else await memory.delete(contract.memoryId)
      }
      save(decided)
      return changed
    },

    // Approved contracts whose test is not on this branch yet and whose module exists there.
    missing(branchDir, run) {
      return this.approved().filter(contract => !contract.commits[run] && !contract.note?.startsWith(run + ':') &&
        !existsSync(join(branchDir, contract.testFile)) && existsSync(join(branchDir, contract.module)))
    },

    mark(id, run, commit, note = null) {
      save(stored().map(contract => contract.id !== id ? contract
        : { ...contract, commits: commit ? { ...contract.commits, [run]: commit } : contract.commits, note: note ? `${run}: ${clip(note, 300)}` : contract.note }))
    },

    // A lesson is stored only after a later round proved it: the rejected try, and what passed instead.
    async learn({ text, module }) {
      await memory.put(createMemoryRecord({ ...SCOPE, content: clip(text, 600), tags: ['lesson', clip(module, 80)], importance: 0.5, metadata: {} }))
    },

    async recall(text, limit = 4) {
      const found = await memory.search({ text: clip(text, 400), scopes: ['workspace'], workspaceId: SCOPE.workspaceId, limit })
      return found.map((/** @type {any} */ hit) => (hit.record ?? hit).content)
    }
  }
}
