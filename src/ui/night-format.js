// Pure formatting for the version 2 night crew pages. No DOM access: everything here is unit-tested in node.
import { ago, compact, duration, isStopped, morningStatus, num, shiftClock, stamp, when } from './crew-format.js'

export const DASH = '–'
export const STEPS = 3

// The eight agents, in the order the work flows.
export const NIGHT_AGENTS = [
  { id: 'scout', name: 'Scout', tone: 'violet', does: 'Finds the work and picks the next job' },
  { id: 'builder', name: 'Builder', tone: 'blue', does: 'Builds features from the backlog, with tests' },
  { id: 'hunter', name: 'Bug Hunter', tone: 'rose', does: 'Compares code with the spec and proves bugs with failing tests' },
  { id: 'fixer', name: 'Fixer', tone: 'gold', does: 'Makes the failing tests pass' },
  { id: 'sonar', name: 'Sonar Fixer', tone: 'peach', does: 'Clears real SonarQube findings' },
  { id: 'mutation', name: 'Mutation Hunter', tone: 'mint', does: 'Writes tests that catch planted bugs' },
  { id: 'reviewer', name: 'Reviewer', tone: 'cyan', does: 'Challenges every change before it is accepted' },
  { id: 'sentinel', name: 'Sentinel', tone: 'lime', does: 'Re-tests the night branch after every commit' }
]
const byId = Object.fromEntries(NIGHT_AGENTS.map(agent => [agent.id, agent]))
const OTHER = { id: 'crew', name: 'Crew', tone: 'blue' }
const DONE = ['accepted', 'clean']

const n0 = value => Number.isFinite(value) ? value : 0
const known = value => Number.isFinite(value)
const words = value => typeof value === 'string' ? value.trim() : ''
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value)

export const isNight = crew => !!crew && crew.version === 2
export const plural = (n, word, many = word + 's') => n + ' ' + (n === 1 ? word : many)
export const agentInfo = id => byId[id] ?? OTHER
export const shortSha = sha => typeof sha === 'string' && sha.length >= 7 ? sha.slice(0, 7) : ''

const lastBeat = crew => Date.parse(crew.lastHeartbeat ?? '') || crew.updated || 0

// ---------- Before and now ----------

const whole = value => String(Math.round(value))
const percent = value => Number(value.toFixed(1)) + '%'
const GATES = { OK: ['Passed', 1], ERROR: ['Failed', 0], WARN: ['Warning', 0], NONE: ['Not set', null] }
const gateName = value => {
  const gate = GATES[String(value ?? '').toUpperCase()]
  return gate ? gate[0] : words(value)
}
const gateRank = value => GATES[String(value ?? '').toUpperCase()]?.[1] ?? null

const STRIP = [
  { key: 'features', label: 'Features built', format: whole, goal: 'up' },
  { key: 'tests', label: 'Tests', format: whole, goal: 'up' },
  { key: 'coverage', label: 'Coverage', format: percent, goal: 'up' },
  { key: 'mutationScore', label: 'Planted bugs caught', format: value => Math.round(value * 100) + '%', goal: 'up' },
  { key: 'sonarIssues', label: 'Open SonarQube findings', format: whole, goal: 'down' },
  { key: 'gate', label: 'SonarQube gate', format: gateName, goal: 'gate' }
]

function compare(goal, before, now) {
  const a = goal === 'gate' ? gateRank(before) : before
  const b = goal === 'gate' ? gateRank(now) : now
  if (!known(a) || !known(b)) return 'unknown'
  if (a === b) return 'same'
  return (goal === 'down' ? b < a : b > a) ? 'better' : 'worse'
}

const showValue = (item, value) => {
  if (item.goal === 'gate') return words(value) ? gateName(value) : DASH
  return known(value) ? item.format(value) : DASH
}

