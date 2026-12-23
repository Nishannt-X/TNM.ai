// Pure formatting for the version 2 night crew pages. No DOM access: everything here is unit-tested in node.
import { ago, compact, duration, isStopped, morningStatus, num, shiftClock, stamp, when } from './crew-format.js'

export const DASH = '–'
// Runs of the first version worked in at most three numbered rounds.
const ROUNDS = 3

// The nine agents, in the order the work flows.
export const NIGHT_AGENTS = [
  { id: 'scout', name: 'Scout', tone: 'violet', does: 'Finds the work and picks the next job' },
  { id: 'builder', name: 'Builder', tone: 'blue', does: 'Builds features from the backlog, with tests' },
  { id: 'hunter', name: 'Bug Hunter', tone: 'rose', does: 'Tries to break every change, and the code around it' },
  { id: 'fixer', name: 'Fixer', tone: 'gold', does: 'Repairs the bugs that the check room confirms' },
  { id: 'keeper', name: 'Contract Keeper', tone: 'orchid', does: 'Turns each fixed bug into a rule you approve once' },
  { id: 'sonar', name: 'Sonar Fixer', tone: 'peach', does: 'Clears real SonarQube findings' },
  { id: 'mutation', name: 'Mutation Hunter', tone: 'mint', does: 'Writes tests that catch planted bugs' },
  { id: 'reviewer', name: 'Reviewer', tone: 'cyan', does: 'Decides which reported bugs are real and what is good enough' },
  { id: 'sentinel', name: 'Sentinel', tone: 'lime', does: 'Runs every test, then saves accepted work' }
]
// No prototype: an id such as "constructor" from a log line must not find an agent.
const byId = Object.assign(Object.create(null), Object.fromEntries(NIGHT_AGENTS.map(agent => [agent.id, agent])))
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

// A drafted rule or a proved bug is accepted work with no commit. It counts for its agent, never as an accepted change.
const NO_COMMIT = { contract: 'Rule drafted', bughunt: 'Bug proved' }
export const badgeOf = job => (Object.hasOwn(NO_COMMIT, job?.kind) && !(job.kind === 'bughunt' && job.commit) ? NO_COMMIT[job.kind] : '')
export const changeJobs = crew => acceptedJobs(crew).filter(job => !badgeOf(job))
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
  return { accepted: changeJobs(crew).length, held: heldJobs(crew).length, bugs: found, fixed, open: found - fixed }
}

// ---------- Now sentence ----------

const DOING = { plan: 'is choosing', make: 'is working on', strengthen: 'is adding stronger tests to', check: 'is running every test on', hunt: 'is trying to break', judge: 'is judging', fix: 'is fixing a bug in' }

// Everything that is on its way through the crew right now.
export const onTheWay = crew => (crew.ended ? [] : crew.active ?? [])

// The stop this package is at right now, or null while it waits in line. Between two stops, Sentinel is saving the work.
export function hereNow(current) {
  if (!current || current.waiting) return null
  const last = (current.trail ?? []).at(-1)
  if (['commit', 'metrics'].includes(current.step)) return { agent: 'sentinel', at: 'save' }
  return last && byId[last.agent] && last.at !== 'plan' ? last : { agent: byId[current.agent] ? current.agent : null, at: 'make' }
}

const STOP_TEXT = {
  strengthen: { done: ['Mutation Hunter made the tests stronger', ''] },
  check: { passed: ['Sentinel ran every test and they pass', 'green'], failed: ['Sentinel found a failure and sent the work back', 'red'] },
  hunt: { found: ['Bug Hunter reports a possible bug', 'amber'], nothing: ['Bug Hunter tried to break it and could not', 'green'], unread: ['Bug Hunter gave no clear answer', 'amber'] },
  judge: { confirmed: ['Reviewer confirms that the bug is real', 'red'], approved: ['Reviewer approves', 'green'], sent_back: ['Reviewer is not satisfied and sends it back', 'red'], unread: ['Reviewer gave no clear answer and is asked again', 'amber'] },
  fix: { done: ['Fixer repaired the bug and added a test for it', ''] }
}
const PLANNED = { scout: 'Scout chose the next job', fixer: 'The fixed bug goes to Contract Keeper', reviewer: 'The confirmed bug goes to Fixer', keeper: 'A broken rule goes to Fixer' }
const MADE = { builder: 'Builder built it and wrote tests', sonar: 'Sonar Fixer cleaned up the code', mutation: 'Mutation Hunter wrote stronger tests', keeper: 'Contract Keeper wrote a rule', hunter: 'Bug Hunter inspected the code', fixer: 'Fixer repaired the bug' }

