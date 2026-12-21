import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspect } from '../src/sonar.mjs'

test('only allowlisted code smells for this component reach the model', async () => {
  const issue = { key: 'one', type: 'CODE_SMELL', rule: 'javascript:S3358', component: 'p:sample/pricing.js', line: 4 }
  const request = async url => Response.json(url.pathname.includes('qualitygates')
    ? { projectStatus: { status: 'ERROR' } }
    : { issues: [{ ...issue, component: 'other' }, { ...issue, type: 'BUG' }, { ...issue, message: 'ignored' }] })
  assert.deepEqual(await inspect('p', 'test', 'sample/pricing.js', request),
    { baseline: 'ERROR', issue: { key: 'one', rule: issue.rule, line: 4 } })
  await assert.rejects(inspect('p', 'test', 'a', async () => new Response(null, { status: 403 })), /403/)
  await assert.rejects(inspect('p', '', 'a'), /SONAR_TOKEN/)
})
