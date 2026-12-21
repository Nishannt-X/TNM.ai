import { readFileSync, mkdtempSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { auditBatch } from './patrol.mjs'
import { prove, hasNestedTernary } from './proof.mjs'

const [candidatePath, base] = process.argv.slice(2)
const target = 'sample/pricing.js'
if (!candidatePath) throw new Error('Pass a candidate file')
if (base && !/^[a-f0-9]{40}$/.test(base)) throw new Error('Expected a base commit SHA')
const source = base
  ? spawnSync('git', ['show', base + ':' + target], { encoding: 'utf8' }).stdout
  : readFileSync(target, 'utf8')
const candidate = readFileSync(candidatePath, 'utf8')
const contract = JSON.parse(readFileSync('sample/contract.json', 'utf8'))
if (base && source === candidate) {
  console.log('Pricing unchanged')
} else {
  if (hasNestedTernary(candidate, contract)) throw new Error('Nested conditional still present')
  const initial = await prove(source, candidate, contract)
  if (!initial.ok) throw new Error(JSON.stringify(initial.witness))
  mkdirSync('runs', { recursive: true })
  const dir = mkdtempSync(join('runs', 'replay-'))
  let checked = 0
  for (let index = 0; index < 73; index++) {
    const result = await auditBatch(dir, source, candidate, index)
    if (!result.ok) throw new Error(JSON.stringify(result.witness))
    checked += result.checked
  }
  console.log('Immediate replay passed:', checked, 'cent-level baskets plus', initial.checked, 'contract baskets')
}
