// What could be done next. Pure functions: given what is known about the target app, list every job that makes sense
// right now, each with the signal that created it. Scout chooses among work for the three makers only (src/scout.mjs):
// a feature for Builder, SonarQube findings for Sonar Fixer, or a weak or unchecked module for Mutation Hunter. So nothing
// reaches the check room without passing the make room. What the check room confirms (a repair, or a rule against a fixed
// bug) follows by itself.
export const MAX_TRIES = 2
export const GOOD_SCORE = 0.9
const AGENT = { feature: 'builder', bugfix: 'fixer', sonar: 'sonar', tests: 'mutation', contract: 'keeper' }
const PER_KIND = 3
const TURNS = ['feature', 'sonar', 'tests']
export const MAKERS = { feature: 'builder', sonar: 'sonar', tests: 'mutation' }
const MAX_FINDINGS = 6
const SEVERITY = ['BLOCKER', 'CRITICAL', 'MAJOR', 'MINOR', 'INFO']

const triesOf = (history, key) => history.filter(job => job.key === key).length
const settled = (history, key) => history.some(job => job.key === key && ['accepted', 'clean', 'active'].includes(job.status))
const lastReason = (history, key) => history.findLast(job => job.key === key)?.reason ?? ''
const open = (history, key) => !settled(history, key) && triesOf(history, key) < MAX_TRIES

function make(history, kind, key, fields) {
  const attempt = triesOf(history, key) + 1
  return {
    id: `J${String(history.length + 1).padStart(3, '0')}`, kind, agent: AGENT[kind], key, attempt,
    files: [], criteria: [], module: null, signal: '', ...fields,
    data: { ...fields.data, ...(attempt > 1 ? { previousFailure: lastReason(history, key) } : {}) }
  }
}

function bugfix({ history, bugs }) {
  return bugs.filter(b => b.status === 'found' && open(history, 'fix:' + b.id)).map(bug => make(history, 'bugfix', 'fix:' + bug.id, {
    title: `Fix: ${bug.title}`, module: bug.module, files: [bug.module, bug.testFile].filter(Boolean),
    goal: `Fix the confirmed bug in ${bug.module}. ${bug.tests?.length ? 'These tests describe it and fail today: ' + bug.tests.join('; ') : 'Add a test that fails without your fix.'}`,
    signal: bug.contractId ? 'Saved code breaks a rule you approved' : 'A confirmed bug in saved code',
    data: { bugId: bug.id, bugs: bug.items ?? [], testFile: bug.testFile }
  }))
}

// A feature's acceptance criteria are its contract, just like the spec is for the first modules.
const criteriaOf = (backlog, module) => backlog.find(item => item.module === module)?.criteria ?? []

function contract({ history, bugs }) {
  return bugs.filter(b => b.status === 'fixed' && b.unfixedDir && !b.contractId && open(history, 'contract:' + b.id)).map(bug => make(history, 'contract', 'contract:' + bug.id, {
    title: `Draft a rule against: ${bug.title}`, module: bug.module, files: [bug.module], signal: 'This bug was just fixed and could come back',
    goal: `A bug in ${bug.module} was found and fixed. Draft one rule, with a test, that stops this whole kind of bug from coming back.`,
    data: { bugId: bug.id, bugs: bug.items ?? [], unfixedDir: bug.unfixedDir }
  }))
}

function feature({ history, backlog }) {
  return backlog.filter(item => open(history, item.id)).map(item => make(history, 'feature', item.id, {
    title: item.title, module: item.module, files: [item.module], criteria: item.criteria, signal: 'On the backlog',
    goal: `Build ${item.id}: ${item.title}, in ${item.module}, with tests.`, data: { backlogId: item.id }
  }))
}

