// Pure formatting for the Night Shift view. No DOM access: everything here is unit-tested in node.
export const PATROL_BATCHES = 73
const MINUTE = 60000
const STOPPED_AFTER = 30 * MINUTE

export const AGENTS = [
  { id: 'scout', name: 'Scout', tone: 'violet', role: 'Watches origin/main and snapshots every new commit' },
  { id: 'sentinel', name: 'Sentinel', tone: 'blue', role: 'Runs the full test suite whenever main moves' },
  { id: 'sonar', name: 'Sonar Fixer', tone: 'peach', role: 'Tirion repairs a SonarQube issue, a second Tirion reviews it' },
  { id: 'mutation', name: 'Mutation Hunter', tone: 'mint', role: 'Tirion writes tests that must kill planted mutants' },
  { id: 'patrol', name: 'Counterexample Patrol', tone: 'rose', role: 'Audits a Tirion refactor against 8,400 baskets per batch' }
]
const agentById = Object.fromEntries(AGENTS.map(a => [a.id, a]))
const sonarRoles = new Set(['sonar', 'triage', 'review', 'reverify', 'finalReview'])

const plural = (n, word, many = word + 's') => n + ' ' + (n === 1 ? word : many)
const n0 = value => Number.isFinite(value) ? value : 0

export function num(value) {
  return n0(value).toLocaleString('en-US')
}

export function compact(value) {
  const n = n0(value)
  if (Math.abs(n) < 1000) return String(Math.round(n))
  if (Math.abs(n) < 1e6) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k'
  return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M'
}

export function money(value) {
  return '$' + n0(value).toFixed(2)
}

export function sha7(sha) {
  return typeof sha === 'string' && sha ? sha.slice(0, 7) : '—'
}

// 45s, 12m, 4h 12m, 6h
export function duration(ms) {
  const total = Math.max(0, Math.floor(n0(ms) / 1000))
  if (total < 60) return total + 's'
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return minutes + 'm'
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return hours + 'h' + (rest ? ' ' + rest + 'm' : '')
}

// 1:47:05
export function clock(ms) {
  const total = Math.max(0, Math.floor(n0(ms) / 1000))
  const pad = v => String(v).padStart(2, '0')
  return Math.floor(total / 3600) + ':' + pad(Math.floor(total / 60) % 60) + ':' + pad(total % 60)
}

export function ago(ms) {
  return ms < 5000 ? 'just now' : duration(ms) + ' ago'
}

export function stamp(at, timeZone = undefined) {
  const time = Date.parse(at)
  return Number.isFinite(time) ? new Date(time).toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit' }) : ''
}

const lastBeat = crew => Date.parse(crew.lastHeartbeat ?? '') || crew.updated || 0

// A shift that never ended and has been silent for over 30 minutes was stopped early (crash, closed laptop, killed).
export function isStopped(crew, now) {
  if (!crew || crew.ended) return false
  const last = lastBeat(crew)
  return last > 0 && now - last > STOPPED_AFTER
}

export function shiftClock(crew, now) {
  const started = n0(crew.started)
  const total = crew.deadline > started ? crew.deadline - started : 0
  const stopped = isStopped(crew, now)
  // A stopped shift freezes at its last heartbeat instead of ticking on.
  const end = crew.ended ?? (stopped ? lastBeat(crew) : now)
  const elapsed = Math.max(0, Math.min(end - started, total || Infinity))
  const remaining = crew.ended || stopped || !total ? 0 : Math.max(0, crew.deadline - now)
  return {
    elapsed,
    total,
    remaining,
    pct: total ? Math.min(100, (elapsed / total) * 100) : 0,
    label: duration(elapsed) + (total ? ' of ' + duration(total) : ''),
    big: duration(elapsed),
    of: total ? 'of ' + duration(total) : '',
    left: crew.ended ? 'Shift complete' : stopped ? 'Stopped early' : total && !remaining ? 'Wrapping up' : clock(remaining) + ' left',
    stopped,
    done: Boolean(crew.ended) || stopped || (total > 0 && remaining === 0)
  }
}

