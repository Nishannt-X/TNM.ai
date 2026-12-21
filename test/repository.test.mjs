import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { analyze, propose, validateReplacement } from '../src/repository.mjs'

const source = 'export function rate(x: number) {\n  return x > 4 ? 1 : x < 2 ? 2 : 3;\n}'
const path = 'src/rate.ts'
const replacement = 'if (x > 4) { return 1; } else if (x < 2) return 2; else return 3;'
test('repo analyzer checks the exact condition order and all return values', () => {
  const [item] = analyze(source,path)
  assert.equal(item.line,2)
  assert.equal(validateReplacement(item,replacement,path),true)
  assert.equal(validateReplacement(item,replacement.replace('<','<='),path),false)
  assert.equal(validateReplacement(item,replacement.replace('return 2','return 3'),path),false)
  assert.equal(validateReplacement(item,replacement+' extra()',path),false)
  assert.equal(analyze('function f(){return x ? a : b}',path).length,0)
})

test('repository repair uses Omega to retry and cache a verified branch tree', async t => {
  mkdirSync('runs',{recursive:true})
  const dir = mkdtempSync('runs/repo-')
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const target = {repo:'owner/name',sha:'a'.repeat(40),path,line:2}
  const replies = ['two checks','return 0;',replacement]
  const proposal = await propose(dir,target,source,async()=>replies.shift())
  assert.equal(proposal.after,replacement)
  assert.equal(analyze(proposal.candidate,path).length,0)
  assert.deepEqual(await propose(dir,target,source,assert.fail),proposal)
})
