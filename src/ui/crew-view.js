// Night Shift view. Builds DOM nodes with createElement/textContent only: run data is never parsed as HTML.
import { agentCards, feed, handoffCounts, handoffRows, heroStats, morningKpis, morningProblems, morningStatus, morningVerdict, omegaFacts, parseMarkdown, pickCrew, proofRows, pulse, queueView, routeRows, routerTotals, compact, money, shiftClock, stamp, when } from './crew-format.js'
import { pickMorning } from './history-format.js'
import { renderNightMorning, renderNightPage, tickNight } from './night-view.js'

const SVG = 'http://www.w3.org/2000/svg'

export function h(doc, tag, props = {}, ...kids) {
  const node = doc.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue
    if (key === 'class') node.className = value
    else if (key === 'text') node.textContent = String(value)
    else node.setAttribute(key, value === true ? '' : String(value))
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) node.append(kid)
  return node
}

const silhouettes = {
  scout: ['001000100', '000101000', '011111110', '111111111', '110010011', '110010011', '011111110', '001101100'],
  sentinel: ['000111000', '011111110', '111111111', '110111011', '110111011', '111111111', '111111111', '101010101'],
  sonar: ['000010000', '000111000', '011111110', '111111111', '100111001', '100111001', '011111110', '010000010'],
  mutation: ['100000001', '011111110', '111111111', '101101101', '111111111', '011111110', '010101010', '100000001'],
  patrol: ['010000010', '011111110', '111111111', '100110011', '100110011', '111111111', '001111100', '010000010'],
  // Night crew, version 2: a hard hat, a scope, a wrench and a pair of glasses.
  builder: ['001111100', '011111110', '111111111', '011111110', '110111011', '111111111', '011111110', '011000110'],
  hunter: ['000111000', '001000100', '011111110', '111010111', '111000111', '111010111', '011111110', '010000010'],
  fixer: ['110000011', '111111111', '011111110', '011010110', '011111110', '001111100', '011111110', '110000011'],
  reviewer: ['011111110', '111111111', '110111011', '101000101', '111111111', '011111110', '001010100', '011000110'],
  // The Contract Keeper: a shield with a tick, for a rule that is kept.
  keeper: ['111111111', '111111111', '110111101', '111011011', '111101111', '011111110', '001111100', '000111000']
}

export function robot(doc, id) {
  const svg = doc.createElementNS(SVG, 'svg')
  for (const [k, v] of [['viewBox', '0 0 9 8'], ['width', '27'], ['height', '24'], ['fill', 'currentColor'], ['shape-rendering', 'crispEdges'], ['aria-hidden', 'true']]) svg.setAttribute(k, v)
  ;(silhouettes[id] ?? silhouettes.scout).forEach((row, y) => [...row].forEach((cell, x) => {
    if (cell !== '1') return
    const rect = doc.createElementNS(SVG, 'rect')
    for (const [k, v] of [['x', x], ['y', y], ['width', 1], ['height', 1]]) rect.setAttribute(k, String(v))
    svg.append(rect)
  }))
  return svg
}

const tag = (doc, text, tone = '') => h(doc, 'span', { class: 'tag ' + tone }, h(doc, 'i'), text)
const fact = (doc, label, value) => h(doc, 'div', { class: 'fact' }, label, h(doc, 'strong', { text: value }))

function hero(doc, crew, queue, now) {
  const time = shiftClock(crew, now)
  const signal = pulse(crew, now)
  return h(doc, 'section', { class: 'hero crewHero' },
    h(doc, 'div', { class: 'scene' }),
    h(doc, 'div', { class: 'heroText' },
      h(doc, 'div', { class: 'row' },
        h(doc, 'span', { class: 'pulse ' + signal.tone, id: 'crewPulse', title: signal.detail }, h(doc, 'i'), h(doc, 'b', { text: signal.label })),
        h(doc, 'span', { class: 'runName', text: crew.name }),
        h(doc, 'span', { class: 'cycle', text: 'Cycle ' + crew.cycle })),
      h(doc, 'h2', { text: 'The night manager' }),
      h(doc, 'div', { class: 'clockRow' },
        h(doc, 'strong', { id: 'crewElapsed', text: time.big }),
        h(doc, 'span', { id: 'crewOf', text: time.of }),
        h(doc, 'span', { class: 'left', id: 'crewLeft', text: time.left })),
      h(doc, 'div', { class: 'shiftBar', role: 'progressbar', 'aria-label': 'Shift progress', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(time.pct) },
        h(doc, 'i', { id: 'crewBar', style: '--p:' + time.pct.toFixed(2) + '%' })),
      h(doc, 'div', { class: 'stats' }, heroStats(crew, queue).map(([label, value]) =>
        h(doc, 'div', {}, h(doc, 'small', { text: label }), h(doc, 'strong', { text: value }))))))
}

