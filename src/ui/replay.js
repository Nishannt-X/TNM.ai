// The replay of a past run: its log, played back on the same map as the live page. Every moment comes from the log
// (src/story.mjs). Waiting time is skipped; the clock shows when each thing really happened.
// Builds DOM nodes with createElement/textContent only: run data is never parsed as HTML.
import { h, robot } from './crew-view.js'
import { duration, stamp } from './crew-format.js'
import { dropdown } from './dropdown.js'
import { NIGHT_AGENTS, agentInfo, plural, sayStop } from './night-format.js'
import { renderStage } from './stage.js'

export const SPEEDS = [1, 2, 4]
export const BEAT_MS = 1900

const RULE = { proposed: 'Contract Keeper wrote a rule. It waits for a person', approved: 'A person approved the rule', rejected: 'A person rejected the rule', enforced: 'The rule now tests every change' }
const SHIFT = { start: 'The night starts', resume: 'The process was cut off, and it continued where it stopped', waiting: 'Tirion is unavailable, so the crew waits', stopping: 'The run was stopped', ended: 'The night is over' }
const END = { accepted: ['Saved to the night branch', 'green'], draft: ['The patch is ready for a person to review', 'green'], clean: ['No bug found', ''], held: ['Not good enough, so it was not saved', 'red'] }

// What one moment means, in plain words.
export function narrate(moment) {
  if (moment.kind === 'shift') return { text: SHIFT[moment.outcome] ?? 'The shift changed', tone: moment.outcome === 'resume' ? 'amber' : '' }
  if (moment.kind === 'rule') return { text: RULE[moment.outcome] ?? 'A rule changed', tone: moment.outcome === 'rejected' ? 'red' : moment.outcome === 'proposed' ? 'amber' : 'green' }
  if (moment.kind === 'bug') return moment.outcome === 'fixed' ? { text: 'A bug was found and fixed', tone: 'green' } : { text: 'A bug was proved in saved code', tone: 'red' }
  if (moment.kind === 'end') {
    const [text, tone] = END[moment.outcome] ?? END.held
    return { text, tone }
  }
  return sayStop(moment)
}

// The moments of one story, or of the whole run.
export function pickMoments({ moments = [], stories = [] }, id = 'all') {
  const story = stories.find(item => item.id === id)
  if (!story) return moments
  return moments.filter(moment => (moment.job && story.jobs.includes(moment.job)) || (moment.kind === 'rule' && story.rule && moment.title === story.rule))
}

// Where the job travels in this moment: from the stop before it, inside the same job.
function routeOf(moments, index) {
  const moment = moments[index]
  if (moment.kind === 'rule') return { proposed: ['keeper', 'you'], enforced: ['you', 'sentinel'] }[moment.outcome] ?? null
  if (moment.kind === 'end') return moment.outcome === 'accepted' || moment.outcome === 'draft' ? ['reviewer', 'branch'] : null
  if (moment.kind !== 'stop') return null
  const before = moments.slice(0, index).findLast(other => other.job === moment.job && other.kind === 'stop')
  if (!before || before.agent === moment.agent) return null
  return before.agent === 'scout' && moment.agent === 'keeper' ? ['fixer', 'keeper'] : [before.agent, moment.agent]
}

