// The morning report: what the crew delivered, how each result was proved, and what it could not do.
const AGENTS = [
  { id: 'scout', name: 'Scout', does: 'Finds the work and picks the next job' },
  { id: 'builder', name: 'Builder', does: 'Builds features from the backlog, with tests' },
  { id: 'hunter', name: 'Bug Hunter', does: 'Compares code with the spec and proves bugs with failing tests' },
  { id: 'fixer', name: 'Fixer', does: 'Makes the Bug Hunter\'s failing tests pass' },
  { id: 'keeper', name: 'Contract Keeper', does: 'Turns each fixed bug into a rule you approve once' },
  { id: 'sonar', name: 'Sonar Fixer', does: 'Clears real SonarQube findings' },
  { id: 'mutation', name: 'Mutation Hunter', does: 'Writes tests that catch planted bugs' },
  { id: 'reviewer', name: 'Reviewer', does: 'Challenges every change before it is accepted' },
  { id: 'sentinel', name: 'Sentinel', does: 'Re-tests the night branch after every commit' }
]
const DONE = ['accepted', 'clean']
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

export function agentRows(state) {
  const { jobs, current, counts, bugs } = state
  return AGENTS.map(agent => {
    const mine = jobs.filter(job => job.agent === agent.id)
    const accepted = mine.filter(job => DONE.includes(job.status)).length
    const row = {
      ...agent, tried: mine.length, accepted, held: mine.filter(job => job.status === 'held').length,
      status: activeAgent(current) === agent.id ? 'working' : 'idle', doing: activeAgent(current) === agent.id ? current.title : null
    }
    return { ...row, ...metricFor(agent.id, { mine, accepted, counts, bugs }) }
  })
}

// While a job is under review or being checked, that agent is the one at work.
export function activeAgent(current) {
  if (!current) return null
  if (/review/.test(current.step ?? '')) return 'reviewer'
  if (/check|commit|metrics/.test(current.step ?? '')) return 'sentinel'
  return current.agent
}

function metricFor(id, { mine, accepted, counts, bugs }) {
  if (id === 'scout') return { tried: counts.planned, accepted: counts.planned, held: 0, metric: plural(counts.planned, 'job') + ' planned' }
  if (id === 'reviewer') return { tried: counts.reviews, accepted: counts.approvals, held: counts.reviews - counts.approvals, metric: `${counts.reviews - counts.approvals} of ${plural(counts.reviews, 'review')} sent back` }
  if (id === 'sentinel') return { tried: counts.checks, accepted: counts.commits, held: counts.reverts, metric: plural(counts.commits, 'commit') + ' verified' }
  if (id === 'hunter') return { metric: plural(bugs.filter(bug => ['found', 'fixed'].includes(bug.status)).reduce((sum, bug) => sum + bug.items.length, 0), 'bug') + ' proved' }
  if (id === 'mutation') return { metric: plural(mine.reduce((sum, job) => sum + (job.killed ?? 0), 0), 'planted bug') + ' caught' }
  if (id === 'sonar') return { metric: plural(mine.filter(job => job.status === 'accepted').reduce((sum, job) => sum + (job.findings ?? 0), 0), 'finding') + ' fixed' }
  if (id === 'keeper') return { metric: plural(accepted, 'rule') + ' drafted' }
  if (id === 'builder') return { metric: plural(accepted, 'feature') + ' built' }
  return { metric: plural(accepted, 'fix').replace('fixs', 'fixes') + ' accepted' }
}

/** @type {Array<[string, string, (value: any) => string]>} */
const METRICS = [
  ['features', 'Backlog features built', v => String(v)], ['tests', 'Tests', v => String(v)],
  ['coverage', 'Line coverage', v => v.toFixed(1) + '%'], ['mutationScore', 'Planted bugs caught', v => Math.round(v * 100) + '%'],
  ['sonarIssues', 'Open SonarQube findings', v => String(v)], ['gate', 'SonarQube gate', v => v === 'OK' ? 'Passed' : 'Failed']
]

function comparison(before, now) {
  const show = (value, format) => value === null || value === undefined ? 'not measured' : format(value)
  return ['| | Start | Now |', '|---|---|---|', ...METRICS.map(([key, label, format]) => `| ${label} | ${show(before?.[key], format)} | ${show(now?.[key], format)} |`)]
}