// One tile per number: where the night started, where it is now, and whether that is better.
export function beforeNow(crew) {
  return STRIP.map(item => {
    const before = crew.before?.[item.key]
    const now = crew.now?.[item.key]
    return {
      key: item.key, label: item.label, before: showValue(item, before), now: showValue(item, now),
      tone: compare(item.goal, before, now)
    }
  })
}

// ---------- Counts ----------

export const acceptedJobs = crew => (crew.jobs ?? []).filter(job => job.status === 'accepted')
export const heldJobs = crew => (crew.jobs ?? []).filter(job => job.status === 'held')
const provedBugs = crew => (crew.bugs ?? []).filter(bug => bug.status === 'found' || bug.status === 'fixed')

function bugItems(bug) {
  const items = (bug.items ?? []).filter(isObject)
  return items.length ? items : [{ title: bug.title, expected: bug.expected, actual: bug.actual }]
}

export function counts(crew) {
  const proved = provedBugs(crew)
  const sum = list => list.reduce((total, bug) => total + bugItems(bug).length, 0)
  const fixed = sum(proved.filter(bug => bug.status === 'fixed'))
  const found = sum(proved)
  return { accepted: acceptedJobs(crew).length, held: heldJobs(crew).length, bugs: found, fixed, open: found - fixed }
}

// ---------- Now sentence ----------

// "work2" is the second round of work, "check1" the first round of checks, "review3" the third review.
export function stepOf(step) {
  const phase = ['work', 'check', 'review'].find(name => typeof step === 'string' && step.startsWith(name))
  const round = phase ? Number(step.slice(phase.length)) : NaN
  return phase && Number.isInteger(round) && round >= 1 && round <= STEPS ? { phase, round } : null
}

const PHASE_VERB = { work: 'is working on', check: 'is checking', review: 'is reviewing' }

export function nowSentence(crew, now) {
  const c = counts(crew)
  const last = (crew.timeline ?? []).at(-1)
  if (crew.ended) return `The shift is complete. ${plural(c.accepted, 'change')} accepted, ${c.held} sent back.`
  if (isStopped(crew, now)) return `The shift stopped early. The last sign of life was ${ago(Math.max(0, now - lastBeat(crew)))}.`
  if (last?.role === 'shift' && last.event === 'waiting') {
    const until = Date.parse(last.data?.until ?? last.data?.parkedUntil ?? last.data?.retryAfter ?? '')
    return 'Waiting for Tirion to come back' + (Number.isFinite(until) ? ', next try at ' + stamp(new Date(until).toISOString()) : '') + '.'
  }
  const current = crew.current
  if (current) {
    const step = stepOf(current.step)
    const who = step?.phase === 'review' ? 'Reviewer' : step?.phase === 'check' ? 'Sentinel' : agentInfo(current.agent).name
    const verb = PHASE_VERB[step?.phase ?? 'work']
    const title = words(current.title)
    return `${who} ${verb} ${title ? '"' + title + '"' : 'the next job'}${step ? `, step ${step.round} of ${STEPS}` : ''}.`
  }
  const busy = (crew.agents ?? []).find(agent => agent.status === 'working')
  if (busy) return `${agentInfo(busy.id).name} is working${words(busy.doing) ? ' on "' + words(busy.doing) + '"' : ''}.`
  if (last?.role === 'scout' && last.event === 'no_work') return 'No work is due right now. Scout will look again soon.'
  return crew.jobs?.length ? 'Scout is picking the next job.' : 'The crew is getting ready for its first job.'
}

// ---------- Agent board ----------

// A leading number becomes the big figure: "3 features built" is 3 over "features built".
export function splitMetric(metric) {
  const text = words(metric)
  const [first = '', ...rest] = text.split(' ')
  const number = first.endsWith('%') ? first.slice(0, -1) : first
  if (first && number && Number.isFinite(Number(number.replaceAll(',', '')))) return { big: first, unit: rest.join(' ') }
  return { big: text || DASH, unit: '' }
}