// Heartbeats land every minute: green under 2 min, amber under 7, otherwise the crew has gone quiet.
export function pulse(crew, now) {
  if (crew.ended) return { tone: 'done', label: 'Shift complete', detail: 'Ended ' + stamp(new Date(crew.ended).toISOString()) }
  const last = lastBeat(crew)
  if (!last) return { tone: 'red', label: 'No signal', detail: 'No heartbeat recorded yet' }
  const age = Math.max(0, now - last)
  if (isStopped(crew, now)) return { tone: 'done', label: 'Stopped', detail: 'Stopped early, last heartbeat ' + ago(age) }
  const detail = 'Heartbeat ' + ago(age)
  if (age < 2 * MINUTE) return { tone: 'green', label: 'Live', detail }
  if (age < 7 * MINUTE) return { tone: 'amber', label: 'Quiet', detail }
  return { tone: 'red', label: 'No signal', detail }
}

export function laneAgent(lane) {
  const name = String(lane ?? '').split(':')[0]
  return agentById[name] ? name : null
}

function laneStatus(crew, id, alert = false, done = false) {
  if (!crew.ended && laneAgent(crew.lane?.current) === id) return { status: 'active', statusLabel: 'Working' }
  if (alert) return { status: 'alert', statusLabel: 'Needs attention' }
  if (done || crew.ended) return { status: 'done', statusLabel: 'Done' }
  return { status: 'idle', statusLabel: 'Standing by' }
}

const counts = c => ({ ready: n0(c?.pending_approval), held: n0(c?.held), deferred: n0(c?.deferred), total: n0(c?.total) })

export function agentCards(crew) {
  const latest = crew.latest ?? {}
  const sentinel = latest.sentinel
  const sonar = counts(crew.sonar)
  const tests = counts(crew.tests)
  const kill = latest.mutation && ['verified', 'rejected'].includes(latest.mutation.event) && latest.mutation.data?.total > 0 ? latest.mutation.data : null
  const patrol = crew.patrol ?? { state: 'pending', batches: 0 }
  const batches = Math.min(PATROL_BATCHES, n0(patrol.batches))
  const patrolDetail = {
    pending: 'Waiting for the Tirion refactor',
    repairing: 'Tirion is refactoring the pricing rule',
    auditing: num(patrol.checked || crew.stats?.basketsChecked) + ' baskets · ' + plural(n0(crew.stats?.mismatches), 'mismatch', 'mismatches'),
    passed: 'All ' + PATROL_BATCHES + ' batches clean · ' + num(patrol.checked) + ' baskets',
    mismatch: 'Price mismatch found · refactor held',
    rejected: 'Refactor rejected · ' + (patrol.reason ?? 'contract failed')
  }[patrol.state] ?? 'Waiting'
  const cards = [
    {
      id: 'scout', metric: sha7(crew.mainSha), unit: 'main',
      detail: crew.mainSha ? 'Cycle ' + n0(crew.cycle) + ' · exact snapshot exported' : 'Waiting for first fetch',
      ...laneStatus(crew, 'scout', latest.scout?.event === 'error')
    },
    {
      id: 'sentinel', metric: sentinel?.data?.pass === undefined ? '—' : String(sentinel.data.pass), unit: 'tests passing',
      detail: !sentinel ? 'Waiting for main to move' : sentinel.event === 'suite_failed' ? plural(n0(sentinel.data.fail), 'failing test') : 'Suite green on ' + sha7(sentinel.data.sha),
      ...laneStatus(crew, 'sentinel', sentinel?.event === 'suite_failed' || sentinel?.event === 'error')
    },
    {
      id: 'sonar', metric: String(sonar.ready), unit: sonar.ready === 1 ? 'fix ready' : 'fixes ready',
      detail: sonar.held + ' held · ' + sonar.deferred + ' deferred · ' + sonar.total + ' triaged',
      ...laneStatus(crew, 'sonar', latest.sonar?.event === 'stale_scan')
    },
    {
      id: 'mutation', metric: kill ? n0(kill.killed) + '/' + n0(kill.total) : String(tests.ready), unit: kill ? 'mutants killed' : 'test drafts',
      detail: plural(tests.ready, 'test draft') + ' ready · ' + tests.held + ' held',
      ...laneStatus(crew, 'mutation')
    },
    {
      id: 'patrol', metric: batches + '/' + PATROL_BATCHES, unit: 'batches', progress: batches / PATROL_BATCHES,
      detail: patrolDetail,
      ...laneStatus(crew, 'patrol', ['mismatch', 'rejected'].includes(patrol.state), patrol.state === 'passed')
    }
  ]
  return cards.map(card => ({ ...agentById[card.id], progress: null, ...card }))
}