function card(doc, a) {
  return h(doc, 'li', { class: 'crewCard s-' + a.status, 'data-agent': a.id },
    h(doc, 'div', { class: 'cardTop' },
      h(doc, 'span', { class: 'bot ' + a.tone }, robot(doc, a.id)),
      h(doc, 'span', { class: 'state s-' + a.status }, h(doc, 'i'), a.statusLabel)),
    h(doc, 'h3', { text: a.name }),
    h(doc, 'p', { class: 'role', text: a.role }),
    h(doc, 'div', { class: 'metric' }, h(doc, 'strong', { text: a.metric }), h(doc, 'span', { text: a.unit })),
    a.progress === null ? null : h(doc, 'div', { class: 'meter', 'aria-hidden': 'true' }, h(doc, 'i', { style: '--p:' + (a.progress * 100).toFixed(1) + '%' })),
    h(doc, 'small', { text: a.detail }))
}

function board(doc, crew) {
  const cards = agentCards(crew)
  const live = cards.find(c => c.status === 'active')
  return h(doc, 'section', { class: 'panel board' },
    h(doc, 'div', { class: 'panelHead' }, h(doc, 'h2', { text: 'Agent crew' }),
      tag(doc, live ? live.name + ' on shift' : crew.ended ? 'Shift ended' : 'Between lanes', live ? 'green' : '')),
    h(doc, 'ol', { class: 'crewFlow' }, cards.map(c => card(doc, c))),
    h(doc, 'p', { class: 'flowNote', text: 'Scout snapshots main → Sentinel gates it → Sonar Fixer and Mutation Hunter alternate Tirion turns → Patrol audits a batch every cycle. Omega checkpoints every handoff.' }))
}

function routerCard(doc, crew, now) {
  const t = routerTotals(crew)
  const routes = routeRows(crew, now)
  return h(doc, 'section', { class: 'panel contract routerCard' },
    h(doc, 'div', { class: 'panelHead' }, h(doc, 'h2', { text: 'Tirion router' }), tag(doc, t.failovers ? t.failovers + ' failovers' : 'No failovers', t.failovers ? 'amber' : 'green')),
    h(doc, 'ul', { class: 'routes' }, routes.length ? routes.map(r => h(doc, 'li', { class: r.parked ? 'parked' : 'ready' },
      h(doc, 'i'), h(doc, 'span', { class: 'name' }, r.id, h(doc, 'small', { text: r.detail })), tag(doc, r.label, r.parked ? 'red' : 'green')))
      : h(doc, 'li', { class: 'ready' }, h(doc, 'span', { class: 'name', text: 'No routes reported yet' }))),
    h(doc, 'div', { class: 'tiles' },
      [['Calls', compact(t.calls)], ['Tokens in', compact(t.tokensIn)], ['Tokens out', compact(t.tokensOut)], ['Metered equiv.', money(t.cost)]]
        .map(([label, value]) => h(doc, 'div', {}, h(doc, 'strong', { text: value }), h(doc, 'small', { text: label })))))
}

function omegaCard(doc, crew) {
  return h(doc, 'section', { class: 'panel contract omegaCard' },
    h(doc, 'div', { class: 'panelHead' }, h(doc, 'h2', { text: 'Omega durability' }),
      tag(doc, crew.stats.omegaResumes || crew.stats.resumes ? 'Recovered' : 'Unbroken', 'green')),
    omegaFacts(crew).map(([label, value]) => fact(doc, label, value)))
}

