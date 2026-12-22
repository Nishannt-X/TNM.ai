// Night Shift pages for version 2 crews. Builds DOM nodes with createElement/textContent only: run data is never parsed as HTML.
import { pulse, stamp, when } from './crew-format.js'
import { h, olderBanner, renderMarkdown, robot } from './crew-view.js'
import { modeName } from './history-format.js'
import {
  CONTRACT_NOTE, DASH, FLOW_SIZE, acceptedByAgent, acceptedList, agentResults, beforeNow, bugRows, contractGroups, counts, heroInfo, morningVerdict,
  nightFeed, nightStatus, notWorked, pickAgent, plural, proofFacts, resultsChart, sentBack, whenText, workflow
} from './night-format.js'

const VISIBLE_CHANGES = 8
const COLLAPSE_AFTER = 3
const SVG = 'http://www.w3.org/2000/svg'

// SVG elements: attributes only, because className is read-only on them in a browser.
function s(doc, name, attrs = {}, ...kids) {
  const node = doc.createElementNS(SVG, name)
  for (const [key, value] of Object.entries(attrs)) if (value !== null && value !== undefined && value !== false) node.setAttribute(key, String(value))
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) node.append(kid)
  return node
}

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
    h(doc, 'div', { class: 'itemFoot' }, job.badge ? tag(doc, job.badge, 'green') : commitLink(doc, job), changeButton(doc, crew, job)))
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
      h(doc, 'h2', { text: 'The night manager' }),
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

// ---------- The workflow: all nine agents and how work moves between them ----------

function nodeBody(doc, agent) {
  return [
    h(doc, 'span', { class: 'nodeHead' },
      h(doc, 'span', { class: 'bot ' + agent.tone }, robot(doc, agent.id)),
      h(doc, 'span', { class: 'nodeTitle' },
        h(doc, 'strong', { class: 'nodeName', text: agent.name }),
        h(doc, 'span', { class: 'nodeState state ' + (agent.working ? 's-active' : 's-idle') }, h(doc, 'i'), agent.statusLabel))),
    h(doc, 'span', { class: 'nodeMetric' }, h(doc, 'strong', { class: 'big', text: agent.big }), agent.unit ? h(doc, 'span', { class: 'unit', text: agent.unit }) : null),
    h(doc, 'span', { class: 'nodeTally', text: agent.tally }),
    agent.doing ? h(doc, 'span', { class: 'nodeDoing', title: agent.doing, text: agent.doing }) : null
  ]
}

function flowNode(doc, crew, agent, selected, extra = '') {
  const on = selected === agent.id
  return h(doc, 'li', { class: 'flowCell ' + extra, 'data-cell': agent.id },
    h(doc, 'button', {
      type: 'button', class: ['flowNode', 'tone-' + agent.tone, agent.working ? 'is-working' : 'is-idle', agent.lit ? 'is-lit' : '', on ? 'is-selected' : ''].filter(Boolean).join(' '),
      'data-do': 'nightagent', 'data-agent': agent.id, 'data-run': crew.id, 'aria-pressed': on ? 'true' : 'false', 'aria-controls': 'nightResults',
      'aria-label': `${agent.name}, ${agent.statusLabel}, ${agent.big} ${agent.unit}, ${agent.tally}. Show its results.`
    }, nodeBody(doc, agent)))
}

