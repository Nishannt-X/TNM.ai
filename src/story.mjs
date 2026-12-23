// Turns the log of any past run into a list of moments that the console can play back. Nothing is invented: every moment
// is one or two lines of the run's own log. Older runs used other event names, so each generation has its own reader.
const AGENTS = new Set(['scout', 'builder', 'hunter', 'fixer', 'keeper', 'sonar', 'mutation', 'reviewer', 'sentinel'])
const STOPS = new Set(['make', 'strengthen', 'check', 'hunt', 'judge', 'fix'])
const OLD_CHECKS = new Set(['challenge', 'reverify', 'verify', 'mutation'])
const SHIFT = new Set(['start', 'resume', 'waiting', 'ended', 'stopping'])
const MAX_MOMENTS = 3000
const text = (value, max = 240) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const object = value => (value && typeof value === 'object' ? value : {})

// Collects moments. A stop is open from the line that starts it until a later line says how it ended.
function recorder() {
  const moments = []
  const titles = new Map()
  const open = new Map()
  const self = {
    moments, titles, open, current: null,
    add(t, moment) {
      const job = moment.job === undefined ? self.current : moment.job
      moments.push({ t, ms: 0, kind: 'stop', title: titles.get(job) ?? '', agent: null, at: '', outcome: '', note: '', round: 0, ...moment, job })
    },
    begin(t, job, agent, at, round = 0) { open.set(job, { t, agent, at, round }) },
    finish(t, job, outcome = 'done', note = '') {
      const stop = open.get(job)
      open.delete(job)
      // A review that never gave a verdict did not happen.
      if (stop && !(stop.at === 'judge' && outcome === 'done')) self.add(t, { job, agent: stop.agent, at: stop.at, round: stop.round, ms: Math.max(0, t - stop.t), outcome, note })
    },
    choose(t, job, title, note, agent = 'scout') {
      self.current = job
      titles.set(job, title)
      self.add(t, { job, agent, at: 'plan', outcome: 'done', note })
    },
    end(t, job, outcome, note) {
      self.finish(t, job)
      self.add(t, { kind: 'end', job, agent: 'sentinel', outcome, note })
    }
  }
  return self
}

// Runs of the night manager: every job has a number.
function readNumbered(log, rounds, { t, role, event, data }) {
  const job = text(data.job, 40) || log.current
  if (event === 'planned' && AGENTS.has(role)) return log.choose(t, job, text(data.title, 120), text(data.reason), role)
  if (role === 'release') {
    if (!log.titles.has(job)) log.titles.set(job, text(data.title, 120))
    if (Number(data.rounds) > 0) rounds.set(job, Number(data.rounds))
    // A drafted rule or a proved bug is accepted, but there is nothing to save yet.
    const outcome = event === 'accepted' && !data.commit ? 'ready' : event
    return log.end(t, job, outcome, text(event === 'held' ? data.reason : data.proof))
  }
  if (!AGENTS.has(role)) return
  if (STOPS.has(event)) return log.begin(t, job, role, event)
  const at = event.endsWith('_done') ? event.slice(0, -5) : ''
  if (STOPS.has(at)) {
    if (!log.open.has(job)) log.begin(t, job, role, at)
    return log.finish(t, job, text(data.outcome, 20) || 'done', text(data.notes))
  }
  const old = /^(work|check|review)([1-3])$/.exec(event)
  if (old) readRound(log, t, job, role, { phase: old[1], round: Number(old[2]), data })
}

// The first version logged fixed rounds of work, check and review.
function readRound(log, t, job, role, { phase, round, data }) {
  if (phase === 'review') return log.finish(t, job, data.verdict === 'approve' ? 'approved' : 'sent_back', text(data.notes))
  log.finish(t, job)
  if (phase === 'work') return log.begin(t, job, role, 'make', round)
  log.begin(t, job, 'sentinel', 'check', round)
  log.finish(t, job, data.ok ? 'passed' : 'failed')
  if (data.ok) log.begin(t, job, 'reviewer', 'judge', round)
}

function proofOf(data) {
  const { witness, total, killed } = data
  if (witness) return `A $${witness.input?.subtotal} basket went from $${witness.before} to $${witness.after}`
  return total ? `${Number(killed)} of ${Number(total)} planted bugs caught` : ''
}

function nameOf({ issue, file }) {
  if (issue?.rule) return `${text(issue.rule, 60)}${issue.file ? ' in ' + text(issue.file, 80) : ''}`
  return file ? `Tests for ${text(file, 80)}` : 'The sample repair'
}

// A patrol compares prices in many equal batches. A row of them is one moment.
function readBatch(log, t, data) {
  const last = log.moments.at(-1)
  const outcome = data.ok ? 'passed' : 'failed'
  if (last?.job !== 'patrol' || last.outcome !== outcome) log.add(t, { job: 'patrol', title: 'Price patrol', agent: 'sentinel', at: 'check', outcome, baskets: 0 })
  const moment = log.moments.at(-1)
  moment.baskets += Number(data.checked ?? 0)
  moment.note = `${moment.baskets.toLocaleString('en-US')} baskets compared`
}