function timeline(doc, crew) {
  const rows = feed(crew)
  return h(doc, 'section', { class: 'panel activity crewFeed' },
    h(doc, 'div', { class: 'panelHead' }, h(doc, 'h2', { text: 'Live timeline' }), tag(doc, rows.length + ' recent events')),
    rows.length ? h(doc, 'ol', { class: 'feed' }, rows.map(r => h(doc, 'li', { class: 'feedRow ' + r.status },
      h(doc, 'span', { class: 'chip ' + r.tone, text: r.agent }),
      h(doc, 'span', { class: 'name' }, r.title, h(doc, 'small', { text: r.detail })),
      h(doc, 'time', { datetime: r.at, text: stamp(r.at) }))))
      : h(doc, 'p', { class: 'empty', text: 'Waiting for the first crew event.' }))
}

export function renderMarkdown(doc, text) {
  const root = h(doc, 'div', { class: 'md' })
  const parts = list => list.map(p => p.type === 'break' ? h(doc, 'br')
    : p.type === 'text' ? doc.createTextNode(p.text) : h(doc, p.type, { text: p.text }))
  for (const block of parseMarkdown(text)) {
    if (block.type === 'ul') root.append(h(doc, 'ul', {}, block.items.map(item => h(doc, 'li', {}, parts(item)))))
    else root.append(h(doc, { h1: 'h3', h2: 'h4', h3: 'h5' }[block.type] ?? 'p', {}, parts(block.parts)))
  }
  return root
}

function reportPanel(doc, crew) {
  return h(doc, 'section', { class: 'panel detail reportPanel' },
    h(doc, 'div', { class: 'panelHead' }, h(doc, 'h2', { text: 'Morning report' }),
      crew.report ? h(doc, 'button', { class: 'button', 'data-do': 'crewreport', text: 'Download' }) : null),
    crew.report ? renderMarkdown(doc, crew.report) : h(doc, 'p', { text: 'The supervisor writes the report after its first cycle.' }))
}

function digestCard(doc, crew) {
  return h(doc, 'section', { class: 'panel contract digestCard' },
    h(doc, 'div', { class: 'panelHead' }, h(doc, 'h2', { text: 'Morning digest' }),
      crew.digest ? h(doc, 'button', { class: 'button', 'data-do': 'copydigest', text: 'Copy' }) : null),
    h(doc, 'pre', { id: 'digest', text: crew.digest ?? 'No digest yet.' }),
    h(doc, 'p', { text: 'Paste into Slack or email. Approval never pushes or merges.' }))
}

// `only` is a list of queue positions: the History page shows just the drafts left over from older shifts.
export function renderQueue(doc, queue, { runId = null, title = 'Morning review queue', pendingOnly = false, only = null, empty = 'No drafts yet. Verified fixes and mutation-proven tests land here.' } = {}) {
  const rows = (queue ?? []).map((item, index) => ({ item, index }))
    .filter(({ item, index }) => (!runId || item.runId === runId) && (!pendingOnly || item.status === 'pending_approval') && (!only || only.includes(index)))
  const pending = rows.filter(({ item }) => item.status === 'pending_approval' && !item.decision).length
  const section = h(doc, 'section', { class: 'panel list queuePanel' },
    h(doc, 'div', { class: 'panelHead' }, h(doc, 'h2', { text: title }), tag(doc, pending + ' pending', pending ? 'amber' : 'green')))
  if (!rows.length) section.append(h(doc, 'p', { class: 'empty', text: empty }))
  for (const { item, index } of rows) {
    const view = queueView(item)
    section.append(h(doc, 'div', { class: 'qRow' },
      h(doc, 'div', { class: 'qMain' },
        h(doc, 'span', { class: 'chip ' + view.tone, text: view.kind }),
        h(doc, 'span', { class: 'name' }, view.title, h(doc, 'small', { text: view.subtitle })),
        h(doc, 'div', { class: 'badges' }, tag(doc, view.badge.text, view.badge.tone)),
        view.notes.length ? h(doc, 'ul', { class: 'notes' }, view.notes.map(n => h(doc, 'li', { text: n }))) : null),
      h(doc, 'div', { class: 'qSide' },
        tag(doc, view.status.label, view.status.tone),
        item.patch ? h(doc, 'button', { class: 'button', 'data-do': 'qdiff' + index, text: 'Patch' }) : null,
        view.canDecide ? h(doc, 'button', { class: 'button', 'data-do': 'qapp' + index, text: 'Approve' }) : null,
        view.canDecide ? h(doc, 'button', { class: 'button', 'data-do': 'qrej' + index, text: 'Reject' }) : null)))
  }
  return section
}

