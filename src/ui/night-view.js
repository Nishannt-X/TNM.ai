// Night Shift pages for version 2 crews. Builds DOM nodes with createElement/textContent only: run data is never parsed as HTML.
import { pulse, stamp } from './crew-format.js'
import { h, picker, renderMarkdown, robot } from './crew-view.js'
import {
  DASH, acceptedByAgent, acceptedList, agentBoard, beforeNow, bugRows, counts, heroInfo, morningVerdict, nightFeed, nightStatus, notWorked,
  plural, proofFacts, sentBack, whenText
} from './night-format.js'

const VISIBLE_CHANGES = 8
const COLLAPSE_AFTER = 3

const tag = (doc, text, tone = '') => h(doc, 'span', { class: 'tag ' + tone }, h(doc, 'i'), text)
const fact = (doc, label, value) => h(doc, 'div', { class: 'fact' }, label, h(doc, 'strong', { text: value }))
const panel = (doc, cls, title, badge, ...kids) => h(doc, 'section', { class: 'panel nightPanel ' + cls },
  h(doc, 'div', { class: 'panelHead' }, h(doc, 'h2', { text: title }), badge), ...kids)

function link(doc, props) {
  return h(doc, 'a', { target: '_blank', rel: 'noopener noreferrer', ...props })
}

// ---------- Shared pieces ----------

function strip(doc, crew) {
  return h(doc, 'section', { class: 'nightStrip', 'aria-label': 'Before and now' },
    beforeNow(crew).map(item => h(doc, 'div', { class: 'bn ' + item.tone, role: 'group', 'aria-label': `${item.label}: ${item.before} to ${item.now}` },
      h(doc, 'small', { text: item.label }),
      h(doc, 'div', { class: 'bnValues' },
        h(doc, 'span', { class: 'from', text: item.before }),
        h(doc, 'span', { class: 'arrow', 'aria-hidden': 'true', text: '→' }),
        h(doc, 'strong', { class: 'to', text: item.now })))))
}

function changeButton(doc, crew, job) {
  return h(doc, 'button', { class: 'button', 'data-do': 'nightpatch', 'data-run': crew.id, 'data-job': job.id, 'data-title': job.title, text: 'View change' })
}

function commitLink(doc, job) {
  if (!job.commit) return null
  return job.commitUrl ? link(doc, { class: 'commit', href: job.commitUrl, text: job.commit, title: 'Open this commit on GitHub' })
    : h(doc, 'code', { class: 'commit', text: job.commit })
}

function changeItem(doc, crew, job, withAgent = true) {
  return h(doc, 'li', { class: 'nightItem tone-' + job.tone, 'data-job': job.id },
    h(doc, 'div', { class: 'itemTop' },
      withAgent ? h(doc, 'span', { class: 'chip ' + job.tone, text: job.agentName }) : null,
      h(doc, 'strong', { class: 'itemTitle', text: job.title })),
    job.summary ? h(doc, 'p', { class: 'itemSummary', text: job.summary }) : null,
    h(doc, 'p', { class: 'itemProof' }, h(doc, 'b', { text: 'Proof: ' }), job.proof),
    h(doc, 'div', { class: 'itemFoot' }, commitLink(doc, job), changeButton(doc, crew, job)))
}

function bugList(doc, crew) {
  const rows = bugRows(crew)
  if (!rows.length) return h(doc, 'p', { class: 'empty', text: 'No bugs have been proved yet.' })
  return h(doc, 'ul', { class: 'bugList' }, rows.map(row => h(doc, 'li', { class: 'bugRow ' + (row.fixed ? 'fixed' : 'open') },
    h(doc, 'div', { class: 'bugTop' }, h(doc, 'strong', { text: row.title }), tag(doc, row.label, row.tone)),
    h(doc, 'div', { class: 'bugPair' },
      h(doc, 'div', { class: 'exp' }, h(doc, 'small', { text: 'Expected' }), h(doc, 'span', { text: row.expected || DASH })),
      h(doc, 'div', { class: 'act' }, h(doc, 'small', { text: 'Actual' }), h(doc, 'span', { text: row.actual || DASH }))),
    row.module || row.foundBy ? h(doc, 'small', { class: 'bugMeta', text: [row.module, row.foundBy ? 'Found by ' + row.foundBy : ''].filter(Boolean).join(' · ') }) : null)))
}

