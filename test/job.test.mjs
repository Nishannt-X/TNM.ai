import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildWorkPrompt } from '../src/job.mjs'

const makeJob = (kind, extra = {}) => ({
  id: 'job-1', kind, agent: 'fixer', title: 'Shipping job', goal: 'Do the shipping thing', files: ['shop/cart.mjs'],
  criteria: [], data: {}, module: 'shop/cart.mjs', attempt: 1, ...extra
})

test('buildWorkPrompt makes a strong engineer for every kind', () => {
  const kinds = {
    bugfix: [/fix the cause, not the symptom/i, /fail by assertion on the code from before your fix/],
    repair: [/fix the cause rather than the symptom/],
    tests: [/exact value at the boundary/, /surviving mutants/, /Only change test\/shop-\*\.test\.mjs/],
    feature: [/Reuse the existing modules/, /Cover every criterion/, /60% of the planted bugs/],
    contract: [/KIND of mistake/, /exactly one new file/, /before the fix, which you cannot see/, /"rule": "the rule/],
    sonar: [/behaviour of the shop must stay exactly the same/, /No NOSONAR/]
  }
  for (const [kind, patterns] of Object.entries(kinds)) {
    const prompt = buildWorkPrompt(makeJob(kind, { title: 'My title', goal: 'My exact goal', criteria: ['first criterion', 'second criterion'], data: { survivors: [{ id: 'm3', line: 7, from: '>', to: '>=' }], bugs: [{ title: 'Off by one' }], findings: [{ rule: 'S1', severity: 'MAJOR', file: 'shop/a.mjs', line: 3, message: 'Fix me' }] } }))
    for (const pattern of [/senior|bug hunter|fixer|builder|engineer|specialist/, /My title/, /My exact goal/, /first criterion/, /second criterion/, /shop\/cart\.mjs/, /shop\/SPEC\.md is the contract/, /Read the relevant code and the existing tests first/, /node --test test\/shop-\*\.test\.mjs/, /keep fixing until it passes/, /Never weaken, skip, delete or rewrite existing tests/, /Do not use git/, /How your work will be judged/, /Bug Hunter tries to break it/, /RESULT: \{"summary"/, /"bugs": \[\{"title"/, /your job does not cover/, ...patterns]) {
      assert.match(prompt, pattern, `${kind}: ${pattern}`)
    }
    assert.doesNotMatch(prompt, /Feedback from the previous round/)
  }
  const tests = buildWorkPrompt(makeJob('tests', { data: { survivors: [{ id: 'm3', line: 7, from: '>', to: '>=' }] } }))
  assert.match(tests, /m3 line 7: `>` became `>=`/)
  assert.match(buildWorkPrompt(makeJob('bugfix', { data: { bugs: [{ title: 'Off by one', expected: '5', actual: '6' }] } })), /Off by one/)
  assert.match(buildWorkPrompt(makeJob('sonar', { data: { findings: [{ rule: 'S1', message: 'Fix me' }] } })), /SonarQube findings:\n- .*Fix me/)
  assert.match(buildWorkPrompt(makeJob('repair', { data: { failure: 'CI said no' } })), /The failure to repair:\nCI said no/)
  const again = buildWorkPrompt(makeJob('repair'), 'Checks failed at stage "suite":\nFAIL x')
  assert.match(again, /# Feedback from the previous round\n.*\nChecks failed at stage "suite":\nFAIL x/s)
  // an unknown kind still gets the common rules
  assert.match(buildWorkPrompt(makeJob('mystery')), /shop\/SPEC\.md is the contract/)
})