// Runs from before the night manager: jobs are named by their SonarQube issue or file.
function readUnnumbered(log, { t, role, event, data }) {
  const named = text(data.issue?.key ?? data.file, 120)
  const job = named && named !== 'sample' ? named : 'run'
  if (event === 'finding' || (role === 'mutation' && event === 'target')) return log.choose(t, job, nameOf(data), text(data.issue?.message))
  if (role === 'patrol' && event === 'batch') return readBatch(log, t, data)
  if (role === 'repair' && event === 'started') return log.begin(t, job, 'sonar', 'make')
  if (role === 'write' && event === 'started') return log.begin(t, job, 'mutation', 'make')
  if (role === 'appeal' && event === 'revising') return log.begin(t, job, 'sonar', 'make')
  if (OLD_CHECKS.has(role) && ['verified', 'equivalent', 'rejected', 'mismatch'].includes(event)) {
    log.finish(t, job)
    log.begin(t, job, 'sentinel', 'check')
    return log.finish(t, job, ['rejected', 'mismatch'].includes(event) ? 'failed' : 'passed', proofOf(data))
  }
  if (role === 'review' || role === 'finalReview') {
    if (event === 'started') return log.begin(t, job, 'reviewer', 'judge')
    return log.finish(t, job, event === 'approve' ? 'approved' : 'sent_back', text(data.notes ?? data.review?.notes))
  }
  if (role === 'release') log.end(t, job, event === 'draft_ready' || event === 'review' ? 'draft' : 'held', text(data.reason))
}

// Lines that every generation shares. Returns true when the line was one of them.
function readShared(log, { t, role, event, data }) {
  if (role === 'shift' && SHIFT.has(event)) {
    log.add(t, { kind: 'shift', job: null, outcome: event, note: event === 'resume' ? `${Math.round(Number(data.gapMs ?? 0) / 1000)} seconds offline` : '' })
  } else if (role === 'bus' && (data.type === 'bug.fixed' || data.type === 'bug.proved')) {
    const fixed = data.type === 'bug.fixed'
    log.add(t, { kind: 'bug', job: text(data.job, 40) || log.current, title: text(data.title ?? data.bug?.title), agent: fixed ? 'fixer' : AGENTS.has(data.from) ? data.from : 'hunter', outcome: fixed ? 'fixed' : 'proved' })
  } else if (role === 'bus' && data.type === 'contract.proposed') {
    log.add(t, { kind: 'rule', job: text(data.job, 40) || log.current, title: text(data.title), agent: 'keeper', outcome: 'proposed', note: text(data.summary) })
  } else if (role === 'keeper' && ['approved', 'rejected', 'enforced'].includes(event)) {
    log.add(t, { kind: 'rule', job: null, title: text(data.title), agent: 'keeper', outcome: event, note: text(data.summary) })
  } else return false
  return true
}

export function buildStory(rows, { jobs = [], bugs = [], contracts = [] } = {}) {
  const log = recorder()
  const rounds = new Map()
  const lines = rows.filter(row => row && Number.isFinite(Date.parse(row.at)) && typeof row.role === 'string' && typeof row.event === 'string')
    .map(row => ({ t: Date.parse(row.at), role: row.role, event: row.event, data: object(row.data) }))
  const numbered = lines.some(line => line.role === 'scout' && line.event === 'planned')
  for (const line of lines) {
    if (readShared(log, line)) continue
    if (numbered) readNumbered(log, rounds, line)
    else readUnnumbered(log, line)
  }
  // The first version also logged rounds that an already settled job never worked on. Those did not happen.
  const real = log.moments.filter(moment => !rounds.has(moment.job) || moment.round <= rounds.get(moment.job))
  const moments = real.slice(0, MAX_MOMENTS).map(({ round: _round, baskets: _baskets, ...moment }) => moment)
  return { moments, stories: storiesOf(moments, { jobs, bugs, contracts }) }
}

// Every bug with all the jobs it went through: where it turned up, who repaired it, and the rule that came out of it.
function storiesOf(moments, { jobs, bugs, contracts }) {
  const known = bugs.filter(bug => ['found', 'fixed'].includes(bug?.status) && text(bug.title))
  return known.map(bug => {
    const origin = bug.jobId ?? moments.find(moment => moment.kind === 'bug' && moment.title === text(bug.title))?.job
    const related = jobs.filter(job => (job.bugId && job.bugId === bug.id) || String(job.title ?? '').endsWith(bug.title)).map(job => job.id)
    const rule = contracts.find(contract => contract.bugId === bug.id || related.includes(contract.jobId))
    return {
      id: text(bug.id, 20), title: text(bug.title, 160), fixed: bug.status === 'fixed', rule: text(rule?.title) || null,
      jobs: [...new Set([origin, ...related].filter(id => typeof id === 'string'))]
    }
  }).filter(story => moments.some(moment => story.jobs.includes(moment.job)))
}
