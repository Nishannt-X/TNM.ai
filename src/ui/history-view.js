// History page: one list of everything that ever ran. Builds DOM nodes with createElement/textContent only: run data is never parsed as HTML.
import { h, renderQueue } from './crew-view.js'
import { historyRows, labRun, modeName, olderDrafts } from './history-format.js'

const SVG = 'http://www.w3.org/2000/svg'

function plusIcon(doc) {
  const svg = doc.createElementNS(SVG, 'svg')
  for (const [key, value] of [['aria-hidden', 'true'], ['width', '17'], ['height', '17'], ['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'],
    ['stroke-width', '1.7'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]) svg.setAttribute(key, value)
  const path = doc.createElementNS(SVG, 'path')
  path.setAttribute('d', 'M5 12h14 M12 5v14')
  svg.append(path)
  return svg
}

function statusNode(doc, status) {
  return h(doc, 'span', { class: 'tag hStatus ' + status.tone }, h(doc, 'i'), h(doc, 'b', { class: 'hStatusLabel', text: status.label }))
}

function rowNode(doc, row) {
  const when = Number.isFinite(row.started) && row.started > 0 ? new Date(row.started).toISOString() : null
  return h(doc, 'li', { class: 'historyItem' },
    h(doc, 'a', {
      class: 'historyRow', href: row.href, 'data-row': row.kind + ':' + row.id,
      'aria-label': `${row.type} ${row.name}, ${row.date}, ${row.length}, ${row.status.label}. ${row.results}`
    },
    h(doc, 'span', { class: 'hMain' }, h(doc, 'strong', { class: 'hName', text: row.name }), h(doc, 'span', { class: 'hType', text: row.type })),
    h(doc, 'time', { class: 'hDate', datetime: when, text: row.date }),
    h(doc, 'span', { class: 'hLength', text: row.length }),
    statusNode(doc, row.status),
    h(doc, 'span', { class: 'hResults', text: row.results })),
    h(doc, 'a', { class: 'button hPlay', href: '#replay/' + row.id, 'aria-label': `Replay ${row.name}` }, h(doc, 'span', { class: 'playMark', 'aria-hidden': 'true' }), 'Replay'))
}

function labPanel(doc, run) {
  return h(doc, 'section', { class: 'panel contract historyLab' },
    h(doc, 'div', { class: 'panelHead' }, h(doc, 'h2', { text: 'Counterexample lab' })),
    h(doc, 'p', { text: 'Reproduce a pricing regression in the ' + modeName(run.mode).toLowerCase() + '.' }),
    h(doc, 'button', { class: 'text', 'data-do': 'lab', text: 'Test a basket' }))
}

// `morningId` is the shift the Morning report shows: its drafts live there, so only the other drafts are "older".
export function renderHistoryPage(doc, { crews = [], runs = [], queue = [], now = Date.now(), morningId = null, timeZone = undefined } = {}) {
  const rows = historyRows({ crews, runs, queue, now, timeZone })
  const drafts = olderDrafts(queue, morningId)
  const lab = labRun(runs)
  return h(doc, 'div', { class: 'historyPage' },
    h(doc, 'div', { class: 'heading' }, h(doc, 'h1', { text: 'History' }),
      h(doc, 'div', { class: 'actions' }, h(doc, 'button', { class: 'primary', 'data-do': 'launch' }, plusIcon(doc), 'New run'))),
    rows.length
      ? h(doc, 'section', { class: 'panel list historyList' },
        h(doc, 'div', { class: 'historyHead', 'aria-hidden': 'true' },
          ['Name', 'Date', 'Length', 'Status', 'Results'].map(label => h(doc, 'span', { text: label }))),
        h(doc, 'ol', { class: 'historyRows' }, rows.map(row => rowNode(doc, row))))
      : h(doc, 'section', { class: 'panel detail' }, h(doc, 'h2', { text: 'Nothing has run yet' }),
        h(doc, 'p', { text: 'Start a scripted demo to see Omega reject a faulty patch and verify its replacement, or start a night shift with: node src/night-shift.mjs RUN_NAME --hours 6' })),
    lab ? labPanel(doc, lab) : null,
    drafts.length
      ? h(doc, 'details', { class: 'panel earlierRuns olderDrafts' },
        h(doc, 'summary', { text: `Older drafts (${drafts.length})` }),
        renderQueue(doc, queue, { only: drafts, title: 'Still waiting for review' }))
      : null)
}

// Keeps "Running", the length and a quiet job honest between server updates, without rebuilding the page.
export function tickHistory(root, { crews = [], runs = [], queue = [], now = Date.now() } = {}) {
  const rows = new Map(historyRows({ crews, runs, queue, now }).map(row => [row.kind + ':' + row.id, row]))
  for (const node of root.querySelectorAll('.historyRow')) {
    const row = rows.get(node.attributes['data-row'])
    if (!row) continue
    const length = node.querySelector('.hLength')
    if (length) length.textContent = row.length
    const tag = node.querySelector('.hStatus')
    if (tag) tag.className = 'tag hStatus ' + row.status.tone
    const label = node.querySelector('.hStatusLabel')
    if (label) label.textContent = row.status.label
  }
}
