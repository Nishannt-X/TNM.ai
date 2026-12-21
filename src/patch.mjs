import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Produce a review artifact, never touch the index or the approved baseline.
export function makePatch(dir, source) {
  const path = 'sample/pricing.js'
  if (readFileSync(path, 'utf8') !== source) throw new Error('Baseline changed during repair')
  const diff = spawnSync('git', ['diff', '--no-index', '--no-ext-diff', '--no-color', '--', path, join(dir, 'candidate.js')], { encoding: 'utf8' })
  if (diff.status !== 1) throw new Error('No reviewable diff')
  const body = diff.stdout.slice(diff.stdout.indexOf('@@ '))
  const patch = '--- a/' + path + '\n+++ b/' + path + '\n' + body
  const check = spawnSync('git', ['apply', '--check', '-'], { input: patch })
  if (check.status !== 0) throw new Error('Patch no longer applies')
  writeFileSync(join(dir, 'review.patch'), patch)
}