// ---------- Night Shift page ----------

function hero(doc, crew, now) {
  const info = heroInfo(crew, now)
  const signal = pulse(crew, now)
  return h(doc, 'section', { class: 'hero crewHero nightHero' },
    h(doc, 'div', { class: 'scene' }),
    h(doc, 'div', { class: 'heroText' },
      h(doc, 'div', { class: 'row' },
        h(doc, 'span', { class: 'pulse ' + signal.tone, id: 'nightPulse', title: signal.detail }, h(doc, 'i'), h(doc, 'b', { id: 'nightPulseLabel', text: signal.label })),
        h(doc, 'span', { class: 'runName', text: crew.name }),
        crew.target ? h(doc, 'span', { class: 'cycle', text: crew.target }) : null),
      h(doc, 'h2', { text: 'Night shift' }),
      h(doc, 'div', { class: 'clockRow' },
        h(doc, 'strong', { id: 'nightElapsed', text: info.big }),
        h(doc, 'span', { id: 'nightOf', text: info.of }),
        h(doc, 'span', { class: 'left', id: 'nightLeft', text: info.left })),
      h(doc, 'div', { class: 'shiftBar', role: 'progressbar', 'aria-label': 'Shift progress', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(info.pct) },
        h(doc, 'i', { id: 'nightBar', style: '--p:' + info.pct.toFixed(2) + '%' })),
      h(doc, 'p', { class: 'nowLine', id: 'nightNow', text: info.sentence }),
      crew.pr
        ? link(doc, { class: 'button glass prLink', href: crew.pr.url, text: info.prLabel + ' on GitHub' })
        : h(doc, 'span', { class: 'tag prLink', text: crew.branch ? 'Branch ' + crew.branch + ', no draft PR yet' : 'No draft PR yet' })))
}

function card(doc, agent) {
  return h(doc, 'li', { class: 'nightCard ' + (agent.working ? 'is-working' : 'is-idle'), 'data-agent': agent.id },
    h(doc, 'div', { class: 'cardTop' },
      h(doc, 'span', { class: 'bot ' + agent.tone }, robot(doc, agent.id)),
      h(doc, 'span', { class: 'state ' + (agent.working ? 's-active' : 's-idle') }, h(doc, 'i'), agent.statusLabel)),
    h(doc, 'h3', { text: agent.name }),
    h(doc, 'p', { class: 'role', text: agent.does }),
    h(doc, 'div', { class: 'nightMetric' }, h(doc, 'strong', { text: agent.big }), agent.unit ? h(doc, 'span', { text: agent.unit }) : null),
    agent.doing ? h(doc, 'small', { class: 'doing', text: agent.doing }) : null,
    h(doc, 'p', { class: 'tally', text: agent.tally }))
}

function board(doc, crew) {
  const cards = agentBoard(crew)
  const live = cards.filter(agent => agent.working)
  return panel(doc, 'nightBoard', 'The crew',
    tag(doc, live.length ? live.map(agent => agent.name).join(' and ') + ' on shift' : crew.ended ? 'Shift ended' : 'Between jobs', live.length ? 'green' : ''),
    h(doc, 'ol', { class: 'nightAgents' }, cards.map(agent => card(doc, agent))))
}

function accepted(doc, crew) {
  const list = acceptedList(crew)
  const rest = list.slice(VISIBLE_CHANGES)
  return panel(doc, 'nightAccepted', 'Accepted tonight', tag(doc, plural(list.length, 'change'), list.length ? 'green' : ''),
    list.length
      ? h(doc, 'div', { class: 'nightBody' },
        h(doc, 'ol', { class: 'nightItems' }, list.slice(0, VISIBLE_CHANGES).map(job => changeItem(doc, crew, job))),
        rest.length ? h(doc, 'details', { class: 'moreItems' }, h(doc, 'summary', { text: `Show ${plural(rest.length, 'earlier change')}` }),
          h(doc, 'ol', { class: 'nightItems' }, rest.map(job => changeItem(doc, crew, job)))) : null)
      : h(doc, 'p', { class: 'empty', text: 'Nothing is accepted yet. Each change appears here once it passes every check.' }))
}