function fallbackMetric(id, crew) {
  const mine = (crew.jobs ?? []).filter(job => job.agent === id)
  const done = mine.filter(job => job.status === 'accepted')
  const sum = (list, key) => list.reduce((total, job) => total + n0(job[key]), 0)
  return {
    scout: plural((crew.jobs ?? []).length, 'job') + ' planned',
    builder: plural(done.length, 'feature') + ' built',
    hunter: plural(counts(crew).bugs, 'bug') + ' proved',
    fixer: plural(done.length, 'fix', 'fixes') + ' accepted',
    sonar: plural(sum(done, 'findings'), 'finding') + ' fixed',
    mutation: plural(sum(done, 'killed'), 'planted bug') + ' caught',
    reviewer: plural(heldJobs(crew).length, 'change') + ' sent back',
    sentinel: plural(acceptedJobs(crew).filter(job => job.commit).length, 'commit') + ' verified'
  }[id]
}

export function agentBoard(crew) {
  const supplied = new Map((crew.agents ?? []).map(agent => [agent.id, agent]))
  const jobs = crew.jobs ?? []
  return NIGHT_AGENTS.map(base => {
    const given = supplied.get(base.id)
    const mine = jobs.filter(job => job.agent === base.id)
    const done = mine.filter(job => DONE.includes(job.status)).length
    const working = !crew.ended && (given ? given.status === 'working' : crew.current?.agent === base.id)
    const accepted = given ? n0(given.accepted) : done
    const held = given ? n0(given.held) : mine.length - done
    return {
      id: base.id, name: base.name, tone: base.tone, does: words(given?.does) || base.does,
      working, statusLabel: working ? 'Working now' : 'Idle',
      doing: working ? words(given?.doing) || words(crew.current?.title) : '',
      ...splitMetric(words(given?.metric) || fallbackMetric(base.id, crew)),
      accepted, held, tally: `accepted ${accepted} · sent back ${held}`
    }
  })
}

// ---------- Accepted, bugs, sent back ----------

const finishedAt = job => n0(job.endedAt ?? job.startedAt)
const newestFirst = list => list.map((job, index) => ({ job, index }))
  .sort((a, b) => finishedAt(b.job) - finishedAt(a.job) || b.index - a.index).map(({ job }) => job)

export function commitUrl(crew, commit) {
  return crew.pr?.url && commit ? `${crew.pr.url}/commits/${commit}` : null
}

export function acceptedList(crew) {
  return newestFirst(acceptedJobs(crew)).map(job => {
    const agent = agentInfo(job.agent)
    return {
      id: job.id, title: words(job.title) || job.id, summary: words(job.summary), proof: words(job.proof) || 'All checks passed',
      agent: agent.id, agentName: agent.name, tone: agent.tone, commit: shortSha(job.commit), commitUrl: commitUrl(crew, job.commit),
      rounds: n0(job.rounds)
    }
  })
}

// Accepted work grouped by the agent that did it, in the order of the board.
export function acceptedByAgent(crew) {
  const list = acceptedList(crew)
  const ids = [...NIGHT_AGENTS.map(agent => agent.id), OTHER.id]
  return ids.map(id => {
    const jobs = list.filter(job => (byId[job.agent] ? job.agent : OTHER.id) === id)
    return { ...agentInfo(id), jobs }
  }).filter(group => group.jobs.length)
}

export function bugRows(crew) {
  return provedBugs(crew).flatMap(bug => bugItems(bug).map(item => ({
    title: words(item.title) || words(bug.title) || 'Untitled bug', module: words(bug.module),
    expected: words(item.expected) || words(bug.expected), actual: words(item.actual) || words(bug.actual),
    fixed: bug.status === 'fixed', label: bug.status === 'fixed' ? 'Fixed' : 'Open', tone: bug.status === 'fixed' ? 'green' : 'amber',
    foundBy: bug.foundBy ? agentInfo(bug.foundBy).name : ''
  })))
}