export function routeRows(crew, now) {
  return (crew.router?.routes ?? []).map(route => {
    const until = Date.parse(route.parkedUntil ?? '')
    const parked = Number.isFinite(until) && until > now
    return {
      id: route.id,
      parked,
      label: parked ? 'Parked · ' + (route.reason ?? 'cooldown') : 'Available',
      detail: parked ? 'Back in ' + duration(until - now) : 'Ready for the next call'
    }
  })
}

export function routerTotals(crew) {
  const usage = crew.router?.usage ?? {}
  const stats = crew.stats ?? {}
  return {
    calls: n0(usage.calls || stats.tirionCalls),
    tokensIn: n0(usage.inputTokens || stats.inputTokens),
    tokensOut: n0(usage.outputTokens || stats.outputTokens),
    cost: n0(usage.costUsd || stats.costUsd),
    failovers: n0(stats.failovers),
    kinds: stats.failoverKinds ?? []
  }
}

export function omegaFacts(crew) {
  const s = crew.stats ?? {}
  return [
    ['Durable checkpoints', num(s.omegaCheckpoints)],
    ['Workflow resumes', num(s.omegaResumes)],
    ['Shift restarts survived', num(s.resumes)],
    ['Downtime', duration(s.downtimeMs)],
    ['Longest silence', duration(s.maxGapMs)],
    ['Heartbeats', num(s.heartbeats)]
  ]
}

const where = issue => issue ? (issue.file ?? '') + (issue.line ? ':' + issue.line : '') : ''
const subject = d => d.issue ? where(d.issue) : d.file ?? 'sample/pricing.js'

// Which crew member a row belongs to. Repair/appeal/challenge are shared by three workflows: decide by payload.
export function agentOf(e) {
  const d = e.data ?? {}
  if (agentById[e.role]) return agentById[e.role]
  if (e.role === 'write' || e.role === 'tests') return agentById.mutation
  if (sonarRoles.has(e.role) || (d.issue && ['repair', 'appeal', 'challenge', 'release', 'shift'].includes(e.role))) return agentById.sonar
  if (d.file && ['appeal', 'challenge', 'release'].includes(e.role)) return agentById.mutation
  if (['repair', 'appeal', 'challenge', 'verify'].includes(e.role) || (e.role === 'release' && d.lane === 'patrol')) return agentById.patrol
  return { tirion: { name: 'Tirion', tone: 'gold' }, omega: { name: 'Omega', tone: 'violet' }, release: { name: 'Release', tone: 'blue' } }[e.role] ??
    { name: 'Shift', tone: 'blue' }
}

const handoffName = lane => agentById[lane]?.name ?? lane
const other = lane => lane === 'sonar' ? 'mutation' : 'sonar'

function shiftLine(event, d) {
  return {
    start: ['Night shift started', (d.hours ? d.hours + 'h shift · ' : '') + (d.lanes ?? []).length + ' lanes on duty'],
    resume: ['Shift restarted (boot ' + n0(d.boot) + ')', 'Back after ' + duration(d.gapMs) + ' offline · Omega resumes in-flight work'],
    cycle: ['Cycle ' + n0(d.index) + ' began', n0(d.remainingMin) + ' min remaining'],
    handoff: [handoffName(d.from) + ' handed off to ' + handoffName(other(d.from)), d.reason ?? 'No work due'],
    stopping: ['Shift stopping', 'Signal ' + (d.signal ?? 'received')],
    ended: ['Shift complete', plural(n0(d.cycles), 'cycle') + ' · ' + plural(n0(d.boots), 'boot')],
    finding: ['Sonar Fixer picked ' + (d.issue?.rule ?? 'an issue'), where(d.issue) + (d.issue?.severity ? ' · ' + d.issue.severity : '') + (d.attempt ? ' · attempt ' + d.attempt : '')]
  }[event]
}

