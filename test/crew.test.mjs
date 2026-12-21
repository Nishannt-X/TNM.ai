import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, mkdirSync } from 'node:fs'
import { runCrew } from '../src/crew.mjs'

const job = { source: 'before', contract: {}, issue: 'nested' }
const witness = { input: { weight: 0 }, before: 0, after: 5 }
const workers = {
  scout: async () => 'check zero',
  repair: async (_, __, brief) => brief === 'check zero' ? 'bad' : 'fixed',
  prove: async (_, candidate) => ({ ok: candidate === 'fixed', checked: 1, witness })
}
test('SIGKILL after challenge resumes at appeal with the original counterexample', async () => {
  mkdirSync('runs', { recursive: true })
  const dir = mkdtempSync('runs/kill-')
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import {runCrew} from './src/crew.mjs'
    await runCrew('${dir}', ${JSON.stringify(job)}, {
      scout: async () => 'check zero', repair: async () => 'bad',
      prove: async () => ({ok:false,checked:1,witness:${JSON.stringify(witness)}})
    }, (role, event, data) => {
      if (data?.next?.[0] === 'appeal') process.kill(process.pid, 'SIGKILL')
    })
  `], { timeout: 15000 })
  assert.equal(child.signal, 'SIGKILL', child.stderr.toString())
  const checkpoint = JSON.parse(readFileSync(dir + '/omega.json', 'utf8'))
  assert.deepEqual(checkpoint.nextNodeIds, ['appeal'])
  const calls = []
  const result = await runCrew(dir, job, {
    ...workers, scout: assert.fail,
    repair: async (_, __, message) => {
      calls.push(JSON.parse(message))
      return 'fixed'
    }
  }, () => {})
  assert.deepEqual(calls, [witness])
  assert.equal(result.ok, true)
  assert.deepEqual(await runCrew(dir, job, {}, assert.fail), result)
  await assert.rejects(runCrew(dir, { ...job, source: 'changed' }, workers, assert.fail), /changed/)
})
