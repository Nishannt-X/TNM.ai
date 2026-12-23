import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildScoutPrompt, chooseJob, overdue } from '../src/scout.mjs'

const option = (key, extra = {}) => ({ key, kind: 'feature', agent: 'builder', title: 'Do ' + key, signal: 'On the backlog', attempt: 1, data: {}, ...extra })
const options = [option('a'), option('b', { attempt: 2, data: { previousFailure: 'tests failed' } }), option('c', { kind: 'bugfix' })]
const known = { options, history: [], now: { tests: 24 }, remainingMin: 300 }

test('Scout sees every choice, its signal and what just happened', () => {
  const history = [{ title: 'Gift cards', agent: 'builder', status: 'blocked', rounds: 2, reason: 'refunds are wrong' }, { title: 'Tax', agent: 'mutation', status: 'accepted', rounds: 1, summary: 'added tests' }]
  const prompt = buildScoutPrompt({ ...known, history })
  assert.match(prompt, /1\. \[builder\] Do a\. Signal: On the backlog/)
  assert.match(prompt, /try 2, last time: tests failed/)
  assert.match(prompt, /Gift cards \[builder\]: blocked after 2 rounds\. refunds are wrong/)
  assert.match(prompt, /added tests/)
  assert.match(buildScoutPrompt(known), /first job/)
})

test('Scout picks from the list with a reason, and any other answer falls back safely', async () => {
  const answer = text => chooseJob({ ...known, ask: async () => text })
  assert.deepEqual(await answer('RESULT: {"pick": 2, "why": "It failed\\nonce"}'), { job: options[1], why: 'It failed once', chosen: true })
  assert.equal((await answer('RESULT: {"pick": 1}')).why, 'On the backlog')
  for (const bad of ['no idea', 'RESULT: {"pick": 9}', 'RESULT: {"pick": "rm -rf"}', 'RESULT: {"pick": 0}']) assert.deepEqual(await answer(bad), { job: options[0], why: 'On the backlog', chosen: false })
  assert.equal((await chooseJob({ ...known, ask: async () => { throw new Error('quota') } })).job, options[0])
})

test('one choice needs no thinking, and a proven bug cannot be skipped for ever', async () => {
  const never = async () => { throw new Error('should not ask') }
  assert.equal((await chooseJob({ ...known, options: [options[0]], ask: never })).job, options[0])
  assert.equal(overdue(options, { c: 2 }), null)
  const forced = await chooseJob({ ...known, skips: { c: 3 }, ask: never })
  assert.equal(forced.job, options[2])
  assert.match(forced.why, /passed over 3 times/)
})