function bugs(doc, crew) {
  const c = counts(crew)
  return panel(doc, 'nightBugs', 'Bugs found', tag(doc, `${c.fixed} fixed, ${c.open} open`, c.open ? 'amber' : c.fixed ? 'green' : ''), bugList(doc, crew))
}

function feedPanel(doc, crew) {
  const rows = nightFeed(crew)
  return panel(doc, 'nightFeedPanel crewFeed', 'Live feed', tag(doc, plural(rows.length, 'recent event')),
    rows.length
      ? h(doc, 'ol', { class: 'feed nightFeed' }, rows.map(row => h(doc, 'li', { class: 'feedRow ' + row.status },
        h(doc, 'span', { class: 'chip ' + row.tone, text: row.agent }),
        h(doc, 'span', { class: 'name' }, row.title, row.detail ? h(doc, 'small', { text: row.detail }) : null),
        h(doc, 'time', { datetime: row.at, text: stamp(row.at) }))))
      : h(doc, 'p', { class: 'empty', text: 'Waiting for the first event of the night.' }))
}

function sentBackItems(doc, rows) {
  return h(doc, 'ul', { class: 'sentList' }, rows.map(row => h(doc, 'li', { class: 'sentRow tone-' + row.tone },
    h(doc, 'div', { class: 'itemTop' }, h(doc, 'span', { class: 'chip ' + row.tone, text: row.agentName }), h(doc, 'strong', { class: 'itemTitle', text: row.title })),
    h(doc, 'p', { class: 'itemSummary', text: row.reason }))))
}

function sentPanel(doc, crew) {
  const rows = sentBack(crew)
  const body = !rows.length ? h(doc, 'p', { class: 'empty', text: 'Nothing was sent back so far.' })
    : rows.length > COLLAPSE_AFTER
      ? h(doc, 'details', { class: 'sentDetails' }, h(doc, 'summary', { text: `Show why ${rows.length} changes were sent back` }), sentBackItems(doc, rows))
      : sentBackItems(doc, rows)
  return panel(doc, 'nightSent', 'Sent back', tag(doc, String(rows.length), rows.length ? 'amber' : 'green'), body)
}

export function renderNightPage(doc, { crews = [], crew, now = Date.now() }) {
  return h(doc, 'div', { class: 'crewPage nightPage', 'data-crew': crew.id },
    picker(doc, crews, crew),
    hero(doc, crew, now),
    strip(doc, crew),
    board(doc, crew),
    h(doc, 'div', { class: 'nightCols' }, accepted(doc, crew), bugs(doc, crew)),
    h(doc, 'div', { class: 'nightCols' }, feedPanel(doc, crew), sentPanel(doc, crew)))
}

// ---------- Morning report ----------

const section = (doc, cls, title, ...kids) => h(doc, 'section', { class: 'panel morningSection ' + cls },
  h(doc, 'div', { class: 'panelHead' }, h(doc, 'h2', { text: title })), h(doc, 'div', { class: 'morningBody' }, kids))

function morningHead(doc, crew, now) {
  const status = nightStatus(crew, now)
  return h(doc, 'section', { class: 'panel morningHead' },
    h(doc, 'div', { class: 'row' },
      h(doc, 'span', { class: 'tag ' + status.tone, id: 'nightStatus' }, h(doc, 'i'), h(doc, 'b', { id: 'nightStatusLabel', text: status.label })),
      h(doc, 'span', { class: 'runName', text: crew.name })),
    h(doc, 'h1', { text: 'Morning report' }),
    h(doc, 'p', { class: 'verdict', id: 'nightVerdict', text: morningVerdict(crew, now) }),
    h(doc, 'div', { class: 'whenRow' },
      fact(doc, 'Started', whenText(crew.started)),
      fact(doc, status.endLabel, status.endText)))
}

function delivered(doc, crew) {
  const groups = acceptedByAgent(crew)
  return section(doc, 'delivered', 'What the crew delivered', ...(groups.length
    ? groups.map(group => h(doc, 'div', { class: 'deliverGroup tone-' + group.tone },
      h(doc, 'div', { class: 'groupHead' },
        h(doc, 'span', { class: 'bot ' + group.tone }, robot(doc, group.id)),
        h(doc, 'h3', { text: group.name }),
        tag(doc, plural(group.jobs.length, 'change'), 'green')),
      h(doc, 'ol', { class: 'nightItems' }, group.jobs.map(job => changeItem(doc, crew, job, false)))))
    : [h(doc, 'p', { class: 'empty', text: 'The crew has not accepted any changes yet.' })]))
}

