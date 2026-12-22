// Scout's planning rules. Pure functions: given what is known about the target app, decide the next job.
//
//   1. A confirmed bug is fixed before anything else is started.
//   2. A bug another agent noticed is checked next, so nobody's observation is lost.
//   3. A fixed bug becomes a contract, so the same kind of bug cannot come back.
//   4. Otherwise the kinds of work take turns: the one tried least goes first, so every agent gets real work.
export const MAX_TRIES = 2
export const GOOD_SCORE = 0.9
const AGENT = { feature: 'builder', bughunt: 'hunter', bugfix: 'fixer', sonar: 'sonar', tests: 'mutation', contract: 'keeper' }
const TURNS = ['feature', 'bughunt', 'sonar', 'tests']
const MAX_FINDINGS = 6
const SEVERITY = ['BLOCKER', 'CRITICAL', 'MAJOR', 'MINOR', 'INFO']

const triesOf = (history, key) => history.filter(job => job.key === key).length
const settled = (history, key) => history.some(job => job.key === key && ['accepted', 'clean'].includes(job.status))
const lastReason = (history, key) => history.findLast(job => job.key === key)?.reason ?? ''

function open(history, key) {
  return !settled(history, key) && triesOf(history, key) < MAX_TRIES
}

function make(history, kind, key, fields) {
  const attempt = triesOf(history, key) + 1
  return {
    id: `J${String(history.length + 1).padStart(3, '0')}`, kind, agent: AGENT[kind], key, attempt,
    files: [], criteria: [], module: null, ...fields,
    data: { ...fields.data, ...(attempt > 1 ? { previousFailure: lastReason(history, key) } : {}) }
  }
}

function bugfix({ history, bugs }) {
  const bug = bugs.find(b => b.status === 'found' && open(history, 'fix:' + b.id))
  if (!bug) return null
  return make(history, 'bugfix', 'fix:' + bug.id, {
    title: `Fix: ${bug.title}`, module: bug.module, files: [bug.module, bug.testFile].filter(Boolean),
    goal: `Fix the confirmed bug in ${bug.module}. ${bug.tests?.length ? 'These tests describe it and fail today: ' + bug.tests.join('; ') : ''}`,
    data: { bugId: bug.id, bugs: bug.items ?? [], testFile: bug.testFile }
  })
}

// A feature's acceptance criteria are its contract, just like the spec is for the first modules.
const criteriaOf = (backlog, module) => backlog.find(item => item.module === module)?.criteria ?? []

function noticed({ history, bugs, hashes, backlog }) {
  const bug = bugs.find(b => b.status === 'noticed' && hashes[b.module] && open(history, 'check:' + b.id))
  return bug ? make(history, 'bughunt', 'check:' + bug.id, {
    title: `Check a suspected bug in ${short(bug.module)}`, module: bug.module, files: [bug.module], criteria: criteriaOf(backlog, bug.module),
    goal: `${bug.foundBy} suspects a bug in ${bug.module}. Confirm it with a failing test, or show that the code is right.`,
    data: { bugId: bug.id, suspicion: { title: bug.title, expected: bug.expected, actual: bug.actual } }
  }) : null
}

function contract({ history, bugs }) {
  const bug = bugs.find(b => b.status === 'fixed' && b.commit && !b.contractId && open(history, 'contract:' + b.id))
  return bug ? make(history, 'contract', 'contract:' + bug.id, {
    title: `Draft a rule against: ${bug.title}`, module: bug.module, files: [bug.module],
    goal: `A bug in ${bug.module} was found and fixed. Draft one rule, with a test, that stops this whole kind of bug from coming back.`,
    data: { bugId: bug.id, bugs: bug.items ?? [], fixCommit: bug.commit }
  }) : null
}

function feature({ history, backlog }) {
  const item = backlog.find(i => open(history, i.id))
  return item ? make(history, 'feature', item.id, {
    title: item.title, module: item.module, files: [item.module], criteria: item.criteria,
    goal: `Build ${item.id}: ${item.title}, in ${item.module}, with tests.`, data: { backlogId: item.id }
  }) : null
}

function bughunt({ history, hashes, backlog }) {
  const module = Object.keys(hashes).sort((a, b) => a.localeCompare(b)).map(m => [m, `hunt:${m}:${hashes[m]}`])
    .filter(([, key]) => open(history, key))
    .sort((a, b) => huntsOf(history, a[0]) - huntsOf(history, b[0]))[0]
  return module ? make(history, 'bughunt', module[1], {
    title: `Hunt for bugs in ${short(module[0])}`, module: module[0], files: [module[0]], criteria: criteriaOf(backlog, module[0]),
    goal: `Compare ${module[0]} with its contract and prove any real deviation with a failing test.`
  }) : null
}

const huntsOf = (history, module) => history.filter(job => job.kind === 'bughunt' && job.module === module).length
const short = path => path.replace(/^shop\//, '')

function sonar({ history, sonarIssues, sonarFresh, hashes }) {
  if (!sonarFresh) return null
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
  const group = groups.sort((a, b) => rank(a.picked[0]) - rank(b.picked[0]) || b.picked.length - a.picked.length || a.file.localeCompare(b.file))[0]
  return group ? make(history, 'sonar', group.key, {
    title: `Clear ${group.picked.length} SonarQube finding${group.picked.length === 1 ? '' : 's'} in ${short(group.file)}`,
    module: group.file, files: [group.file], goal: `Fix the listed SonarQube findings in ${group.file} without changing behaviour.`,
    data: { findings: group.picked }
  }) : null
}

function tests({ history, scores, hashes }) {
  const target = Object.entries(scores)
    .filter(([module, s]) => hashes[module] && s.score < GOOD_SCORE && s.survivors.length && open(history, `tests:${module}:${hashes[module]}:${s.score}`))
    .sort((a, b) => a[1].score - b[1].score || a[0].localeCompare(b[0]))[0]
  return target ? make(history, 'tests', `tests:${target[0]}:${hashes[target[0]]}:${target[1].score}`, {
    title: `Strengthen the tests of ${short(target[0])}`, module: target[0], files: [target[0]],
    goal: `The tests of ${target[0]} miss ${target[1].survivors.length} planted bugs. Write tests that catch them.`,
    data: { survivors: target[1].survivors, killed: target[1].killed, total: target[1].total }
  }) : null
}

const PLANS = { feature, bughunt, sonar, tests }

export function nextJob(known) {
  const input = { backlog: [], history: [], sonarIssues: [], sonarFresh: false, scores: {}, hashes: {}, bugs: [], ...known }
  const urgent = bugfix(input) ?? noticed(input) ?? contract(input)
  if (urgent) return urgent
  const tried = kind => input.history.filter(job => job.kind === kind).length
  const turns = TURNS.toSorted((a, b) => tried(a) - tried(b))
  for (const kind of turns) {
    const job = PLANS[kind](input)
    if (job) return job
  }
  return null
}
