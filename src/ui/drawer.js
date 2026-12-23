// The side panel of one agent: who it is, what it is for, how its work is proved, and what it did tonight.
import { h, robot } from './crew-view.js'
import { agentBoard, agentResults, heroInfo, pickAgent } from './night-format.js'

const RECENT = 6

// Purpose and proof in plain words. These describe the rules the supervisor enforces (src/checks.mjs).
export const PURPOSE = {
  scout: ['Scout reads the backlog, the SonarQube scan, the test scores and the open bugs, then picks the job that matters most right now. Proven bugs always go first.', 'It only uses a SonarQube finding while that file is unchanged since the scan.'],
  builder: ['Builder takes one feature from the backlog and builds it with tests, in its own copy of the shop.', 'Bugs are planted in the new code, and its tests must catch at least 60% of them.'],
  hunter: ['Bug Hunter compares the code with the written spec, looking for places where they disagree.', 'Every bug needs a test that fails today. If it finds nothing, it says so.'],
  fixer: ['Fixer repairs the cause of a proven bug.', 'The Bug Hunter\'s failing tests must pass, along with every other test.'],
  keeper: ['Contract Keeper turns a fixed bug into a rule in plain words, so that kind of bug cannot come back. You approve the rule once.', 'The rule\'s test must fail on the code from before the fix.'],
  sonar: ['Sonar Fixer clears findings from the real SonarQube scan without changing how the shop behaves.', 'Hiding a warning is not allowed, and SonarQube scans the branch again after the push.'],
  mutation: ['Mutation Hunter looks for bugs the tests would miss. It gets a list of small planted bugs and writes tests that notice them.', 'At least 40% of the listed bugs must now be caught, and only tests may change.'],
  reviewer: ['Reviewer tries to break every change before it is accepted. It works in a separate copy and runs its own experiments.', 'To send work back, it must give the exact input that goes wrong.'],
  sentinel: ['Sentinel commits accepted work to the night branch, tests the whole branch again and pushes it.', 'If anything fails after a commit, the commit is rolled back.']
}

function row(doc, crew, job) {
  return h(doc, 'li', { class: 'drawerJob' },
    h(doc, 'div', { class: 'drawerJobTop' }, h(doc, 'strong', { text: job.title }), h(doc, 'span', { class: 'status ' + job.statusTone, text: job.badge || job.statusLabel })),
    h(doc, 'p', { text: job.status === 'held' ? job.summary || job.proof : job.proof }),
    h(doc, 'div', { class: 'drawerJobFoot' }, h(doc, 'span', { text: 'Took ' + job.took }),
      job.canView ? h(doc, 'button', { type: 'button', class: 'link', 'data-do': 'nightpatch', 'data-run': crew.id, 'data-job': job.id, 'data-title': job.title, text: 'View change' }) : null))
}

export function drawerKey(crew, id) {
  const agent = agentBoard(crew).find(item => item.id === id)
  return JSON.stringify([crew.id, agent, agentResults(crew, id)?.rows.slice(0, RECENT).map(job => [job.id, job.status])])
}

export function renderDrawer(doc, { crew, id, now }) {
  const agent = agentBoard(crew).find(item => item.id === pickAgent(id))
  if (!agent) return null
  const results = agentResults(crew, agent.id)
  const [purpose, proof] = PURPOSE[agent.id]
  const number = (value, label) => h(doc, 'div', {}, h(doc, 'strong', { text: value }), h(doc, 'span', { text: label }))
  return h(doc, 'div', { class: 'drawerInner ' + (agent.working ? 'is-working' : 'is-idle'), 'data-agent': agent.id, 'data-key': drawerKey(crew, agent.id) },
    h(doc, 'div', { class: 'drawerTop' },
      h(doc, 'span', { class: 'drawerPad ' + agent.tone }, h(doc, 'span', { class: 'drawerBot' }, robot(doc, agent.id)), h(doc, 'span', { class: 'drawerShadow' })),
      h(doc, 'div', { class: 'drawerTitle' }, h(doc, 'h2', { id: 'drawerTitle', text: agent.name }), h(doc, 'p', { class: 'drawerState', text: agent.statusLabel })),
      h(doc, 'button', { type: 'button', class: 'iconButton', 'data-do': 'closedrawer', 'aria-label': 'Close' }, h(doc, 'span', { class: 'cross', 'aria-hidden': 'true' }))),
    h(doc, 'p', { class: 'drawerNow', text: agent.working ? agent.doing || heroInfo(crew, now).sentence : crew.ended ? 'The shift has ended.' : 'Waiting for its next job.' }),
    h(doc, 'div', { class: 'drawerNumbers' }, number(`${agent.big}`, agent.unit || 'results'), number(String(agent.accepted + agent.held), 'tried'), number(String(agent.held), 'sent back')),
    h(doc, 'h3', { text: 'What it is for' }), h(doc, 'p', { text: purpose }),
    h(doc, 'h3', { text: 'How its work is proved' }), h(doc, 'p', { text: proof }),
    h(doc, 'h3', { text: 'Latest work' }),
    results.rows.length ? h(doc, 'ol', { class: 'drawerJobs' }, results.rows.slice(0, RECENT).map(job => row(doc, crew, job))) : h(doc, 'p', { text: 'Nothing yet tonight.' }),
    results.rows.length > RECENT ? h(doc, 'button', { type: 'button', class: 'button', 'data-do': 'allresults', 'data-agent': agent.id, text: `See all ${results.rows.length} results` }) : null)
}