// One finished stop in plain words. The live page and the replay use the same sentences.
export function sayStop({ agent, at, outcome }) {
  if (at === 'plan') return { text: PLANNED[agent] ?? PLANNED.scout, tone: '' }
  const known = Object.hasOwn(STOP_TEXT, at) && Object.hasOwn(STOP_TEXT[at], outcome) ? STOP_TEXT[at][outcome] : null
  const [text, tone] = known ?? [Object.hasOwn(MADE, agent) ? MADE[agent] : agentInfo(agent).name + ' did its part', '']
  return { text, tone }
}

export function nowSentence(crew, now) {
  const c = counts(crew)
  const last = (crew.timeline ?? []).at(-1)
  if (crew.ended) return `The shift is complete. ${plural(c.accepted, 'change')} accepted, ${c.held} sent back.`
  if (isStopped(crew, now)) return `The shift stopped early. The last sign of life was ${ago(Math.max(0, now - lastBeat(crew)))}.`
  if (last?.role === 'shift' && last.event === 'waiting') {
    const until = Date.parse(last.data?.until ?? last.data?.parkedUntil ?? last.data?.retryAfter ?? '')
    return 'Waiting for Tirion to come back' + (Number.isFinite(until) ? ', next try at ' + stamp(new Date(until).toISOString()) : '') + '.'
  }
  const packages = onTheWay(crew)
  const atWork = packages.map(item => ({ here: hereNow(item), title: words(item.title) })).filter(item => item.here)
  if (atWork.length > 1) {
    const inLine = packages.length - atWork.length
    const names = [...new Set(atWork.map(item => agentInfo(item.here.agent).name))]
    const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names[0]
    return `${list} ${names.length > 1 ? 'are' : 'is'} working on ${plural(atWork.length, 'job')} at the same time${inLine ? `, and ${inLine} more ${inLine === 1 ? 'waits' : 'wait'} in line` : ''}.`
  }
  if (atWork.length) {
    const [{ here, title }] = atWork
    return `${agentInfo(here.agent).name} ${here.at === 'save' ? 'is saving' : DOING[here.at] ?? DOING.make} ${title ? '"' + title + '"' : 'the next job'}.`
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
    hunter: plural(counts(crew).bugs, 'bug') + ' confirmed',
    fixer: plural(done.length, 'fix', 'fixes') + ' accepted',
    keeper: plural(done.filter(job => job.kind === 'contract').length, 'rule') + ' drafted',
    sonar: plural(sum(done, 'findings'), 'finding') + ' fixed',
    mutation: plural(sum(done, 'killed'), 'planted bug') + ' caught',
    reviewer: plural(heldJobs(crew).length, 'change') + ' sent back',
    sentinel: plural(acceptedJobs(crew).filter(job => job.commit).length, 'commit') + ' verified'
  }[id]
}

const jobAt = (crew, id) => onTheWay(crew).find(item => hereNow(item)?.agent === id)