function branchIcon(doc) {
  return s(doc, 'svg', { viewBox: '0 0 24 24', width: '24', height: '24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
    s(doc, 'path', { d: 'M6 3v12M18 8c0 8-12 4-12 10M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0' }))
}

function endNode(doc, end) {
  return h(doc, 'li', { class: 'flowCell cell-end', 'data-cell': 'branch' },
    h(doc, 'div', { class: 'flowNode flowEnd', 'data-node': 'branch' },
      h(doc, 'span', { class: 'nodeHead' },
        h(doc, 'span', { class: 'bot mint' }, branchIcon(doc)),
        h(doc, 'span', { class: 'nodeTitle' }, h(doc, 'strong', { class: 'nodeName', text: end.name }), h(doc, 'span', { class: 'nodeState state s-idle' }, end.branch || 'No branch yet'))),
      h(doc, 'span', { class: 'nodeMetric' }, h(doc, 'strong', { class: 'big', text: end.big }), h(doc, 'span', { class: 'unit', text: end.unit })),
      end.pr ? link(doc, { class: 'nodePr', href: end.pr.url, text: end.pr.label })
        : h(doc, 'span', { class: 'nodeTally nodePr', text: 'No draft PR yet' })))
}

function flowLines(doc, flow) {
  return s(doc, 'svg', { class: 'flowLines', viewBox: `0 0 ${FLOW_SIZE.width} ${FLOW_SIZE.height}`, preserveAspectRatio: 'none', 'aria-hidden': 'true', focusable: 'false' },
    flow.edges.map(edge => s(doc, 'g', { class: `link ${edge.kind}${edge.active ? ' is-active' : ''}`, 'data-edge': edge.id },
      s(doc, 'path', { d: edge.d, 'vector-effect': 'non-scaling-stroke' }),
      s(doc, 'polygon', { points: edge.arrow }))))
}

function flowLabels(doc, flow) {
  return flow.edges.filter(edge => edge.label).map(edge => h(doc, 'span', {
    class: 'linkLabel' + (edge.active ? ' is-active' : ''), 'data-edge': edge.id, 'aria-hidden': 'true',
    style: `left:${edge.labelAt[0] / 10}%;top:${edge.labelAt[1]}px`, text: edge.label
  }))
}

function workflowPanel(doc, crew, now, selected) {
  const flow = workflow(crew, now)
  const live = [flow.start, ...flow.makers, flow.review, flow.guard].filter(agent => agent.working)
  return panel(doc, 'nightFlow', 'How the work moves',
    tag(doc, live.length ? live.map(agent => agent.name).join(' and ') + ' on shift' : crew.ended ? 'Shift ended' : 'Between jobs', live.length ? 'green' : ''),
    h(doc, 'p', { class: 'flowIntro', text: 'Scout picks a job, the makers build it, Reviewer challenges it and Sentinel re-tests the branch. Lines that go back are labelled. Select an agent to see its results.' }),
    h(doc, 'div', { class: 'flowBoard', role: 'group', 'aria-label': 'Workflow of the nine agents' },
      flowLines(doc, flow), flowLabels(doc, flow),
      h(doc, 'ol', { class: 'flowStage' },
        flowNode(doc, crew, flow.start, selected, 'cell-start'),
        h(doc, 'li', { class: 'flowCell cell-makers', 'data-cell': 'makers' },
          h(doc, 'div', { class: 'flowGroup' },
            h(doc, 'span', { class: 'groupLabel', text: 'Makers' }),
            h(doc, 'ol', { class: 'flowMakers' }, flow.makers.map(agent => flowNode(doc, crew, agent, selected))))),
        flowNode(doc, crew, flow.review, selected, 'cell-review'),
        flowNode(doc, crew, flow.guard, selected, 'cell-guard'),
        endNode(doc, flow.end))),
    h(doc, 'ul', { class: 'flowReturns', 'aria-label': 'Paths that go back' }, flow.returns.map(item => h(doc, 'li', { class: item.active ? 'is-active' : '', 'data-edge': item.id, text: item.text }))))
}

// ---------- Results of one agent ----------

function resultItem(doc, crew, row) {
  return h(doc, 'li', { class: 'nightItem resultRow status-' + row.status, 'data-job': row.id },
    h(doc, 'div', { class: 'itemTop' }, tag(doc, row.statusLabel, row.statusTone), h(doc, 'strong', { class: 'itemTitle', text: row.title })),
    row.summary ? h(doc, 'p', { class: 'itemSummary', text: row.summary }) : null,
    h(doc, 'p', { class: 'itemProof' }, h(doc, 'b', { text: 'Proof: ' }), row.proof),
    h(doc, 'div', { class: 'itemFoot' },
      h(doc, 'span', { class: 'took' }, 'Time taken ', h(doc, 'strong', { text: row.took })),
      row.badge ? tag(doc, row.badge, 'green') : commitLink(doc, row),
      row.canView ? changeButton(doc, crew, row) : null))
}

function resultsPanel(doc, crew, selected) {
  const result = selected ? agentResults(crew, selected) : null
  if (!result) {
    return h(doc, 'section', { class: 'panel nightPanel nightResults', id: 'nightResults', 'aria-live': 'polite' },
      h(doc, 'div', { class: 'panelHead' }, h(doc, 'h2', { text: 'Results by agent' })),
      h(doc, 'p', { class: 'empty', text: 'Select an agent in the workflow to see what it accepted, found clean or sent back tonight.' }))
  }
  return h(doc, 'section', { class: 'panel nightPanel nightResults', id: 'nightResults', 'data-agent': result.id, 'aria-live': 'polite' },
    h(doc, 'div', { class: 'panelHead' },
      h(doc, 'h2', { text: result.name + ' tonight' }),
      tag(doc, `${result.accepted} accepted, ${result.clean} clean, ${result.held} held`, result.held ? 'amber' : result.accepted ? 'green' : '')),
    h(doc, 'p', { class: 'resultsDoes', text: result.does }),
    result.rows.length
      ? h(doc, 'ol', { class: 'nightItems' }, result.rows.map(row => resultItem(doc, crew, row)))
      : h(doc, 'p', { class: 'empty', text: result.name + ' has no results yet tonight.' }))
}

// ---------- Results through the night ----------

function chartPanel(doc, crew, now) {
  const chart = resultsChart(crew, now)
  const plot = s(doc, 'svg', { class: 'chartSvg', width: '100%', height: '220', role: 'img', 'aria-label': 'Results through the night. ' + chart.summary },
    s(doc, 'line', { class: 'chartAxis', x1: '4%', x2: '96%', y1: chart.base + '%', y2: chart.base + '%' }),
    s(doc, 'line', { class: 'chartAxis top', x1: '4%', x2: '96%', y1: chart.top + '%', y2: chart.top + '%' }),
    chart.ticks.map(tick => s(doc, 'line', { class: 'chartTick', x1: tick.x + '%', x2: tick.x + '%', y1: chart.base + '%', y2: (chart.base + 2.5) + '%' })),
    s(doc, 'svg', { x: '0', y: '0', width: '100%', height: '100%', viewBox: '0 0 100 100', preserveAspectRatio: 'none' },
      s(doc, 'polyline', { class: 'chartLine', points: chart.steps, fill: 'none', 'vector-effect': 'non-scaling-stroke' })),
    chart.dots.map(dot => s(doc, 'circle', {
      class: `chartDot tone-${dot.tone}${dot.held ? ' is-held' : ''}`, cx: dot.x + '%', cy: dot.y + '%', r: '6', tabindex: '0', 'data-job': dot.id, 'data-agent': dot.agent,
      'aria-label': dot.label
    }, s(doc, 'title', {}, dot.label))))
  return panel(doc, 'nightChart', 'Results through the night', tag(doc, plural(chart.total, 'accepted change'), chart.total ? 'green' : ''),
    h(doc, 'div', { class: 'chartBody' },
      h(doc, 'div', { class: 'chartPlot' }, plot),
      h(doc, 'div', { class: 'chartAxisLabels', 'aria-hidden': 'true' }, chart.ticks.map(tick => h(doc, 'span', { style: 'left:' + tick.x + '%', text: tick.label }))),
      h(doc, 'p', { class: 'chartCaption', id: 'nightChartCaption', 'aria-live': 'polite', text: chart.empty ? chart.summary : 'Hover or focus a dot to see which job it is. ' + chart.summary }),
      h(doc, 'ul', { class: 'chartLegend' },
        chart.legend.map(item => h(doc, 'li', { class: 'tone-' + item.tone }, h(doc, 'i', { class: 'swatch' }), item.name)),
        h(doc, 'li', { class: 'keyHeld' }, h(doc, 'i', { class: 'swatch hollow' }), 'Sent back'),
        h(doc, 'li', { class: 'keyLine' }, h(doc, 'i', { class: 'swatch line' }), 'Accepted changes so far'))))
}

// ---------- Contracts: rules you approve once ----------

function viewTest(doc, row) {
  return row.canView ? h(doc, 'button', { class: 'button', 'data-do': 'nightpatch', 'data-run': row.run, 'data-job': row.jobId, 'data-title': row.title, text: 'View test' }) : null
}

function ruleItem(doc, row, decide) {
  return h(doc, 'li', { class: 'nightItem ruleItem status-' + row.status, 'data-contract': row.id },
    h(doc, 'div', { class: 'itemTop' }, h(doc, 'strong', { class: 'itemTitle', text: row.title }), decide ? null : tag(doc, row.stateLabel, row.stateTone)),
    h(doc, 'p', { class: 'itemSummary ruleText', text: row.rule }),
    row.why ? h(doc, 'p', { class: 'itemProof ruleWhy' }, h(doc, 'b', { text: 'Why: ' }), row.why) : null,
    row.proof ? h(doc, 'p', { class: 'itemProof ruleProof' }, h(doc, 'b', { text: 'Proof: ' }), row.proof) : null,
    h(doc, 'div', { class: 'itemFoot' },
      viewTest(doc, row),
      decide ? h(doc, 'span', { class: 'ruleButtons' },
        h(doc, 'button', { class: 'primary', 'data-do': 'nightcontract', 'data-id': row.id, 'data-status': 'approved', text: 'Approve rule' }),
        h(doc, 'button', { class: 'button', 'data-do': 'nightcontract', 'data-id': row.id, 'data-status': 'rejected', text: 'Reject' })) : null))
}

// The panels near the top of a night page: rules waiting for a decision, then the rules already approved.
export function contractPanels(doc, contracts) {
  const groups = contractGroups(contracts)
  const out = []
  if (groups.waiting.length) {
    out.push(panel(doc, 'nightRules nightWaiting', 'Rules waiting for you', tag(doc, String(groups.waiting.length), 'amber'),
      h(doc, 'p', { class: 'ruleNote', text: CONTRACT_NOTE }),
      h(doc, 'ol', { class: 'nightItems' }, groups.waiting.map(row => ruleItem(doc, row, true)))))
  }
  if (groups.approved.length) {
    out.push(panel(doc, 'nightRules nightApproved', 'Rules you approved', tag(doc, String(groups.approved.length), 'green'),
      h(doc, 'ol', { class: 'nightItems' }, groups.approved.map(row => ruleItem(doc, row, false)))))
  }
  return out
}

// The Contracts page: rules waiting for a decision, then the rules in force. Rejected rules are not listed.
export function renderNightContracts(doc, contracts) {
  const groups = contractGroups(contracts)
  const list = (rows, decide) => h(doc, 'ol', { class: 'nightItems' }, rows.map(row => ruleItem(doc, row, decide)))
  return h(doc, 'div', { class: 'ruleSections' },
    panel(doc, 'nightRules nightWaiting', 'Waiting for your approval', tag(doc, groups.waiting.length + ' waiting', groups.waiting.length ? 'amber' : 'green'),
      h(doc, 'p', { class: 'ruleNote', text: CONTRACT_NOTE }),
      groups.waiting.length ? list(groups.waiting, true)
        : h(doc, 'p', { class: 'empty', text: groups.all.length ? 'No rule is waiting for you.' : 'The Contract Keeper has not proposed any rules yet.' })),
    panel(doc, 'nightRules nightApproved', 'In force', tag(doc, String(groups.approved.length), groups.approved.length ? 'green' : ''),
      groups.approved.length ? list(groups.approved, false)
        : h(doc, 'p', { class: 'empty', text: 'No rule is in force yet. Approve one above and it starts guarding every later change.' })))
}

// The older single-run feature, folded away: a timed grant that approves verified patches by itself. Closed until opened.
export function renderSleepContracts(doc, contract) {
  const active = !!contract
  return h(doc, 'details', { class: 'panel olderContracts' },
    h(doc, 'summary', { text: 'Older: timed auto-approval for single runs' }),
    h(doc, 'div', { class: 'olderBody' },
      h(doc, 'div', { class: 'panelHead' }, h(doc, 'h2', { text: 'Local approvals' }), tag(doc, active ? 'Active' : 'Manual', active ? 'green' : '')),
      active
        ? [h(doc, 'h3', { text: modeName(contract.mode) }), h(doc, 'p', { text: 'Expires ' + when(contract.expires) }),
          h(doc, 'button', { class: 'button', 'data-do': 'revoke', text: 'Revoke contract' })]
        : h(doc, 'p', { text: 'Every patch from a single run needs your approval. Grant temporary approval for verified patches from one type of run.' }),
      h(doc, 'button', { class: 'primary', 'data-do': 'grant', text: active ? 'Replace contract' : 'New contract' }),
      h(doc, 'h3', { text: 'Permission boundaries' }),
      h(doc, 'p', { text: 'Only newly launched console runs qualify. The contract must still be active at release. Revocation stops future approvals.' }),
      h(doc, 'h3', { text: 'Protected scope' }),
      h(doc, 'p', { text: 'File: sample/pricing.js. Rule: javascript:S3358. It compares shipping prices and records verified approvals. It never edits source files and never pushes or merges changes.' })))
}

// Rules drafted and bugs proved are accepted work without a commit, so they are not counted as changes.
function acceptedTag(list) {
  const extras = list.filter(job => job.badge).length
  return plural(list.length - extras, 'change') + (extras ? ` and ${plural(extras, 'other result')}` : '')
}

function accepted(doc, crew) {
  const list = acceptedList(crew)
  const rest = list.slice(VISIBLE_CHANGES)
  return panel(doc, 'nightAccepted', 'Accepted tonight', tag(doc, acceptedTag(list), list.length ? 'green' : ''),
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

export function renderNightPage(doc, { crews = [], crew, now = Date.now(), selected = null }) {
  return h(doc, 'div', { class: 'crewPage nightPage', 'data-crew': crew.id },
    olderBanner(doc, crews, crew, now),
    hero(doc, crew, now),
    contractPanels(doc, crew.contracts),
    strip(doc, crew),
    workflowPanel(doc, crew, now, pickAgent(selected)),
    resultsPanel(doc, crew, pickAgent(selected)),
    chartPanel(doc, crew, now),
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
        tag(doc, acceptedTag(group.jobs), 'green')),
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

export function renderNightMorning(doc, { crew, now = Date.now() }) {
  return h(doc, 'div', { class: 'morningPage nightMorning', 'data-crew': crew.id },
    morningHead(doc, crew, now),
    contractPanels(doc, crew.contracts),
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