export function sentBack(crew) {
  return newestFirst(heldJobs(crew)).map(job => {
    const agent = agentInfo(job.agent)
    return {
      id: job.id, title: words(job.title) || job.id, agentName: agent.name, tone: agent.tone,
      reason: words(job.reason) || words(job.review?.notes) || 'No reason was recorded.',
      rounds: n0(job.rounds)
    }
  })
}

// ---------- Live feed ----------

function phaseOf(event) {
  const phase = ['work', 'check', 'review'].find(name => event.startsWith(name))
  const round = phase ? Number(event.slice(phase.length)) : NaN
  return phase && event.length === phase.length + 1 && round >= 1 && round <= STEPS ? { phase, round } : null
}

const titleOf = d => words(d.title) || words(isObject(d.job) ? d.job.title : d.job) || words(d.jobId) || ''
const agentIdOf = (e, d) => [e.role, d.agent, isObject(d.job) ? d.job.agent : null].find(id => byId[id]) ?? null
const join = parts => parts.filter(Boolean).join(' · ')
const countText = (value, word) => known(value) ? plural(value, word) : ''
const said = value => words(value).replaceAll('_', ' ')

function lineFor(e, d) {
  const { role, event } = e
  const phase = phaseOf(event)
  if (phase) return phaseLine(e, d, phase)
  if (role === 'shift') {
    return {
      start: ['green', 'The night shift started', known(d.hours) ? `Planned for ${plural(d.hours, 'hour')}` : ''],
      resume: ['amber', 'The shift restarted and picked up where it left off', join([known(d.boot) ? 'Restart ' + d.boot : '', known(d.gapMs) ? 'Offline for ' + duration(d.gapMs) : ''])],
      waiting: ['amber', 'Waiting for Tirion to come back', join([said(d.reason), known(d.waitMin) ? plural(d.waitMin, 'minute') : '', d.until ? 'Next try at ' + stamp(d.until) : ''])],
      ended: ['', 'The night shift ended', join([countText(d.cycles, 'cycle'), countText(d.boots, 'start')])]
    }[event] ?? null
  }
  if (role === 'scout') {
    return {
      planned: ['', 'Scout planned: ' + (titleOf(d) || 'the next job'), byId[d.agent ?? d.job?.agent] ? 'For ' + agentInfo(d.agent ?? d.job.agent).name : words(d.kind)],
      sonar_scan: ['', 'Scout checked SonarQube' + (known(d.open ?? d.issues ?? d.findings) ? ': ' + plural(d.open ?? d.issues ?? d.findings, 'open finding') : ''), d.gate ? 'Gate: ' + gateName(d.gate) : ''],
      no_work: ['', 'Scout found no work that is due', said(d.reason)]
    }[event] ?? null
  }
  if (role === 'tirion' && event === 'call') {
    const seconds = known(d.ms) ? (d.ms / 1000).toFixed(1) + 's' : ''
    return ['', 'Tirion call for ' + (said(d.role) || 'an agent'), join([d.model ?? d.route, known(d.inputTokens) || known(d.outputTokens) ? `${compact(d.inputTokens)} in, ${compact(d.outputTokens)} out` : '', seconds])]
  }
  if (role === 'release') return releaseLine(e, d)
  if (role === 'bus' && event === 'published') return busLine(d)
  if (role === 'sentinel') return sentinelLine(event, d)
  return null
}

function releaseLine(e, d) {
  const title = titleOf(d) || 'a job'
  return {
    accepted: ['green', 'Accepted: ' + title, words(d.proof) || words(d.summary)],
    held: ['red', 'Sent back: ' + title, words(d.reason) || said(d.stage)],
    clean: ['green', 'Nothing wrong found in ' + title, words(d.summary) || words(d.reason)]
  }[e.event] ?? null
}