function verifyLine(e, d) {
  if (e.event === 'equivalent') return ['Behavior matched on ' + num(d.checked) + ' contract baskets', 'Omega counterexample check']
  if (e.event === 'verified') return ['Isolated checks passed · ' + subject(d), 'Stage ' + (d.stage ?? 'tests')]
  if (d.witness) return ['Counterexample found', '$' + d.witness.input.subtotal + ' basket · $' + d.witness.before + ' became $' + d.witness.after]
  return ['Verification failed at ' + (d.stage ?? 'tests'), subject(d)]
}

function mutationLine(event, d) {
  return {
    coverage: ['Coverage measured · ' + n0(d.pct) + '%', num(d.linesHit) + ' of ' + num(d.linesFound) + ' lines across ' + plural(n0(d.files), 'file')],
    target: ['Mutation Hunter targeting ' + (d.file ?? 'a file'), plural(n0(d.uncovered), 'uncovered line') + (d.retry ? ' · retry' : '')],
    verified: ['Mutation Hunter: tests killed ' + n0(d.killed) + '/' + n0(d.total) + ' mutants', (d.file ?? '') + ' · score ' + Math.round(n0(d.score) * 100) + '%'],
    rejected: ['Mutation Hunter: tests rejected at ' + (d.stage ?? 'mutation'), (d.file ?? '') + (n0(d.total) ? ' · ' + n0(d.killed) + '/' + n0(d.total) + ' killed' : '')],
    skip: ['Mutation Hunter skipped ' + (d.file ?? 'a file'), d.reason ?? '']
  }[event]
}

function releaseLine(event, d) {
  const what = d.issue ? (d.issue.rule ?? '') + ' ' + where(d.issue) : d.file ? 'tests for ' + d.file : d.lane === 'patrol' ? 'patrol refactor' : 'draft'
  return {
    draft_ready: [d.issue ? 'Fix ready for review: ' + what : 'Test draft ready: ' + (d.file ?? ''), d.issue ? 'Reviewer ' + (d.verdict ?? 'approved') : n0(d.killed) + '/' + n0(d.total) + ' mutants killed'],
    held: ['Held ' + what, d.reason ?? 'Stopped at ' + (d.stage ?? 'review')],
    deferred: ['Deferred ' + what, (d.kind ? d.kind + ' · ' : '') + (d.retryAfter ? 'retry at ' + stamp(d.retryAfter) : 'will retry')]
  }[event]
}

