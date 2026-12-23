// The side panel of one agent: who it is, what it is for, how its work is proved, and what it did tonight.
import { h, robot } from './crew-view.js'
import { agentBoard, agentResults, heroInfo, pickAgent } from './night-format.js'

const RECENT = 6

// Purpose and proof in plain words. These describe the rules the supervisor enforces (src/checks.mjs).
export const PURPOSE = {
  scout: ['Scout reads the backlog, the SonarQube scan, the test scores and the open bugs, then gives the most useful job to a maker who is free, and says why.', 'It can only choose from jobs that a real signal created, and only for Builder, Sonar Fixer and Mutation Hunter. Nothing reaches the check room without passing them.'],
  builder: ['Builder takes one feature from the backlog and builds it with tests, in its own copy of the shop.', 'Small bugs are planted in the new code, and the tests must catch at least 60% of them. If they are still weak, Mutation Hunter helps before the work moves on.'],
  sonar: ['Sonar Fixer clears findings from the real SonarQube scan without changing how the shop behaves.', 'Hiding a warning is not allowed, and SonarQube scans the branch again after the push.'],
  mutation: ['Mutation Hunter makes tests stronger. It gets small planted bugs that the tests missed and writes tests that notice them, also for work of its two neighbours.', 'The new tests must catch bugs that got away before, and it may only change tests.'],
  sentinel: ['Sentinel runs every test in a clean, sandboxed copy each time anyone changes something. It also saves accepted work to the night branch.', 'If anything fails, the work goes back to whoever changed it, with the exact failure. A bad commit is rolled back.'],
  hunter: ['Bug Hunter tries to break each change, and the older code around it, with inputs that nobody tested.', 'It must give the exact input, what the spec says and what really happened. If it finds nothing, it says so.'],
  reviewer: ['Reviewer runs every reported bug again and decides if it is real. It also decides if the change is good enough to save.', 'A real bug goes to Fixer. Other problems go back to the maker with the exact input that goes wrong.'],
  fixer: ['Fixer repairs the cause of each bug that Reviewer confirmed, while the work is still in the building.', 'It must add a test that fails on the code from before the fix. Then the work goes through the check room again.'],
  keeper: ['Contract Keeper turns each fixed bug into a rule in plain words. You approve it once on the Contracts page, and from then on every job must pass it.', 'The rule\'s test must fail on the code from before the fix.']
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
    h(doc, 'div', { class: 'drawerNumbers' }, number(`${agent.big}`, agent.unit || 'results'), number(String(agent.accepted + agent.held), 'times at work'), number(String(agent.held), 'sent back')),
    h(doc, 'h3', { text: 'What it is for' }), h(doc, 'p', { text: purpose }),
    h(doc, 'h3', { text: 'How its work is proved' }), h(doc, 'p', { text: proof }),
    h(doc, 'h3', { text: 'Latest work' }),
    results.rows.length ? h(doc, 'ol', { class: 'drawerJobs' }, results.rows.slice(0, RECENT).map(job => row(doc, crew, job))) : h(doc, 'p', { text: 'Nothing yet tonight.' }),
    results.rows.length > RECENT ? h(doc, 'button', { type: 'button', class: 'button', 'data-do': 'allresults', 'data-agent': agent.id, text: `See all ${results.rows.length} results` }) : null)
}