function busLine(d) {
  const bug = isObject(d.bug) ? d.bug : { title: d.bug ?? d.title, expected: d.expected, actual: d.actual, module: d.module }
  const name = words(bug.title) || 'a bug'
  if (d.type === 'bug.noticed') return ['amber', 'Bug noticed: ' + name, words(bug.module)]
  if (d.type === 'bug.proved') {
    return ['red', 'Bug proved by a failing test: ' + name, words(bug.expected) || words(bug.actual) ? `Expected ${words(bug.expected) || 'something else'}, got ${words(bug.actual) || 'something else'}` : words(bug.module)]
  }
  return null
}

function sentinelLine(event, d) {
  const sha = shortSha(d.sha ?? d.commit)
  if (event === 'measured') {
    return ['', 'Sentinel measured the night branch', join([countText(d.tests, 'test'), known(d.coverage) ? percent(d.coverage) + ' coverage' : '', known(d.mutationScore) ? Math.round(d.mutationScore * 100) + '% of planted bugs caught' : ''])]
  }
  if (event === 'pushed') return ['green', 'Sentinel pushed ' + (sha || 'the latest commit'), words(d.branch) ? 'To ' + d.branch : 'To the night branch']
  if (event === 'ci') {
    const result = words(d.conclusion ?? d.status ?? d.state).toLowerCase()
    if (d.ok === true || ['success', 'passed', 'pass'].includes(result)) return ['green', 'CI passed' + (sha ? ' on ' + sha : ''), '']
    if (d.ok === false || ['failure', 'failed', 'fail', 'error'].includes(result)) return ['red', 'CI failed' + (sha ? ' on ' + sha : ''), said(d.reason)]
    return ['amber', 'CI is running' + (sha ? ' on ' + sha : ''), '']
  }
  if (event === 'reverted') return ['red', 'Sentinel reverted ' + (sha || 'the latest commit'), words(d.reason)]
  return null
}

const APPROVED = ['approve', 'approved', 'accept', 'accepted']
const REJECTED = ['request_changes', 'reject', 'rejected', 'send_back', 'held']

function phaseLine(e, d, { phase, round }) {
  const title = titleOf(d)
  if (phase === 'work') {
    const who = agentIdOf(e, d)
    const size = join([countText(d.files, 'file'), countText(d.lines, 'line'), known(d.added) || known(d.deleted) ? `+${n0(d.added)} -${n0(d.deleted)}` : ''])
    return ['', `${who ? agentInfo(who).name : 'The crew'} wrote round ${round}`, join([title, size])]
  }
  if (phase === 'check') {
    const ok = d.ok ?? d.passed ?? (known(d.fail) ? d.fail === 0 : undefined)
    const detail = join([said(d.stage), countText(d.pass, 'test') + (known(d.pass) ? ' passed' : ''), known(d.fail) && d.fail ? `${d.fail} failed` : '', words(d.reason)])
    if (ok === true) return ['green', `Checks passed on round ${round}`, detail]
    if (ok === false) return ['red', `Checks failed on round ${round}`, detail]
    return ['', `Checks ran on round ${round}`, detail]
  }
  const verdict = words(d.verdict).toLowerCase()
  const detail = join([d.risk ? 'Risk ' + d.risk : '', words(d.notes)])
  if (APPROVED.includes(verdict)) return ['green', `Reviewer approved round ${round}`, detail]
  if (REJECTED.includes(verdict)) return ['red', `Reviewer sent back round ${round}`, detail]
  return ['', `Reviewer looked at round ${round}`, detail]
}

// The chip names whoever the row is about.
function chipFor(e, d) {
  const phase = phaseOf(e.event)
  if (phase?.phase === 'check') return agentInfo('sentinel')
  if (phase?.phase === 'review') return agentInfo('reviewer')
  const id = agentIdOf(e, d)
  if (id) return agentInfo(id)
  return { shift: { name: 'Shift', tone: 'violet' }, tirion: { name: 'Tirion', tone: 'gold' } }[e.role] ?? OTHER
}