// Night Shift shows the live or latest shift. An older one opened from History gets this slim banner with the way back.
export function olderBanner(doc, crews, crew, now = Date.now()) {
  const latest = pickCrew(crews, null, now)
  if (!latest || latest.id === crew.id) return null
  return h(doc, 'div', { class: 'olderBanner', role: 'status' },
    h(doc, 'span', { text: 'You are viewing an older shift' }),
    h(doc, 'a', { href: '#crew', text: 'Back to the latest' }))
}

export function renderCrewPage(doc, { crews, id = null, queue = [], now = Date.now(), selected = null, results = null }) {
  const crew = pickCrew(crews, id, now)
  if (!crew) return h(doc, 'section', { class: 'panel detail' }, h(doc, 'h2', { text: 'No night shift yet' }),
    h(doc, 'p', { text: 'Start one with: node src/night-shift.mjs RUN_NAME --hours 6' }))
  if (crew.version === 2) return renderNightPage(doc, { crews, crew, now, selected, results })
  return h(doc, 'div', { class: 'crewPage', 'data-crew': crew.id },
    olderBanner(doc, crews, crew, now),
    hero(doc, crew, queue, now),
    board(doc, crew),
    h(doc, 'div', { class: 'columns' }, timeline(doc, crew), h(doc, 'aside', {}, routerCard(doc, crew, now), omegaCard(doc, crew), digestCard(doc, crew))),
    h(doc, 'div', { class: 'columns' }, reportPanel(doc, crew), h(doc, 'aside', {}, renderQueue(doc, queue, { runId: crew.id, title: 'Review queue' }))))
}

// ---------- Morning report: what a person opens after the night shift ----------

const section = (doc, cls, title, ...kids) => h(doc, 'section', { class: 'panel morningSection ' + cls },
  h(doc, 'div', { class: 'panelHead' }, h(doc, 'h2', { text: title })), h(doc, 'div', { class: 'morningBody' }, kids))

function morningHeader(doc, crew, now) {
  const status = morningStatus(crew, now)
  return h(doc, 'section', { class: 'panel morningHead' },
    h(doc, 'div', { class: 'row' },
      h(doc, 'span', { class: 'tag ' + status.tone, id: 'morningStatus' }, h(doc, 'i'), h(doc, 'b', { text: status.label })),
      h(doc, 'span', { class: 'runName', text: crew.name })),
    h(doc, 'h1', { text: 'Morning report' }),
    h(doc, 'p', { class: 'verdict', text: morningVerdict(crew) }),
    h(doc, 'div', { class: 'whenRow' },
      fact(doc, 'Started', when(crew.started)),
      fact(doc, status.endLabel, when(status.endAt))))
}

function kpiTiles(doc, crew) {
  return h(doc, 'div', { class: 'kpis' }, morningKpis(crew).map(k => h(doc, 'div', { class: 'kpi ' + k.tone },
    h(doc, 'strong', { text: k.value }), h(doc, 'span', { text: k.label }), k.note ? h(doc, 'small', { text: k.note }) : null)))
}

function problemsSection(doc, crew, queue) {
  const rows = morningProblems(crew, queue)
  return section(doc, 'problems', 'What went wrong', rows.length
    ? h(doc, 'ul', { class: 'problemList' }, rows.map(r => h(doc, 'li', { class: 'problem ' + r.tone },
      h(doc, 'span', { class: 'name' }, r.title, h(doc, 'small', { text: r.detail })))))
    : h(doc, 'p', { class: 'calm', text: 'Nothing went wrong tonight.' }))
}