export function agentBoard(crew) {
  const supplied = new Map((crew.agents ?? []).map(agent => [agent.id, agent]))
  const jobs = crew.jobs ?? []
  return NIGHT_AGENTS.map(base => {
    const given = supplied.get(base.id)
    const mine = jobs.filter(job => job.agent === base.id)
    const done = mine.filter(job => DONE.includes(job.status)).length
    const working = !crew.ended && (given ? given.status === 'working' : Boolean(jobAt(crew, base.id)))
    const waiting = !working && !crew.ended && given?.status === 'waiting'
    const accepted = given ? n0(given.accepted) : done
    const held = given ? n0(given.held) : mine.filter(job => job.status === 'held').length
    return {
      id: base.id, name: base.name, tone: base.tone, does: words(given?.does) || base.does,
      working, statusLabel: working ? 'Working now' : waiting ? 'Waiting' : 'Idle',
      doing: working ? words(given?.doing) || words(jobAt(crew, base.id)?.title) : '',
      queue: onTheWay(crew).filter(item => item.waiting === base.id).length,
      ...splitMetric(words(given?.metric) || fallbackMetric(base.id, crew)),
      accepted, held, tally: `accepted ${accepted}, sent back ${held}`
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
    const badge = badgeOf(job)
    return {
      id: job.id, title: words(job.title) || job.id, summary: words(job.summary), proof: words(job.proof) || 'All checks passed',
      agent: agent.id, agentName: agent.name, tone: agent.tone, badge, commit: badge ? '' : shortSha(job.commit),
      commitUrl: badge ? null : commitUrl(crew, job.commit), rounds: n0(job.rounds)
    }
  })
}

// Time a job took, from its own start and end.
export function tookText(job) {
  const ms = n0(job.endedAt) - n0(job.startedAt)
  return known(job.startedAt) && known(job.endedAt) && ms >= 0 ? duration(ms) : DASH
}

const STATUS_TEXT = Object.assign(Object.create(null), { accepted: ['Accepted', 'green'], clean: ['Clean', 'green'], held: ['Held', 'red'] })
// Which jobs say something about an agent: its own work, everything Scout planned, what Reviewer judged, what Sentinel verified.
const SHOWN = Object.assign(Object.create(null), { scout: ['accepted', 'clean', 'held'], reviewer: ['accepted', 'held'], sentinel: ['accepted'] })

// One agent's results tonight: accepted, clean and held jobs, newest first.
export function agentResults(crew, id) {
  const base = byId[id]
  if (!base) return null
  const statuses = SHOWN[id] ?? ['accepted', 'clean', 'held']
  const own = id in SHOWN ? crew.jobs ?? [] : (crew.jobs ?? []).filter(job => job.agent === id)
  const rows = newestFirst(own.filter(job => statuses.includes(job.status))).map(job => {
    const badge = job.status === 'accepted' ? badgeOf(job) : ''
    const [label, tone] = STATUS_TEXT[job.status]
    return {
      id: job.id, title: words(job.title) || job.id, status: job.status, statusLabel: label, statusTone: tone,
      summary: words(job.summary) || (job.status === 'held' ? words(job.reason) || words(job.review?.notes) : ''),
      proof: words(job.proof) || (job.status === 'held' ? 'No proof was recorded.' : job.status === 'clean' ? 'Nothing wrong was found.' : 'All checks passed'),
      took: tookText(job), badge, commit: badge ? '' : shortSha(job.commit), commitUrl: badge ? null : commitUrl(crew, job.commit),
      canView: job.status === 'accepted'
    }
  })
  const tally = status => rows.filter(row => row.status === status).length
  return { id: base.id, name: base.name, tone: base.tone, does: base.does, rows, accepted: tally('accepted'), clean: tally('clean'), held: tally('held') }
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
  const round = phase ? Number(event.slice(phase.length)) : Number.NaN
  return phase && event.length === phase.length + 1 && round >= 1 && round <= ROUNDS ? { phase, round } : null
}

const titleOf = d => words(d.title) || words(isObject(d.job) ? d.job.title : d.job) || words(d.jobId) || ''
// A release row names its job by id; the job row knows which agent did it.
const jobIdOf = d => (typeof d.job === 'string' ? d.job : words(d.jobId))
const agentIdOf = (e, d, jobs = new Map()) => [e.role, d.agent, isObject(d.job) ? d.job.agent : null, jobs.get(jobIdOf(d))?.agent].find(id => byId[id]) ?? null
const join = parts => parts.filter(Boolean).join(' · ')
const countText = (value, word) => known(value) ? plural(value, word) : ''
const said = value => words(value).replaceAll('_', ' ')

function lineFor(e, d, jobs) {
  const { role, event } = e
  const phase = phaseOf(event)
  if (phase) return phaseLine(e, d, phase, jobs)
  const at = event.endsWith('_done') ? event.slice(0, -5) : ''
  if (byId[role] && Object.hasOwn(DOING, at)) {
    const { text, tone } = sayStop({ agent: role, at, outcome: d.outcome })
    return [tone, text, join([titleOf(d), words(d.notes)])]
  }
  if (role === 'shift') {
    return {
      start: ['green', 'The night shift started', known(d.hours) ? `Planned for ${plural(d.hours, 'hour')}` : ''],
      resume: ['amber', 'The shift restarted and picked up where it left off', join([known(d.boot) ? 'Restart ' + d.boot : '', known(d.gapMs) ? 'Offline for ' + duration(d.gapMs) : ''])],
      waiting: ['amber', 'Waiting for Tirion to come back', join([said(d.reason) || said(d.kind), known(d.waitMin) ? plural(d.waitMin, 'minute') : '', d.until ? 'Next try at ' + stamp(d.until) : ''])],
      ended: ['', 'The night shift ended', join([countText(d.cycles, 'cycle'), countText(d.boots, 'start')])]
    }[event] ?? null
  }
  if (role === 'scout') {
    return {
      planned: ['', (d.chosen ? 'Scout chose: ' : 'Scout planned: ') + (titleOf(d) || 'the next job'), words(d.reason) || (byId[d.agent ?? d.job?.agent] ? 'For ' + agentInfo(d.agent ?? d.job.agent).name : words(d.kind))],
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
  if (role === 'keeper') return keeperLine(event, d)
  if (role === 'sentinel') return sentinelLine(event, d)
  return null
}

// The Contract Keeper proposes a rule; the person approves or rejects it; the keeper then adds its test to the night branch.
function keeperLine(event, d) {
  const title = titleOf(d) || 'a rule'
  return {
    approved: ['green', 'You approved a rule: ' + title, ''],
    rejected: ['amber', 'You rejected a rule: ' + title, ''],
    enforced: ['green', 'Rule enforced on the night branch: ' + title, '']
  }[event] ?? null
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
  if (d.type === 'contract.proposed') return ['amber', 'Rule proposed, waiting for you: ' + (words(d.title) || 'a new rule'), words(d.summary)]
  const module = words(bug.module) ? ` (${words(bug.module)})` : ''
  if (d.type === 'bug.noticed') return ['amber', 'Someone noticed a possible bug', name + module]
  if (d.type === 'bug.fixed') return ['green', 'Bug found and fixed: ' + name, words(bug.module)]
  if (d.type === 'bug.proved') {
    return ['red', 'Bug confirmed in saved code: ' + name, words(bug.expected) || words(bug.actual) ? `Expected ${words(bug.expected) || 'something else'}, got ${words(bug.actual) || 'something else'}` : words(bug.module)]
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

function phaseLine(e, d, { phase, round }, jobs) {
  const title = titleOf(d)
  if (phase === 'work') {
    const who = agentIdOf(e, d, jobs)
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
function chipFor(e, d, jobs) {
  const phase = phaseOf(e.event)
  if (phase?.phase === 'check') return agentInfo('sentinel')
  if (phase?.phase === 'review') return agentInfo('reviewer')
  if (e.role === 'bus' && typeof d.type === 'string' && d.type.startsWith('contract.')) return agentInfo('keeper')
  const id = agentIdOf(e, d, jobs)
  if (id) return agentInfo(id)
  return { shift: { name: 'Shift', tone: 'violet' }, tirion: { name: 'Tirion', tone: 'gold' } }[e.role] ?? OTHER
}

// Returns null for events the page has no sentence for.
export function describeNight(e, jobs = new Map()) {
  if (!isObject(e) || typeof e.event !== 'string') return null
  const d = isObject(e.data) ? e.data : {}
  const line = lineFor(e, d, jobs)
  if (!Array.isArray(line)) return null
  const chip = chipFor(e, d, jobs)
  return { at: e.at, agent: chip.name, tone: chip.tone, status: line[0], title: line[1], detail: line[2] }
}

// Newest first.
export function nightFeed(crew, limit = 30) {
  const jobs = new Map((crew.jobs ?? []).map(job => [job.id, job]))
  // A settled job walks through its remaining rounds without doing anything. Those are not events.
  const real = row => {
    const round = phaseOf(String(row.event))?.round
    const id = isObject(row.data?.job) ? row.data.job.id : row.data?.job
    return !round || !jobs.has(id) || !known(jobs.get(id).rounds) || round <= jobs.get(id).rounds
  }
  return (crew.timeline ?? []).filter(real).map(row => describeNight(row, jobs)).filter(Boolean).slice(-limit).reverse()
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

// An agent id from a hash such as #crew/night2/fixer, or null.
export const pickAgent = id => (typeof id === 'string' && byId[id] ? id : null)

// ---------- Results through the night: one dot per job, one line for accepted changes ----------

const CHART = { left: 4, right: 4, top: 12, bottom: 12 }
const MIN_SPAN = 30 * 60000
const TICK_MINUTES = [10, 30, 60, 120, 180, 360]
const MAX_TICKS = 5
const round1 = value => Math.round(value * 10) / 10
const spot = (t, value, span, max) => ({
  x: round1(CHART.left + (100 - CHART.left - CHART.right) * t / span),
  y: round1(100 - CHART.bottom - (100 - CHART.top - CHART.bottom) * value / max)
})

export function resultsChart(crew, now) {
  const started = n0(crew.started)
  const timed = (crew.jobs ?? []).filter(job => STATUS_TEXT[job.status] && known(job.endedAt ?? job.startedAt))
    .map((job, index) => ({ job, index, t: Math.max(0, (job.endedAt ?? job.startedAt) - started) }))
    .sort((a, b) => a.t - b.t || a.index - b.index)
  const end = crew.ended ? n0(crew.ended) - started : Math.max(0, n0(now) - started)
  const span = Math.max(timed.at(-1)?.t ?? 0, end, MIN_SPAN)
  const total = timed.filter(({ job }) => job.status === 'accepted' && !badgeOf(job)).length
  const max = Math.max(1, total)
  let level = 0
  const steps = [spot(0, 0, span, max)]
  const dots = timed.map(({ job, t }) => {
    const change = job.status === 'accepted' && !badgeOf(job)
    if (change) {
      steps.push(spot(t, level, span, max))
      level++
      steps.push(spot(t, level, span, max))
    }
    const agent = agentInfo(job.agent)
    const verdict = job.status === 'accepted' ? (badgeOf(job) || 'accepted').toLowerCase() : job.status === 'held' ? 'sent back' : 'clean'
    return {
      id: job.id, ...spot(t, level, span, max), agent: agent.id, name: agent.name, tone: agent.tone, held: job.status === 'held',
      label: `${agent.name}, ${words(job.title) || job.id}, ${verdict} after ${duration(t)}`
    }
  })
  steps.push(spot(span, level, span, max))
  const ticks = []
  const step = (TICK_MINUTES.find(minutes => span / (minutes * 60000) <= MAX_TICKS) ?? 720) * 60000
  for (let t = 0; t <= span; t += step) ticks.push({ x: spot(t, 0, span, max).x, label: t === 0 ? 'Start' : duration(t) })
  const used = [...new Map(dots.map(dot => [dot.agent, { id: dot.agent, name: dot.name, tone: dot.tone }])).values()]
  return {
    empty: !dots.length, dots, steps: steps.map(point => point.x + ',' + point.y).join(' '), ticks, max, total, legend: used,
    base: spot(0, 0, span, max).y, top: spot(0, max, span, max).y,
    summary: dots.length ? `${plural(total, 'accepted change')} from ${plural(dots.length, 'job')} in ${duration(span)}` : 'No results yet. Each job appears here when it finishes.'
  }
}

// ---------- Contracts: rules a person approves once ----------

// "Enforced since <commit>", "Joins at the next cycle", or the note that says why it could not be enforced.
export function ruleState(contract) {
  const commit = Object.values(isObject(contract.commits) ? contract.commits : {}).map(shortSha).find(Boolean)
  if (commit) return { label: 'Enforced since ' + commit, tone: 'green' }
  if (words(contract.note)) return { label: words(contract.note), tone: 'amber' }
  return { label: 'Joins at the next cycle', tone: '' }
}

function contractRow(contract) {
  const state = contract.status === 'approved' ? ruleState(contract)
    : contract.status === 'rejected' ? { label: 'Rejected', tone: 'red' } : { label: 'Waiting for you', tone: 'amber' }
  return {
    id: contract.id, status: contract.status, title: words(contract.title) || 'Untitled rule', rule: words(contract.rule), why: words(contract.why),
    proof: words(contract.proof), module: words(contract.module), run: words(contract.run), jobId: words(contract.jobId),
    canView: !!(words(contract.run) && words(contract.jobId)), stateLabel: state.label, stateTone: state.tone
  }
}

export function contractGroups(contracts) {
  const rows = (Array.isArray(contracts) ? contracts : []).filter(item => isObject(item) && typeof item.id === 'string').map(contractRow)
  return {
    all: rows, waiting: rows.filter(row => row.status === 'proposed'), approved: rows.filter(row => row.status === 'approved'),
    rejected: rows.filter(row => row.status === 'rejected')
  }
}

export const CONTRACT_NOTE = 'Approve once, and every later change must pass its test, tonight and on later nights.'

// ---------- Trails: which agents handled each job, and how it ended ----------

const TRAIL_LIMIT = 8
function endOf(job) {
  if (job.status === 'held') return { text: 'Not accepted', tone: 'red', saved: false }
  if (job.status === 'clean') return { text: 'No bug found', tone: '', saved: false }
  if (job.kind === 'bughunt' && !job.commit) return { text: 'Bug proved, goes to Fixer', tone: 'amber', saved: false }
  if (job.kind === 'contract') return { text: 'Rule waits for you', tone: 'amber', saved: false }
  return { text: n0(job.bugs) ? `Saved, ${plural(job.bugs, 'bug')} fixed` : 'Saved', tone: 'green', saved: true }
}

const OUTCOME = { passed: 'tests pass', failed: 'tests fail', found: 'reports a bug', nothing: 'no bug', confirmed: 'bug is real', approved: 'approved', sent_back: 'sent back', unread: 'no answer' }
const stepsOf = trail => trail.filter(stop => byId[stop.agent]).map(stop => ({
  id: stop.agent, state: stop.outcome ? 'done' : 'now', note: OUTCOME[stop.outcome] ?? '', tone: sayStop(stop).tone, title: words(stop.note)
}))

// Jobs of the first version kept no list of stops, only who worked on them.
const oldSteps = job => ['scout', job.agent, 'sentinel', ...(job.review ? ['reviewer'] : [])].map(id => ({ id, state: 'done', note: '', tone: '', title: '' }))

// The newest jobs, the running one first, with every stop each of them really made.
export function trails(crew, limit = TRAIL_LIMIT) {
  const rows = newestFirst(crew.jobs ?? []).filter(job => byId[job.agent] && STATUS_TEXT[job.status]).slice(0, limit).map(job => {
    const end = endOf(job)
    const steps = [...(job.trail?.length ? stepsOf(job.trail) : oldSteps(job)), ...(end.saved ? [{ id: 'branch', state: 'done', note: '', tone: '', title: '' }] : [])]
    return { id: job.id, title: words(job.title) || job.id, why: words(job.why), current: false, end: end.text, tone: end.tone, steps }
  })
  const running = onTheWay(crew).filter(item => item.trail?.length).map(item => ({
    id: item.jobId, title: words(item.title), why: words(item.trail[0].note), current: true, end: item.waiting ? 'Waits for ' + agentInfo(item.waiting).name : 'In progress', tone: 'amber', steps: stepsOf(item.trail)
  }))
  return [...running, ...rows].slice(0, limit)
}

// ---------- Is anything running? ----------

// The one fact the top bar always shows: the run that is alive right now, or that nothing is.
export function runningNow(crews, now) {
  const live = (crews ?? []).filter(crew => !crew.ended && !isStopped(crew, now)).sort((a, b) => b.started - a.started)[0]
  if (!live) return { live: false, label: 'Nothing is running', href: '#runs' }
  const { left } = shiftClock(live, now)
  return { live: true, label: `Running: ${live.name || live.id}`, left, href: '#crew/' + live.id }
}