function line(e) {
  const d = e.data ?? {}
  const { role, event } = e
  if (event === 'error') return [(agentOf(e).name) + ' error', d.message ?? 'See local log']
  if (role === 'shift') return shiftLine(event, d)
  if (role === 'scout' && event === 'main_moved') return ['Scout: main moved to ' + sha7(d.to), d.from ? 'from ' + sha7(d.from) : 'First snapshot of the night']
  if (role === 'scout' && event === 'started') return ['Scout reading pricing boundaries', 'Tirion scout for the patrol refactor']
  if (role === 'sentinel') return event === 'suite_passed' ? ['Sentinel: suite green · ' + n0(d.pass) + ' passed', 'on ' + sha7(d.sha)] : ['Sentinel: suite failed · ' + plural(n0(d.fail), 'failure'), 'on ' + sha7(d.sha)]
  if (role === 'sonar') return event === 'poll' ? ['SonarQube polled · ' + plural(n0(d.total), 'open issue'), 'Gate ' + (d.baseline ?? '?') + ' · rev ' + sha7(d.revision)] : event === 'stale_scan' ? ['Stale SonarQube scan blocked', 'Analysis does not match main'] : null
  if (role === 'triage') {
    if (event === 'plan') return ['Triage ranked ' + n0(d.selected) + ' of ' + n0(d.total) + ' issues', n0(d.retries) + ' retries · ' + n0(d.skipped) + ' skipped']
    if (event === 'router_cooldown') return ['Triage paused for Tirion cooldown', (d.kind ?? '') + ' · ' + n0(d.skipped) + ' issues wait']
    if (event === 'skip') return ['Triage skipped ' + where(d.issue), d.reason ?? '']
  }
  if (role === 'review' || role === 'finalReview') {
    if (event === 'approve') return ['Reviewer approved ' + where(d.issue), 'Risk ' + (d.risk ?? 'n/a')]
    if (event === 'request_changes') return ['Reviewer requested changes on ' + where(d.issue), 'Risk ' + (d.risk ?? 'n/a')]
    if (event === 'started') return [(role === 'finalReview' ? 'Final review of ' : 'Tirion reviewer inspecting ') + subject(d), 'Adversarial second opinion']
  }
  if (event === 'started' && role === 'repair') return ['Tirion repairing ' + subject(d), d.issue?.rule ?? 'Behavior-preserving refactor']
  if (event === 'started' && role === 'write') return ['Tirion writing tests for ' + subject(d), 'Mutation Hunter brief']
  if (role === 'appeal') return event === 'revising' ? ['Tirion revising after ' + (d.verdict === 'request_changes' ? 'reviewer feedback' : 'failed ' + (d.stage ?? 'checks')), subject(d)] : ['Appeal round on ' + subject(d), 'Revise only if needed']
  if (['challenge', 'reverify', 'verify'].includes(role)) return verifyLine(e, d)
  if (role === 'omega') {
    if (event === 'resume') return ['Omega resumed at ' + (d.next?.[0] ?? 'checkpoint'), subject(d)]
    if (event === 'finished') return ['Omega workflow complete', plural(n0(d.step), 'durable step') + (d.issue || d.file ? ' · ' + subject(d) : '')]
    if (event === 'checkpoint_reset' || event === 'journal_reset') return ['Omega reset a stale checkpoint', d.reason ?? subject(d)]
  }
  if (role === 'mutation') return mutationLine(event, d)
  if (role === 'patrol') {
    if (event === 'candidate') return ['Patrol refactor accepted', num(d.contractBaskets) + ' contract baskets matched']
    if (event === 'batch') return ['Patrol batch ' + (n0(d.index) + 1) + '/' + PATROL_BATCHES + ' clean', num(d.total) + ' baskets audited']
    if (event === 'mismatch') return ['Patrol found a price mismatch', d.witness ? '$' + d.witness.input.subtotal + ' basket · $' + d.witness.before + ' → $' + d.witness.after : 'Refactor held']
  }
  if (role === 'tirion') {
    if (event === 'call') return ['Tirion call · ' + (d.role ?? 'agent'), (d.model ?? d.route ?? '') + ' · ' + compact(d.inputTokens) + ' in / ' + compact(d.outputTokens) + ' out · ' + (n0(d.ms) / 1000).toFixed(1) + 's']
    if (event === 'failover') return ['Tirion route parked: ' + (d.kind ?? 'error'), (d.route ?? '') + (d.parkedUntil ? ' · until ' + stamp(d.parkedUntil) : '')]
  }
  if (role === 'release') return releaseLine(event, d)
  return null
}

const toneFor = e => {
  if (e.event === 'error' || ['suite_failed', 'mismatch', 'held', 'request_changes', 'rejected', 'failover', 'stale_scan'].includes(e.event)) return 'red'
  if (['draft_ready', 'approve', 'suite_passed', 'verified', 'equivalent', 'batch', 'candidate'].includes(e.event)) return 'green'
  if (['deferred', 'resume', 'stopping', 'router_cooldown'].includes(e.event)) return 'amber'
  return ''
}

export function describeEvent(e) {
  const agent = agentOf(e)
  const [title, detail] = line(e) ?? [e.role + ' · ' + e.event.replaceAll('_', ' '), '']
  return { agent: agent.name, tone: agent.tone, status: toneFor(e), title, detail }
}

// Newest first.
export function feed(crew, limit = 60) {
  return (crew.timeline ?? []).slice(-limit).reverse().map(e => ({ at: e.at, ...describeEvent(e) }))
}