// Returns null for events the page has no sentence for.
export function describeNight(e) {
  if (!isObject(e) || typeof e.event !== 'string') return null
  const d = isObject(e.data) ? e.data : {}
  const line = lineFor(e, d)
  if (!line) return null
  const chip = chipFor(e, d)
  return { at: e.at, agent: chip.name, tone: chip.tone, status: line[0], title: line[1], detail: line[2] }
}

// Newest first.
export function nightFeed(crew, limit = 30) {
  return (crew.timeline ?? []).map(describeNight).filter(Boolean).slice(-limit).reverse()
}

// ---------- Hero and morning ----------

export function heroInfo(crew, now) {
  const time = shiftClock(crew, now)
  return { ...time, sentence: nowSentence(crew, now), prLabel: crew.pr ? 'Draft PR' + (crew.pr.number ? ' #' + crew.pr.number : '') : '' }
}

export function longestSilence(crew) {
  if (known(crew.silenceMs)) return crew.silenceMs
  if (n0(crew.stats?.maxGapMs) > 0) return crew.stats.maxGapMs
  const times = (crew.timeline ?? []).map(row => Date.parse(row.at)).filter(Number.isFinite)
  if (times.length < 2) return null
  return times.slice(1).reduce((gap, time, index) => Math.max(gap, time - times[index]), 0)
}

export function hoursObserved(crew, now) {
  const end = crew.ended ?? (isStopped(crew, now) ? lastBeat(crew) : now)
  return Math.max(0, end - n0(crew.started)) / 3600000
}

export function morningVerdict(crew, now) {
  const c = counts(crew)
  const hours = hoursObserved(crew, now).toFixed(1)
  const tests = [crew.before?.tests, crew.now?.tests]
  const parts = []
  if (!crew.ended && isStopped(crew, now)) parts.push('The shift stopped early.')
  if (!c.accepted) parts.push(crew.ended ? `The crew did not accept any changes in ${hours} hours.` : 'The crew has not accepted any changes yet.')
  else parts.push(`The crew ${crew.ended ? 'accepted' : 'has accepted'} ${plural(c.accepted, 'change')} in ${hours} hours${c.held ? ` and sent back ${c.held}` : ''}.`)
  if (c.bugs) parts.push(`It found ${plural(c.bugs, 'bug')} and fixed ${c.fixed}.`)
  if (tests.every(known)) parts.push(`Tests went from ${tests[0]} to ${tests[1]}.`)
  parts.push(crew.pr ? 'Nothing is merged until you merge the draft PR.' : 'Nothing has been merged.')
  return parts.join(' ')
}

export const whenText = ms => Number.isFinite(ms) && ms > 0 ? when(ms) : DASH

export function nightStatus(crew, now) {
  const status = morningStatus(crew, now)
  return { ...status, endText: whenText(status.endAt) }
}

// What went wrong or was left undone, in plain sentences.
export function notWorked(crew) {
  const rows = sentBack(crew).map(job => ({ tone: 'red', title: job.title, detail: job.reason + (job.rounds ? ` (${plural(job.rounds, 'round')})` : '') }))
  const stats = crew.stats ?? {}
  if (n0(stats.restarts)) rows.push({ tone: 'amber', title: `The supervisor restarted ${plural(n0(stats.restarts), 'time')}`, detail: 'It resumed from its saved steps.' })
  if (n0(stats.waits)) rows.push({ tone: 'amber', title: `Tirion was unavailable ${plural(n0(stats.waits), 'time')}`, detail: `${n0(stats.waitedMin)} minutes of waiting in total.` })
  return rows
}

export function proofFacts(crew, now) {
  const stats = crew.stats ?? {}
  const gap = longestSilence(crew)
  return [
    ['Ran unattended', hoursObserved(crew, now).toFixed(1) + ' hours'],
    ['Longest silence', gap === null ? DASH : duration(gap)],
    ['Heartbeats', num(stats.heartbeats)],
    ['Restarts survived', num(stats.restarts)],
    ['Omega checkpoints', num(stats.omegaCheckpoints)],
    ['Omega resumes', num(stats.omegaResumes)]
  ]
}
