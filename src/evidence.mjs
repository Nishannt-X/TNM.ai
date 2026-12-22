import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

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

// Crew shifts (src/night-shift.mjs): prove six hours of unattended work from heartbeats and cycles.
export function inspectCrewLog(rows, { minMs = 21600000, maxGapMs = 360000 } = {}) {
  const findings = []
  const times = rows.map(row => Date.parse(row.at))
  if (!times.length || times.some((time, i) => !Number.isFinite(time) || (i && time < times[i - 1]))) {
    findings.push('Invalid timestamp order')
  }
  if (rows[0]?.role !== 'shift' || rows[0]?.event !== 'start' || rows[0]?.data?.mode !== 'crew') findings.push('Expected a crew shift start')
  const beats = rows.filter(row => row.role === 'shift' && row.event === 'heartbeat')
  const cycles = rows.filter(row => row.role === 'shift' && row.event === 'cycle')
  const resumes = rows.filter(row => row.role === 'shift' && row.event === 'resume')
  let longest = 0
  for (let i = 1; i < times.length; i++) {
    const gap = times[i] - times[i - 1]
    if (gap > longest) longest = gap
    if (gap > maxGapMs) findings.push(`Silent for ${Math.round(gap / 60000)} min before ${rows[i].at}`)
  }
  const spanMs = times.length ? times.at(-1) - times[0] : 0
  if (!(spanMs >= minMs)) findings.push('Shorter than six hours')
  if (rows.at(-1)?.event !== 'ended') findings.push('Shift did not record its end')
  const work = rows.filter(row => ['release', 'patrol', 'tirion'].includes(row.role)).length
  if (!work) findings.push('No agent work recorded')
  return { spanMs, longestGapMs: longest, heartbeats: beats.length, cycles: cycles.length, resumes: resumes.length, workEvents: work, findings }
}

export function readPatrolLog(path) {
  const id = /^runs\/([\w-]{1,80})\/night-shift\.jsonl$/.exec(path)?.[1]
  if (!id || !lstatSync('runs').isDirectory()) throw new Error('Expected runs/<id>/night-shift.jsonl')
  const run = readdirSync('runs', { withFileTypes: true }).find(entry => entry.isDirectory() && entry.name === id)
  if (!run) throw new Error('Unknown patrol directory')
  const fd = openSync(join('runs', run.name, 'night-shift.jsonl'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!fstatSync(fd).isFile()) throw new Error('Expected a regular patrol log')
    return readFileSync(fd, 'utf8')
  } finally { closeSync(fd) }
}

if (import.meta.main) {
  const rows = readPatrolLog(process.argv[2]).trim().split('\n').map(line => JSON.parse(line))
  const result = rows[0]?.data?.mode === 'crew' ? inspectCrewLog(rows) : inspectLog(rows)
  console.log(result)
  if (result.findings.length) process.exitCode = 1
}