// Tiny markdown subset: #/##/### headings, - bullets, paragraphs, **bold**, `code`, _emphasis_.
export function inline(text) {
  const parts = []
  const pattern = /\*\*([^*]+)\*\*|`([^`]+)`|(?<!\w)_([^_]+)_(?!\w)/g
  let cursor = 0
  for (const match of String(text).matchAll(pattern)) {
    if (match.index > cursor) parts.push({ type: 'text', text: text.slice(cursor, match.index) })
    if (match[1] !== undefined) parts.push({ type: 'strong', text: match[1] })
    else if (match[2] !== undefined) parts.push({ type: 'code', text: match[2] })
    else parts.push({ type: 'em', text: match[3] })
    cursor = match.index + match[0].length
  }
  if (cursor < text.length) parts.push({ type: 'text', text: text.slice(cursor) })
  return parts
}

// Line classifiers written without regular expressions to avoid backtracking on long lines.
function headingOf(row) {
  let level = 0
  while (level < row.length && row[level] === '#') level++
  if (level < 1 || level > 3 || (row[level] !== ' ' && row[level] !== '\t')) return null
  return [row, '#'.repeat(level), row.slice(level).trim()]
}

function bulletOf(row) {
  const body = row.trimStart()
  if ((body[0] !== '-' && body[0] !== '*') || (body[1] !== ' ' && body[1] !== '\t')) return null
  const rest = body.slice(1).trim()
  return rest ? [row, rest] : null
}

export function parseMarkdown(text) {
  const blocks = []
  let paragraph = null
  let list = null
  for (const raw of String(text ?? '').split('\n')) {
    const row = raw.trimEnd()
    const heading = headingOf(row)
    const bullet = bulletOf(row)
    if (!row.trim()) {
      paragraph = list = null
    } else if (heading) {
      paragraph = list = null
      blocks.push({ type: 'h' + heading[1].length, parts: inline(heading[2]) })
    } else if (bullet) {
      paragraph = null
      if (!list) blocks.push(list = { type: 'ul', items: [] })
      list.items.push(inline(bullet[1]))
    } else if (paragraph) {
      paragraph.parts.push({ type: 'break' }, ...inline(row))
    } else {
      list = null
      blocks.push(paragraph = { type: 'p', parts: inline(row) })
    }
  }
  return blocks
}

export function queueView(item, now = Date.now()) {
  const v = item.verification ?? {}
  const status = item.decision
    ? { label: item.decision.status === 'approved' ? 'Approved' : 'Rejected', tone: item.decision.status === 'approved' ? 'green' : 'red' }
    : {
        pending_approval: { label: 'Ready', tone: 'amber' },
        held: { label: 'Held', tone: 'red' },
        deferred: { label: item.retryAfter && Date.parse(item.retryAfter) > now ? 'Deferred · retry ' + stamp(item.retryAfter) : 'Deferred', tone: 'amber' },
        resolved_upstream: { label: 'Resolved upstream', tone: 'green' },
        merged: { label: 'Fixed in a combined draft', tone: 'green' }
      }[item.status] ?? { label: 'Held', tone: 'red' }
  if (item.kind === 'tests') {
    const score = v.total ? Math.round((v.killed / v.total) * 100) : 0
    return {
      kind: 'Mutation Hunter', tone: 'mint',
      title: item.testFile,
      subtitle: 'Tests for ' + item.file + (item.coverage === null || item.coverage === undefined ? '' : ' · coverage was ' + item.coverage + '%'),
      badge: { text: v.total ? 'Killed ' + v.killed + '/' + v.total + ' mutants · ' + score + '%' : 'Stopped at ' + v.stage, tone: v.ok ? 'green' : 'red' },
      notes: (v.survivors ?? []).map(s => 'Survivor · line ' + (s.line ?? '?') + ': ' + s.from + ' → ' + s.to),
      status, canDecide: item.status === 'pending_approval'
    }
  }
  const review = item.review
  const verdict = review?.verdict === 'approve' ? 'Reviewer approved' : review ? 'Reviewer requested changes' : 'Reviewer not reached'
  return {
    kind: 'Sonar Fixer', tone: 'peach',
    title: item.issue.rule + ' · ' + item.issue.file + ':' + (item.issue.line ?? '?'),
    subtitle: item.issue.severity + ' · ' + item.issue.message,
    badge: { text: verdict + (review?.risk ? ' · risk ' + review.risk : ''), tone: review?.verdict === 'approve' ? 'green' : review ? 'amber' : '' },
    notes: [review?.notes, item.verification?.ok ? '' : 'Verification stopped at ' + item.verification?.stage].filter(Boolean),
    status, canDecide: item.status === 'pending_approval'
  }
}

const newer = (a, b) => n0(b.started) > n0(a.started)
const planned = c => (c.deadline > n0(c.started) ? c.deadline - n0(c.started) : 0)
const longer = (a, b) => planned(b) > planned(a) || (planned(b) === planned(a) && newer(a, b))
const best = (list, better) => list.reduce((top, c) => (top && !better(top, c) ? top : c), null)

// Explicit id, then the newest running shift, then the newest ended shift with the longest plan, else the first.
export function pickCrew(crews, id, now = Date.now()) {
  const all = crews ?? []
  return all.find(c => c.id === id) ??
    best(all.filter(c => !c.ended && !isStopped(c, now)), newer) ??
    best(all.filter(c => c.ended), longer) ?? all[0] ?? null
}

export function heroStats(crew, queue) {
  const mine = (queue ?? []).filter(q => q.runId === crew.id)
  const ready = mine.filter(q => q.status === 'pending_approval' && !q.decision).length
  return [
    ['Restarts survived', num(crew.stats?.resumes)],
    ['Drafts ready', num(ready)],
    ['Tirion calls', num(routerTotals(crew).calls)],
    ['Baskets audited', compact(crew.patrol?.checked || crew.stats?.basketsChecked)]
  ]
}

// ---------- Morning report (pure) ----------

const SILENCE_LIMIT = 6 * MINUTE
const lanesReady = c => n0(c?.pending_approval)

export const when = (ms, timeZone = undefined) => Number.isFinite(ms) && ms > 0
  ? new Date(ms).toLocaleString('en-GB', { timeZone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  : '—'

const minutesText = ms => (n0(ms) / MINUTE).toFixed(1).replace(/\.0$/, '') + ' min'

function observedMs(crew) {
  const span = n0(crew.stats?.spanMs)
  if (span > 0) return span
  return Math.max(0, n0(crew.ended ?? lastBeat(crew)) - n0(crew.started))
}

export const draftsReady = crew => lanesReady(crew.sonar) + lanesReady(crew.tests)
const draftsHeld = crew => n0(crew.sonar?.held) + n0(crew.tests?.held)
const handoffCount = crew => n0(crew.stats?.handoffs?.published) || n0(crew.bus?.total)

// One line a person can read before coffee: "6.0 h unattended, 0 silent gaps over 6 min, 1 restart, 8 drafts ready".
export function morningVerdict(crew) {
  const stats = crew?.stats ?? {}
  const gap = n0(stats.maxGapMs)
  return [
    (observedMs(crew) / 3600000).toFixed(1) + ' h unattended',
    gap > SILENCE_LIMIT ? 'longest silence ' + minutesText(gap) : '0 silent gaps over 6 min',
    plural(n0(stats.resumes), 'restart'),
    plural(draftsReady(crew), 'draft') + ' ready'
  ].join(', ')
}

export function morningStatus(crew, now) {
  const time = shiftClock(crew, now)
  if (crew.ended) return { tone: 'green', label: 'Shift complete', endLabel: 'Ended', endAt: crew.ended }
  if (time.stopped) return { tone: 'red', label: 'Stopped early', endLabel: 'Last heartbeat', endAt: lastBeat(crew) }
  return { tone: 'amber', label: 'Running · ' + (time.remaining ? clock(time.remaining) + ' left' : 'wrapping up'), endLabel: 'Due', endAt: crew.deadline }
}

export function morningKpis(crew) {
  const stats = crew.stats ?? {}
  const mismatches = n0(stats.mismatches)
  return [
    { label: 'Drafts ready', value: num(draftsReady(crew)), tone: draftsReady(crew) ? 'amber' : '' },
    { label: 'Held', value: num(draftsHeld(crew)), tone: draftsHeld(crew) ? 'red' : '' },
    { label: 'Handoffs between agents', value: num(handoffCount(crew)), tone: '' },
    { label: 'Baskets audited', value: compact(crew.patrol?.checked || stats.basketsChecked), note: plural(mismatches, 'mismatch', 'mismatches'), tone: mismatches ? 'red' : 'green' },
    { label: 'Tirion calls', value: num(routerTotals(crew).calls), tone: '' },
    { label: 'Restarts survived', value: num(stats.resumes), tone: '' }
  ]
}

const itemReason = view => view.notes.length ? view.notes.join(' · ') : view.badge.text

// Everything a person should look at first: held and deferred items, failed handoffs, errors, restarts.
export function morningProblems(crew, queue = []) {
  const stats = crew.stats ?? {}
  const out = []
  const mine = (queue ?? []).filter(item => item.runId === crew.id && ['held', 'deferred'].includes(item.status) && !item.decision)
  for (const item of mine) {
    const view = queueView(item)
    out.push({ tone: view.status.tone, title: view.status.label.split(' · ')[0] + ' · ' + view.title, detail: itemReason(view) })
  }
  if (!mine.length) {
    const held = draftsHeld(crew)
    const deferred = n0(crew.sonar?.deferred) + n0(crew.tests?.deferred)
    if (held) out.push({ tone: 'red', title: plural(held, 'item') + ' held', detail: 'Open the run files for the reason.' })
    if (deferred) out.push({ tone: 'amber', title: plural(deferred, 'item') + ' deferred', detail: 'Tirion was unavailable. They retry on the next shift.' })
  }
  for (const task of crew.bus?.recent ?? []) {
    if (task.status === 'failed') out.push({ tone: 'red', title: 'Handoff failed · ' + task.type, detail: task.result?.reason ?? 'No reason recorded' })
  }
  for (const error of stats.errors ?? []) out.push({ tone: 'red', title: 'Error · ' + (error.role ?? 'shift'), detail: (error.at ? stamp(error.at) + ' ' : '') + (error.message ?? '') })
  if (n0(stats.resumes)) out.push({ tone: 'amber', title: 'Shift restarted ' + plural(n0(stats.resumes), 'time'), detail: duration(stats.downtimeMs) + ' offline · Omega resumed in-flight work' })
  if (n0(stats.failovers)) out.push({ tone: 'amber', title: 'Tirion failed over ' + plural(n0(stats.failovers), 'time'), detail: (stats.failoverKinds ?? []).join(', ') || 'Route parked' })
  if (['mismatch', 'rejected'].includes(crew.patrol?.state)) out.push({ tone: 'red', title: 'Patrol ' + crew.patrol.state, detail: crew.patrol.reason ?? 'The pricing refactor was held' })
  return out
}

// One line per handoff: who passed what to whom, and how it ended.
export function handoffRows(crew) {
  return (crew.bus?.recent ?? []).map(task => ({
    id: task.id,
    route: handoffName(task.from ?? 'supervisor') + ' → ' + handoffName(task.to ?? 'supervisor'),
    type: task.type,
    detail: task.cause || task.result?.reason || task.payload?.file || task.key || '',
    status: task.status,
    tone: { done: 'green', failed: 'red', claimed: 'amber', open: 'amber' }[task.status] ?? ''
  }))
}

export function handoffCounts(crew) {
  const byType = Object.keys(crew.bus?.byType ?? {}).length ? crew.bus.byType : crew.stats?.handoffs?.byType ?? {}
  return Object.entries(byType).map(([type, count]) => ({ type, count: n0(count) }))
}

export function proofRows(crew) {
  const stats = crew.stats ?? {}
  return [
    ['Observed', (observedMs(crew) / 3600000).toFixed(1) + ' h'],
    ['Longest silence', minutesText(stats.maxGapMs)],
    ['Heartbeats', num(stats.heartbeats)],
    ['Restarts survived', num(stats.resumes)],
    ['Downtime', minutesText(stats.downtimeMs)]
  ]
}