function bugsSection(doc, crew) {
  const c = counts(crew)
  return section(doc, 'bugsDone', 'Bugs found and fixed',
    h(doc, 'p', { class: 'bugSummary', text: c.bugs ? `${plural(c.bugs, 'bug')} proved, ${c.fixed} fixed, ${c.open} still open.` : 'No bugs were proved.' }),
    c.bugs ? bugList(doc, crew) : null)
}

function problems(doc, crew) {
  const rows = notWorked(crew)
  return section(doc, 'problems', 'What did not work', rows.length
    ? h(doc, 'ul', { class: 'problemList' }, rows.map(row => h(doc, 'li', { class: 'problem ' + row.tone },
      h(doc, 'span', { class: 'name' }, row.title, h(doc, 'small', { text: row.detail })))))
    : h(doc, 'p', { class: 'calm', text: 'Nothing was sent back and nothing broke.' }))
}

function actions(doc, crew) {
  return crew.digest || crew.report ? h(doc, 'div', { class: 'morningActions' },
    crew.digest ? h(doc, 'button', { class: 'button', 'data-do': 'copydigest', text: 'Copy digest' }) : null,
    crew.report ? h(doc, 'button', { class: 'button', 'data-do': 'crewreport', text: 'Download morning-report.md' }) : null) : null
}

function fullReport(doc, crew) {
  return h(doc, 'details', { class: 'panel fullReport' },
    h(doc, 'summary', { text: 'Full morning report' }),
    crew.report ? renderMarkdown(doc, crew.report) : h(doc, 'p', { text: 'The supervisor writes the report when the shift ends.' }))
}

function finalAction(doc, crew) {
  return h(doc, 'section', { class: 'nightCtaBox' },
    crew.pr ? link(doc, { class: 'primary nightCta', href: crew.pr.url, text: 'Review the draft PR on GitHub' })
      : h(doc, 'span', { class: 'primary nightCta off', 'aria-disabled': 'true', text: 'The draft PR is not open yet' }),
    h(doc, 'p', { class: 'ctaNote', text: 'Approving means merging the pull request. Nothing here merges for you.' }))
}

export function renderNightMorning(doc, { crews = [], crew, now = Date.now() }) {
  return h(doc, 'div', { class: 'morningPage nightMorning', 'data-crew': crew.id },
    picker(doc, crews, crew),
    morningHead(doc, crew, now),
    strip(doc, crew),
    delivered(doc, crew),
    bugsSection(doc, crew),
    problems(doc, crew),
    section(doc, 'proof', 'Proof it ran unattended', ...proofFacts(crew, now).map(([label, value]) => fact(doc, label, value))),
    actions(doc, crew),
    fullReport(doc, crew),
    finalAction(doc, crew))
}

// ---------- Ticking ----------

// Once a second: advance the clock, pulse and status without rebuilding the page.
export function tickNight(root, crew, now) {
  if (!crew) return
  const set = (selector, value) => {
    const node = root.querySelector(selector)
    if (node) node.textContent = value
  }
  const info = heroInfo(crew, now)
  const signal = pulse(crew, now)
  set('#nightElapsed', info.big)
  set('#nightOf', info.of)
  set('#nightLeft', info.left)
  set('#nightNow', info.sentence)
  set('#nightVerdict', morningVerdict(crew, now))
  root.querySelector('#nightBar')?.setAttribute('style', '--p:' + info.pct.toFixed(2) + '%')
  root.querySelector('.shiftBar')?.setAttribute('aria-valuenow', String(Math.round(info.pct)))
  const dot = root.querySelector('#nightPulse')
  if (dot) {
    dot.className = 'pulse ' + signal.tone
    dot.setAttribute('title', signal.detail)
    set('#nightPulseLabel', signal.label)
  }
  const status = root.querySelector('#nightStatus')
  if (status) {
    const next = nightStatus(crew, now)
    status.className = 'tag ' + next.tone
    set('#nightStatusLabel', next.label)
  }
}
