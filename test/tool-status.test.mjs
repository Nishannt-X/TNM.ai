import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToolStatus } from '../src/ui/tool-status.js'

test('tool status inserts external values as text and keeps links on SonarQube', () => {
  const nodes = new Map(['tirion-version', 'omega-version', 'sonar-status', 'sonar-project'].map(id => ['#' + id, {}]))
  const panel = { querySelector: selector => nodes.get(selector) }
  const key = 'team/project & preview'
  const tirion = '<sample version string>'
  renderToolStatus(panel, { tirion, omega: '1.9.0', key, gate: 'OK' })
  assert.deepEqual(nodes.get('#tirion-version'), { textContent: tirion })
  assert.equal(nodes.get('#omega-version').textContent, '1.9.0')
  assert.equal(nodes.get('#sonar-status').textContent, 'Main gate · OK')
  const target = new URL(nodes.get('#sonar-project').href)
  assert.equal(target.origin, 'https://sonarcloud.io')
  assert.equal(target.pathname, '/dashboard')
  assert.equal(target.searchParams.get('id'), key)
  renderToolStatus(panel, { tirion: null, omega: '1.9.0', key: null, gate: null })
  assert.equal(nodes.get('#tirion-version').textContent, 'CLI unavailable')
  assert.equal(nodes.get('#sonar-project').href, 'https://sonarcloud.io/')
  assert.equal(nodes.get('#sonar-project').textContent, 'Set up SonarQube')
})