const short = path => path.replace(/^shop\//, '')

function sonar({ history, sonarIssues, sonarFresh, hashes }) {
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
  }).filter(group => open(history, group.key))
  return groups.sort((a, b) => rank(a.picked[0]) - rank(b.picked[0]) || b.picked.length - a.picked.length || a.file.localeCompare(b.file)).map(group => make(history, 'sonar', group.key, {
    title: `Clear ${group.picked.length} SonarQube finding${group.picked.length === 1 ? '' : 's'} in ${short(group.file)}`,
    module: group.file, files: [group.file], goal: `Fix the listed SonarQube findings in ${group.file} without changing behaviour.`,
    signal: `SonarQube reports ${group.picked.map(i => i.severity.toLowerCase()).join(', ')}`,
    data: { findings: group.picked }
  }))
}

// Mutation Hunter gets a module when its tests miss planted bugs, when a teammate suspects a bug in it, or when nobody has
// carried it through the check room since it last changed. Bug Hunter then attacks the whole module.
function tests({ history, scores, hashes, checked, bugs, backlog }) {
  const jobs = Object.keys(hashes).map(module => {
    const score = scores[module]
    const weak = Boolean(score?.survivors.length) && score.score < GOOD_SCORE
    const suspected = bugs.find(bug => bug.status === 'noticed' && bug.module === module)
    if (!weak && !suspected && checked[module] === hashes[module]) return null
    return { module, score, weak, suspected, rank: suspected ? -1 : score?.score ?? 1, key: ['tests', module, hashes[module], weak ? score.score : 'inspect', ...(suspected ? [suspected.id] : [])].join(':') }
  })
  return jobs.filter(job => job && open(history, job.key)).sort((a, b) => a.rank - b.rank || a.module.localeCompare(b.module))
    .map(({ module, score, weak, suspected, key }) => make(history, 'tests', key, {
      title: suspected ? `Test a suspected bug in ${short(module)}` : weak ? `Strengthen the tests of ${short(module)}` : `Test ${short(module)} against its spec`,
      module, files: [module], criteria: criteriaOf(backlog, module),
      goal: weak ? `The tests of ${module} miss ${score.survivors.length} planted bugs. Write tests that catch them.`
        : `Compare the tests of ${module} with its contract, sentence by sentence, and write tests for what is not tested yet. If everything is covered, change nothing.`,
      signal: suspected ? `${suspected.foundBy} noticed it: ${suspected.title}` : weak ? `Its tests miss ${score.survivors.length} of ${score.total} planted bugs` : 'Nobody has checked it against its contract yet',
      data: {
        ...(weak ? { survivors: score.survivors, killed: score.killed, total: score.total } : { inspect: true }),
        ...(suspected ? { bugId: suspected.id, suspicion: { title: suspected.title, module, expected: suspected.expected, actual: suspected.actual } } : {})
      }
    }))
}

const PLANS = { feature, sonar, tests }

// Everything worth doing now. A module that is already being changed by a package in the system is left alone until then.
export function candidates(known) {
  const input = { backlog: [], history: [], sonarIssues: [], sonarFresh: false, scores: {}, hashes: {}, bugs: [], checked: {}, ...known }
  const busy = new Set(input.history.filter(job => job.status === 'active' && job.kind !== 'contract').map(job => job.module))
  const tried = kind => input.history.filter(job => job.kind === kind).length
  const free = jobs => jobs.filter(job => !busy.has(job.module))
  const turns = TURNS.toSorted((a, b) => tried(a) - tried(b)).flatMap(kind => free(PLANS[kind](input)).slice(0, PER_KIND))
  return [...free(bugfix(input)), ...contract(input), ...turns]
}

export const nextJob = known => candidates(known)[0] ?? null

// A repair or a rule follows from what the check room just confirmed. There is nothing to choose, so it starts at once.
export const followUp = options => options.find(job => !MAKERS[job.kind]) ?? null

// What Scout may choose from: work for a maker who is free. A maker with nothing in the system goes before one that already
// has a package on its way, so all three stay busy whenever there is work for them.
export function forMakers(options, { busy = [], onTheWay = [] } = {}) {
  const ready = options.filter(job => MAKERS[job.kind] && !busy.includes(job.agent))
  const idle = ready.filter(job => !onTheWay.includes(job.agent))
  return idle.length ? idle : ready
}
