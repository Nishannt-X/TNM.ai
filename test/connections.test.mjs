import { test } from 'node:test'
import assert from 'node:assert/strict'
import { connections } from '../src/connections.mjs'

const executable = () => '/usr/bin/gh'
const key = 'example_project'

async function tools(command, args) {
  if (command === 'tirion') {
    assert.deepEqual(args, ['--version'])
    return { stdout: 'tirion 1.0\n' }
  }
  assert.equal(command, executable())
  assert.deepEqual(args, ['variable', 'get', 'SONAR_PROJECT_KEY', '--repo', 'Nishannt-X/TNM.ai'])
  return { stdout: key + '\n' }
}

test('tool status reports local versions and queries the configured Sonar project', async () => {
  const info = await connections(tools, async url => {
    assert.equal(url, 'https://sonarcloud.io/api/qualitygates/project_status?projectKey=' + key)
    return { ok: true, json: async () => ({ projectStatus: { status: 'OK' } }) }
  }, executable)
  assert.equal(info.tirion, 'tirion 1.0')
  assert.match(info.omega, /^\d+\.\d+/)
  assert.equal(info.key, key)
  assert.equal(info.gate, 'OK')
})

test('tool status tolerates missing executables and an offline Sonar API', async () => {
  let queried = false
  const missing = await connections(async () => { throw new Error('Missing') },
    async () => { queried = true }, executable)
  assert.equal(missing.tirion, null)
  assert.equal(missing.key, null)
  assert.equal(queried, false)
  const offline = await connections(tools, async () => { throw new Error('Offline') }, executable)
  assert.equal(offline.key, key)
  assert.equal(offline.gate, null)
})