export function renderNightReport(state, now = Date.now()) {
  const { jobs, bugs, contracts = [], before, name, started, ended, pr, branch, stats } = state
  const accepted = jobs.filter(job => job.status === 'accepted' && job.commit)
  const held = jobs.filter(job => job.status === 'held')
  const paused = jobs.filter(job => job.status === 'blocked')
  const hours = (((ended ?? now) - started) / 3600000).toFixed(1)
  const lines = [`# Morning report: ${name}`, '', `**${plural(accepted.length, 'change')} accepted in ${hours} hours.** ${pr ? `They are on [draft PR #${pr.number}](${pr.url}), branch \`${branch}\`, waiting for you.` : `They are on local branch \`${branch}\`.`} Nothing was merged.`, '', ...comparison(before, state.now), '']
  lines.push('## Accepted', '', ...(accepted.length ? accepted.map(job => `- **${job.title}** (${job.agent}, \`${job.commit.slice(0, 7)}\`): ${job.summary || 'no summary'} Proof: ${job.proof || 'suite passed'}.`) : ['Nothing passed every check.']), '')
  if (bugs.length) lines.push('## Bugs', '', ...bugs.flatMap(bug => bug.items.map(item => `- ${bug.status === 'fixed' ? 'Fixed' : bug.status === 'found' ? '**Not fixed yet**' : bug.status === 'dismissed' ? 'Not a bug' : 'Suspected, not checked'}: ${item.title} (\`${bug.module}\`). Expected ${item.expected}, got ${item.actual}.`)), '')
  const waiting = contracts.filter(contract => contract.status === 'proposed')
  const active = contracts.filter(contract => contract.status === 'approved')
  if (waiting.length) lines.push('## Rules waiting for your approval', '', 'Approve a rule once and every later change has to pass its test, tonight and on later nights.', '', ...waiting.map(contract => `- **${contract.title}** (${contract.id}): ${contract.rule} Why: ${contract.why} Proof: ${contract.proof}.`), '')
  if (active.length) lines.push('## Rules you approved', '', ...active.map(contract => `- **${contract.title}**: ${contract.rule}${contract.note ? ` Not enforced: ${contract.note}` : ''}`), '')
  if (paused.length) lines.push('## Jobs that paused for a bug in other code', '', ...paused.map(job => `- ${job.title}: ${oneLine(job.reason)}. ${jobs.some(later => later.key === job.key && later.status === 'accepted') ? 'It went on after the fix and was accepted.' : 'It has not been finished yet.'}`), '')
  lines.push('## What did not work', '')
  lines.push(...(held.length ? held.map(job => `- ${job.title}, try ${job.attempt}: ${oneLine(job.reason) || 'no reason recorded'}`) : ['- No job was rejected.']))
  if (stats.restarts) lines.push(`- The supervisor restarted ${plural(stats.restarts, 'time')} and resumed from its saved steps.`)
  if (stats.waits) lines.push(`- Tirion was unavailable ${plural(stats.waits, 'time')} (${stats.waitedMin} minutes of waiting).`)
  if (state.localOnly) lines.push(`- Some commits were not pushed: ${oneLine(state.localOnly)}`)
  lines.push('', '## The crew', '', '| Agent | Tried | Accepted | Result |', '|---|---|---|---|', ...agentRows(state).map(row => `| ${row.name} | ${row.tried} | ${row.accepted} | ${row.metric} |`))
  lines.push('', `Tirion: ${stats.tirionCalls} calls, about $${stats.costUsd.toFixed(2)} at metered prices. Corner Shop is a sample app whose first draft was written by Tirion. No bugs were added on purpose, apart from the temporary ones used to test the tests.`, '')
  return lines.join('\n')
}

export function renderNightDigest(state) {
  const { jobs, bugs, contracts = [], now, before } = state
  const waiting = contracts.filter(contract => contract.status === 'proposed').length
  const accepted = jobs.filter(job => job.status === 'accepted' && job.commit).length
  const fixed = bugs.filter(bug => bug.status === 'fixed').reduce((sum, bug) => sum + bug.items.length, 0)
  return [`🌙 ${state.name}: ${plural(accepted, 'change')} accepted, ${jobs.filter(job => job.status === 'held').length} held`,
    `🛠 ${now?.features ?? 0} features built · 🐞 ${plural(fixed, 'bug')} found and fixed`,
    `🧪 Tests ${before?.tests ?? '?'} → ${now?.tests ?? '?'} · 🔎 SonarQube findings ${before?.sonarIssues ?? '?'} → ${now?.sonarIssues ?? '?'}`,
    waiting ? `📜 ${plural(waiting, 'rule')} waiting for your approval` : '',
    state.pr ? `👉 ${state.pr.url}` : ''].filter(Boolean).join('\n') + '\n'
}

const oneLine = text => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 260)
