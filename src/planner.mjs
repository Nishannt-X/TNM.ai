// What could be done next. Pure functions: given what is known about the target app, list every job that makes sense
// right now, each with the signal that created it. Scout then chooses (src/scout.mjs). The order here is only the
// fallback for when Scout cannot answer: finish what is broken first, then what other agents asked for, then let the
// kinds of work take turns.
export const MAX_TRIES = 2
export const GOOD_SCORE = 0.9
const AGENT = { feature: 'builder', bughunt: 'hunter', bugfix: 'fixer', sonar: 'sonar', tests: 'mutation', contract: 'keeper' }
const PER_KIND = 3
const MAX_BLOCKS = 2
const TURNS = ['feature', 'bughunt', 'sonar', 'tests']
const MAX_FINDINGS = 6
const SEVERITY = ['BLOCKER', 'CRITICAL', 'MAJOR', 'MINOR', 'INFO']

// A job that paused because other code was broken did not fail, so it does not use up a try, within reason.
function triesOf(history, key) {
  const mine = history.filter(job => job.key === key)
  const blocked = mine.filter(job => job.status === 'blocked').length
  return mine.length - Math.min(blocked, MAX_BLOCKS)
}
const settled = (history, key) => history.some(job => job.key === key && ['accepted', 'clean'].includes(job.status))
const lastReason = (history, key) => history.findLast(job => job.key === key)?.reason ?? ''

function open(history, key) {
  return !settled(history, key) && triesOf(history, key) < MAX_TRIES
}

// Bugs that nobody can work on any more must not hold up the jobs that wait for them.
function unresolved(bug, history) {
  if (!bug || !['noticed', 'found'].includes(bug.status)) return false
  return open(history, (bug.status === 'found' ? 'fix:' : 'check:') + bug.id)
}

// The bug a paused job waits for, or null when it can go on.
export function waitsFor(history, bugs, key) {
  const last = history.findLast(job => job.key === key)
  if (last?.status !== 'blocked') return null
  const bug = bugs.find(item => item.id === last.waitsFor)
  return unresolved(bug, history) ? bug : null
}

const signalFor = (history, key, signal) => history.findLast(job => job.key === key)?.status === 'blocked' ? 'It was paused by a bug in other code, and that is settled now' : signal

function make(history, kind, key, fields) {
  const attempt = triesOf(history, key) + 1
  return {
    id: `J${String(history.length + 1).padStart(3, '0')}`, kind, agent: AGENT[kind], key, attempt,
    files: [], criteria: [], module: null, ...fields, signal: signalFor(history, key, fields.signal ?? ''),
    data: { ...fields.data, ...(attempt > 1 ? { previousFailure: lastReason(history, key) } : {}) }
  }
}

function bugfix({ history, bugs }) {
  return bugs.filter(b => b.status === 'found' && open(history, 'fix:' + b.id)).map(bug => make(history, 'bugfix', 'fix:' + bug.id, {
    title: `Fix: ${bug.title}`, module: bug.module, files: [bug.module, bug.testFile].filter(Boolean),
    goal: `Fix the confirmed bug in ${bug.module}. ${bug.tests?.length ? 'These tests describe it and fail today: ' + bug.tests.join('; ') : ''}`,
    signal: waiting(history, bug) ? `A proven bug, and "${waiting(history, bug)}" is paused until it is fixed` : 'A proven bug in saved code',
    data: { bugId: bug.id, bugs: bug.items ?? [], testFile: bug.testFile }
  }))
}

const waiting = (history, bug) => history.findLast(job => job.status === 'blocked' && job.waitsFor === bug.id)?.title ?? ''

// A feature's acceptance criteria are its contract, just like the spec is for the first modules.
const criteriaOf = (backlog, module) => backlog.find(item => item.module === module)?.criteria ?? []

function noticed({ history, bugs, hashes, backlog }) {
  return bugs.filter(b => b.status === 'noticed' && hashes[b.module] && open(history, 'check:' + b.id)).map(bug => make(history, 'bughunt', 'check:' + bug.id, {
    title: `Check a suspected bug in ${short(bug.module)}`, module: bug.module, files: [bug.module], criteria: criteriaOf(backlog, bug.module),
    goal: `${bug.foundBy} suspects a bug in ${bug.module}. Confirm it with a failing test, or show that the code is right.`, askedBy: bug.foundBy,
    signal: `${bug.foundBy} noticed it: ${bug.title}${waiting(history, bug) ? `. "${waiting(history, bug)}" is paused until this is settled` : ''}`,
    data: { bugId: bug.id, suspicion: { title: bug.title, expected: bug.expected, actual: bug.actual } }
  }))
}

function contract({ history, bugs }) {
  return bugs.filter(b => b.status === 'fixed' && b.commit && !b.contractId && open(history, 'contract:' + b.id)).map(bug => make(history, 'contract', 'contract:' + bug.id, {
    title: `Draft a rule against: ${bug.title}`, module: bug.module, files: [bug.module], signal: 'This bug was just fixed and could come back',
    goal: `A bug in ${bug.module} was found and fixed. Draft one rule, with a test, that stops this whole kind of bug from coming back.`,
    data: { bugId: bug.id, bugs: bug.items ?? [], fixCommit: bug.commit }
  }))
}

