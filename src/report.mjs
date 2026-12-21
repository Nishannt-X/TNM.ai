import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

function publish(dir, name, body) {
  const file = join(dir, name)
  writeFileSync(file + '.tmp', body)
  renameSync(file + '.tmp', file)
}

export function writeReport(dir) {
  const rows = readFileSync(join(dir, 'night-shift.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const evidence = rows.filter(r => r.data?.witness && ['rejected', 'mismatch'].includes(r.event))
  const mode = rows.find(r => r.data?.mode)?.data.mode ?? 'night'
  const latest = rows.findLast(r => r.role === 'patrol' && r.data?.total)
  const errors = rows.filter(r => ['held', 'error'].includes(r.event))
  const running = latest && !rows.some(r => r.role === 'release' || r.event === 'mismatch')
  const checks = rows.filter(r => r.role === 'verify')
  const resumes = rows.filter(r => r.event === 'resume')
  const gate = rows.findLast(r => r.data?.baseline)?.data.baseline ?? 'unavailable'
  const minutes = Math.floor((Date.parse(rows.at(-1).at) - Date.parse(rows[0].at)) / 60000)
  const candidate = rows.findLast(r => r.role === 'release')?.event === 'review' && existsSync(join(dir, 'review.patch'))
  const report = [
    '# Counterexample  /  Morning handover', '',
    'Mode: **' + (mode === 'demo' ? 'scripted demo' : mode) + '**', '',
    candidate ? '**Review the [patch](review.patch).** No changes have been merged.' :
      running ? '**Audit running.** The patch stays on hold until all 73 batches pass.' :
      '**Hold.** There is no verified patch ready for review.',
    '', rows[0].at + ' to ' + rows.at(-1).at + ' · ' + minutes + ' min elapsed',
    '', '## What would have shipped', ''
  ]
  for (const row of evidence) {
    const { input, before, after } = row.data.witness
    report.push('Rejected at ' + row.at + '. The same basket changed from $' + before + ' to $' + after + '.',
      '', '```json', JSON.stringify(input, null, 2), '```', '')
  }
  if (!evidence.length) report.push('No counterexample recorded.', '')
  report.push('## Evidence', '',
    '- Final comparisons across jobs: ' + checks.reduce((n, r) => n + r.data.checked, 0),
    '- Cent-level baskets checked: ' + (latest?.data.total ?? 0),
    '- Resumes: ' + resumes.length,
    '- Errors or holds: ' + errors.length,
    '- Last problem: ' + (errors.at(-1)?.data.message ?? (errors.length ? 'Review evidence below' : 'none')),
    '- SonarQube baseline: ' + gate,
    '- Candidate gate: pending CI on the proposed revision',
    '', 'Equivalence covers the declared baskets only. Review the business rule and require a green gate before merging.',
    '', '[Event log](night-shift.jsonl)', '')
  publish(dir, 'morning-report.md', report.join('\n'))
}