// The whole scene as it was after `index` moments, in the shape the live page uses.
export function sceneAt(run, moments, index) {
  const moment = moments[index]
  const past = moments.slice(0, index + 1)
  const stops = past.filter(item => item.kind === 'stop')
  // Others may have been at work at that same moment, in their own packages.
  const busy = new Set(moment ? moments.filter(item => item.kind === 'stop' && item.t >= moment.t && item.t - item.ms < moment.t).map(item => item.agent) : [])
  if (moment?.kind === 'stop') busy.add(moment.agent)
  const rules = new Map()
  for (const item of past) if (item.kind === 'rule') rules.set(item.title, item.outcome === 'enforced' ? 'approved' : item.outcome)
  const agents = NIGHT_AGENTS.map(({ id }) => {
    const visits = stops.filter(stop => stop.agent === id).length
    return { id, status: busy.has(id) ? 'working' : 'idle', accepted: visits, held: 0, metric: plural(visits, 'stop') }
  })
  const saved = past.filter((item, i) => item.kind === 'end' && (item.outcome === 'draft' || (item.outcome === 'accepted' && !past.slice(0, i).some(other => other.job === item.job && other.agent === 'keeper'))))
  return {
    id: run.id, version: 2, ended: null, agents, routes: [moment ? routeOf(moments, index) : null].filter(Boolean), active: moment?.kind === 'stop' ? [{ title: moment.title }] : [],
    jobs: saved.map(item => ({ id: item.job, status: 'accepted', kind: 'feature' })), contracts: [...rules].map(([title, status]) => ({ title, status }))
  }
}

// The stops this job has made so far.
export function pathAt(moments, index) {
  const job = moments[index]?.job
  if (!job) return []
  return moments.slice(0, index + 1).filter(item => item.job === job && item.kind === 'stop')
}

export function totals(moments, index) {
  const past = moments.slice(0, index + 1)
  const count = test => past.filter(test).length
  return {
    jobs: count(item => item.kind === 'stop' && item.at === 'plan'), saved: count(item => item.kind === 'end' && ['accepted', 'draft'].includes(item.outcome)),
    caught: count(item => item.kind === 'stop' && ['failed', 'confirmed', 'sent_back'].includes(item.outcome)), fixed: count(item => item.kind === 'bug' && item.outcome === 'fixed')
  }
}

// The next moment in this direction where something was caught, or the current one.
export function nextCatch(moments, index, step) {
  for (let i = index + step; i >= 0 && i < moments.length; i += step) {
    if (moments[i].kind === 'bug' || ['failed', 'confirmed', 'sent_back'].includes(moments[i].outcome)) return i
  }
  return index
}

const button = (doc, action, label, text, cls = 'button') => h(doc, 'button', { type: 'button', class: cls, 'data-do': action, 'aria-label': label }, text)

function marks(doc, moments) {
  const last = Math.max(1, moments.length - 1)
  return h(doc, 'div', { class: 'replayMarks', 'aria-hidden': 'true' }, moments.map((moment, i) => {
    const { tone } = narrate(moment)
    return tone && moment.kind !== 'shift' ? h(doc, 'i', { class: tone, style: `--x:${(i / last * 100).toFixed(2)}%` }) : null
  }))
}

// The parts that change with every moment.
export function renderMoment(doc, { run, moments, index, playing }) {
  const moment = moments[index]
  const said = narrate(moment)
  const sum = totals(moments, index)
  const number = (value, label) => h(doc, 'div', {}, h(doc, 'strong', { text: String(value) }), h(doc, 'span', { text: label }))
  const path = pathAt(moments, index)
  return h(doc, 'div', { class: 'replayNow', id: 'replayNow' },
    h(doc, 'div', { class: 'stage', id: 'stage', tabindex: '0', 'aria-label': 'The map at this moment' }, renderStage(doc, { crew: sceneAt(run, moments, index) })),
    h(doc, 'div', { class: 'replayStory', 'aria-live': playing ? 'off' : 'polite' },
      h(doc, 'div', { class: 'replayWhat ' + said.tone },
        h(doc, 'span', { class: 'replayFace ' + (moment.agent ? agentInfo(moment.agent).tone : ''), 'aria-hidden': 'true' }, moment.agent ? robot(doc, moment.agent) : null),
        h(doc, 'div', {},
          h(doc, 'p', { class: 'replayMeta', text: `${stamp(new Date(moment.t).toISOString())}, ${duration(Math.max(0, moment.t - moments[0].t))} in${moment.ms > 1000 ? `. This took ${duration(moment.ms)}` : ''}` }),
          h(doc, 'h3', { text: said.text }), moment.title ? h(doc, 'p', { class: 'replayJob', text: moment.title }) : null, moment.note ? h(doc, 'p', { class: 'replayNote', text: moment.note }) : null)),
      h(doc, 'div', { class: 'replaySums' }, number(sum.jobs, 'jobs started'), number(sum.caught, 'problems caught'), number(sum.fixed, 'bugs fixed'), number(sum.saved, 'saved'))),
    h(doc, 'ol', { class: 'trailSteps replayPath', 'aria-label': 'The stops of this job so far' }, path.map((stop, i) => h(doc, 'li', { class: 'trailStep ' + (i === path.length - 1 ? 'is-now' : 'is-done') },
      h(doc, 'span', { class: 'trailIcon ' + agentInfo(stop.agent).tone, 'aria-hidden': 'true' }, robot(doc, stop.agent)), h(doc, 'span', { class: 'trailName', text: agentInfo(stop.agent).name })))))
}