function feature({ history, backlog, bugs }) {
  return backlog.filter(item => open(history, item.id) && !waitsFor(history, bugs, item.id)).map(item => make(history, 'feature', item.id, {
    title: item.title, module: item.module, files: [item.module], criteria: item.criteria, signal: 'On the backlog',
    goal: `Build ${item.id}: ${item.title}, in ${item.module}, with tests.`, data: { backlogId: item.id }
  }))
}

function bughunt({ history, hashes, backlog }) {
  return Object.keys(hashes).sort((a, b) => a.localeCompare(b)).map(m => [m, `hunt:${m}:${hashes[m]}`])
    .filter(([, key]) => open(history, key))
    .sort((a, b) => huntsOf(history, a[0]) - huntsOf(history, b[0]))
    .map(([module, key]) => make(history, 'bughunt', key, {
      title: `Hunt for bugs in ${short(module)}`, module, files: [module], criteria: criteriaOf(backlog, module),
      signal: huntsOf(history, module) ? 'It changed since it was last checked' : 'Nobody has checked it against its contract yet',
      goal: `Compare ${module} with its contract and prove any real deviation with a failing test.`
    }))
}

const huntsOf = (history, module) => history.filter(job => job.kind === 'bughunt' && job.module === module).length
const short = path => path.replace(/^shop\//, '')

function sonar({ history, sonarIssues, sonarFresh, hashes, bugs }) {
  if (!sonarFresh) return []
  const files = new Map()
  for (const issue of sonarIssues) {
    if (!hashes[issue.file]) continue
    files.set(issue.file, [...(files.get(issue.file) ?? []), issue])
  }
  const rank = issue => (SEVERITY.indexOf(issue.severity) + 6) % 6
  const groups = [...files].map(([file, issues]) => {
    const picked = issues.toSorted((a, b) => rank(a) - rank(b) || a.line - b.line).slice(0, MAX_FINDINGS)
    return { file, picked, key: `sonar:${file}:${picked.map(i => i.key).sort((a, b) => a.localeCompare(b)).join(',')}` }
  }).filter(group => open(history, group.key) && !waitsFor(history, bugs, group.key))
  return groups.sort((a, b) => rank(a.picked[0]) - rank(b.picked[0]) || b.picked.length - a.picked.length || a.file.localeCompare(b.file)).map(group => make(history, 'sonar', group.key, {
    title: `Clear ${group.picked.length} SonarQube finding${group.picked.length === 1 ? '' : 's'} in ${short(group.file)}`,
    module: group.file, files: [group.file], goal: `Fix the listed SonarQube findings in ${group.file} without changing behaviour.`,
    signal: `SonarQube reports ${group.picked.map(i => i.severity.toLowerCase()).join(', ')}`,
    data: { findings: group.picked }
  }))
}

function tests({ history, scores, hashes, requests, bugs }) {
  const keyOf = module => `tests:${module}:${hashes[module]}:${scores[module].score}`
  const asked = module => requests.findLast(r => r.to === 'mutation' && r.module === module && !r.done)
  return Object.entries(scores)
    .filter(([module, s]) => hashes[module] && s.survivors.length && (s.score < GOOD_SCORE || asked(module)) && open(history, keyOf(module)) && !waitsFor(history, bugs, keyOf(module)))
    .sort((a, b) => Number(Boolean(asked(b[0]))) - Number(Boolean(asked(a[0]))) || a[1].score - b[1].score || a[0].localeCompare(b[0]))
    .map(([module, score]) => make(history, 'tests', keyOf(module), {
      title: `Strengthen the tests of ${short(module)}`, module, files: [module], askedBy: asked(module)?.from,
      goal: `The tests of ${module} miss ${score.survivors.length} planted bugs. Write tests that catch them.`,
      signal: asked(module) ? `${asked(module).from} asked for it: ${asked(module).reason}` : `Its tests miss ${score.survivors.length} of ${score.total} planted bugs`,
      data: { survivors: score.survivors, killed: score.killed, total: score.total, ...(asked(module) ? { request: asked(module).reason } : {}) }
    }))
}

const PLANS = { feature, bughunt, sonar, tests }

// Everything worth doing now, in fallback order. A few per kind are enough for Scout to choose from.
export function candidates(known) {
  const input = { backlog: [], history: [], sonarIssues: [], sonarFresh: false, scores: {}, hashes: {}, bugs: [], requests: [], ...known }
  const tried = kind => input.history.filter(job => job.kind === kind).length
  const turns = TURNS.toSorted((a, b) => tried(a) - tried(b)).flatMap(kind => PLANS[kind](input).slice(0, PER_KIND))
  const asked = turns.filter(job => job.askedBy || job.signal.startsWith('It was paused'))
  const list = [...bugfix(input), ...noticed(input), ...contract(input), ...asked, ...turns.filter(job => !asked.includes(job))]
  return list.filter((job, i) => list.findIndex(other => other.key === job.key) === i)
}

export const nextJob = known => candidates(known)[0] ?? null