function handoffSection(doc, crew) {
  const rows = handoffRows(crew)
  const counts = handoffCounts(crew)
  return section(doc, 'handoffs', 'How the agents handed off work',
    counts.length ? h(doc, 'div', { class: 'typeCounts' }, counts.map(c => h(doc, 'span', { class: 'chip', text: c.type + ' ' + c.count }))) : null,
    rows.length ? h(doc, 'ul', { class: 'loopList' }, rows.map(r => h(doc, 'li', { class: 'loop' },
      h(doc, 'span', { class: 'name' }, r.route, h(doc, 'small', { text: r.type + (r.detail ? ' · ' + r.detail : '') })),
      tag(doc, r.status, r.tone))))
      : h(doc, 'p', { class: 'calm', text: 'No agent handed work to another tonight.' }))
}

function proofSection(doc, crew) {
  return section(doc, 'proof', 'Proof it ran unattended', ...proofRows(crew).map(([label, value]) => fact(doc, label, value)))
}

function actionRow(doc, crew) {
  return h(doc, 'div', { class: 'morningActions' },
    crew.digest ? h(doc, 'button', { class: 'button', 'data-do': 'copydigest', text: 'Copy digest' }) : null,
    crew.report ? h(doc, 'button', { class: 'button', 'data-do': 'crewreport', text: 'Download morning-report.md' }) : null)
}

function fullReport(doc, crew) {
  return h(doc, 'details', { class: 'panel fullReport' },
    h(doc, 'summary', { text: 'Full morning report' }),
    crew.report ? renderMarkdown(doc, crew.report) : h(doc, 'p', { text: 'The supervisor writes the report after its first cycle.' }))
}

// The latest version 2 shift, or the newest shift when there is none. Older shifts live in History.
export function renderMorningPage(doc, { crews, id = null, queue = [], now = Date.now() }) {
  const crew = pickMorning(crews, id)
  if (!crew) return h(doc, 'div', { class: 'morningPage' }, h(doc, 'section', { class: 'panel detail' }, h(doc, 'h2', { text: 'No night shift yet' }),
    h(doc, 'p', { text: 'Start one with: node src/night-shift.mjs RUN_NAME --hours 6' })))
  if (crew.version === 2) return renderNightMorning(doc, { crew, now })
  return h(doc, 'div', { class: 'morningPage', 'data-crew': crew.id },
    morningHeader(doc, crew, now),
    kpiTiles(doc, crew),
    renderQueue(doc, queue, { runId: crew.id, title: 'Ready for your approval', pendingOnly: true, empty: 'No drafts are waiting for approval.' }),
    problemsSection(doc, crew, queue),
    handoffSection(doc, crew),
    proofSection(doc, crew),
    actionRow(doc, crew),
    fullReport(doc, crew))
}

// Keeps "Running · 1:48:00 left" honest between server updates.
export function tickMorning(root, crew, now) {
  if (crew?.version === 2) return tickNight(root, crew, now)
  const node = crew && root.querySelector('#morningStatus')
  if (!node) return
  const status = morningStatus(crew, now)
  node.className = 'tag ' + status.tone
  const label = node.querySelector('b')
  if (label) label.textContent = status.label
}

// Once a second: advance the clock and pulse without rebuilding the page.
export function tickCrew(root, crew, now) {
  if (!crew) return
  if (crew.version === 2) return tickNight(root, crew, now)
  const time = shiftClock(crew, now)
  const signal = pulse(crew, now)
  const set = (sel, value) => { const node = root.querySelector(sel); if (node) node.textContent = value }
  set('#crewElapsed', time.big)
  set('#crewLeft', time.left)
  root.querySelector('#crewBar')?.setAttribute('style', '--p:' + time.pct.toFixed(2) + '%')
  const dot = root.querySelector('#crewPulse')
  if (dot) {
    dot.className = 'pulse ' + signal.tone
    dot.setAttribute('title', signal.detail)
    set('#crewPulse b', signal.label)
  }
}
