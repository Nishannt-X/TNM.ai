import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function inspectLog(rows) {
  const batches = rows.filter(row => row.role === 'patrol' && row.event === 'batch')
  const findings = []
  const times = rows.map(row => Date.parse(row.at))
  if (!times.length || times.some((time, i) => !Number.isFinite(time) || (i && time < times[i - 1]))) {
    findings.push('Invalid timestamp order')
  }
  if (rows[0]?.data?.mode !== 'patrol') findings.push('Expected a live patrol')
  if (rows.some(row => ['resume', 'held', 'error', 'mismatch'].includes(row.event))) findings.push('Interrupted or held')
  if (batches.length !== 73) findings.push('Incomplete batches')
  for (const [i, row] of batches.entries()) {
    const { index, ok, checked, total } = row.data
    if (index !== i || !ok || checked !== 8400 || total !== (i + 1) * 8400) findings.push('Invalid batch ' + i)
    if (i && Date.parse(row.at) - Date.parse(batches[i - 1].at) > 360000) findings.push('Gap before batch ' + i)
  }
  const summary = rows.find(row => row.role === 'patrol' && row.event === 'summary')?.data
  if (!summary?.ok || summary.interruptions?.length !== 0 || !(summary.activeMs >= 21600000) ||
      !(times.at(-1) - times[0] >= 21600000)) findings.push('Six active hours unconfirmed')
  if (rows.at(-1)?.event !== 'review') findings.push('No review decision')
  return { batches: batches.length, findings }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rows = readFileSync(process.argv[2], 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const result = inspectLog(rows)
  console.log(result)
  if (result.findings.length) process.exitCode = 1
}