/** @param {any} doc @param {{ run: any, story: any, pick?: string, index?: number, playing?: boolean, speed?: number }} view */
export function renderReplay(doc, { run, story, pick = 'all', index = 0, playing = false, speed = 1 }) {
  const moments = pickMoments(story, pick)
  const heading = h(doc, 'div', { class: 'heading' }, h(doc, 'h1', { text: 'Replay' }), h(doc, 'div', { class: 'actions' }, h(doc, 'a', { class: 'button', href: '#runs', text: 'Back to History' })))
  if (!moments.length) return h(doc, 'div', { class: 'replayPage' }, heading, h(doc, 'section', { class: 'panel detail' }, h(doc, 'h2', { text: 'Nothing to play' }), h(doc, 'p', { text: 'The log of this run has no recorded steps.' })))
  const at = Math.min(index, moments.length - 1)
  const options = [{ value: 'all', label: 'The whole run' }, ...story.stories.map(item => ({ value: item.id, label: item.title, note: item.fixed ? 'fixed' : 'open' }))]
  return h(doc, 'div', { class: 'replayPage' }, heading,
    h(doc, 'section', { class: 'panel nightPanel replayPanel', style: `--beat:${Math.round(BEAT_MS / speed)}ms` },
      h(doc, 'div', { class: 'panelHead' },
        h(doc, 'div', {}, h(doc, 'h2', { text: run.name || run.id }), h(doc, 'p', { class: 'stageCaption', text: `Played from the log of this run. ${plural(moments.length, 'moment')} in ${duration(moments.at(-1).t - moments[0].t)}, with the waiting left out.` })),
        story.stories.length ? h(doc, 'div', { class: 'replayPick' }, h(doc, 'span', { text: 'Follow' }), dropdown(doc, { id: 'replayPick', label: 'Follow', value: pick, options })) : null),
      renderMoment(doc, { run, moments, index: at, playing }),
      h(doc, 'div', { class: 'replayBar' },
        button(doc, 'replayplay', playing ? 'Pause' : 'Play', playing ? 'Pause' : at === moments.length - 1 ? 'Play again' : 'Play', 'primary replayPlay'),
        h(doc, 'div', { class: 'replayTrack' }, marks(doc, moments),
          h(doc, 'input', { type: 'range', id: 'replayAt', min: '0', max: String(moments.length - 1), value: String(at), step: '1', 'aria-label': 'Moment', 'aria-valuetext': narrate(moments[at]).text })),
        h(doc, 'span', { class: 'replayCount', id: 'replayCount', text: `${at + 1} of ${moments.length}` }),
        button(doc, 'replayback', 'Previous problem', 'Previous problem'), button(doc, 'replaynext', 'Next problem', 'Next problem'),
        h(doc, 'div', { class: 'replaySpeed', role: 'group', 'aria-label': 'Speed' }, SPEEDS.map(value => h(doc, 'button', { type: 'button', 'data-do': 'replayspeed', 'data-speed': String(value), 'aria-pressed': String(value === speed), text: value + '×' }))))))
}
