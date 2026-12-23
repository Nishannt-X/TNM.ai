// The workflow as a small isometric world: every agent stands on its own tile, and the job travels between the rooms.
// Builds SVG nodes only. Run data is never parsed as HTML. The replay page draws past nights with the same scene.
import { robot } from './crew-view.js'
import { agentBoard, agentInfo, changeJobs, heroInfo, onTheWay, plural } from './night-format.js'

const SVG = 'http://www.w3.org/2000/svg'
export const SCENE = { width: 1500, height: 800 }
const TILE = { w: 62, h: 31, depth: 14 }
const SLAB = { w: 34, h: 17, depth: 6 }
const SLAB_STEP = 8
const MAX_SLABS = 12

// The rooms. Along and up are the half sizes in the floor's two directions.
export const ISLANDS = [
  { id: 'plan', label: '1  Plan', at: [110, 560], along: 55, up: 55, labelAt: [110, 458, 'middle'] },
  { id: 'make', label: '2  Make', note: 'They help each other', at: [380, 425], along: 225, up: 55, labelAt: [92, 214, 'start'] },
  { id: 'check', label: '3  Check', note: 'Nothing skips this room', at: [850, 191], along: 225, up: 55, labelAt: [566, 52, 'end'] },
  { id: 'repair', label: 'Repair', at: [830, 540], along: 55, up: 55, labelAt: [738, 604, 'end'] },
  { id: 'save', label: '4  Save', at: [1365, 448], along: 55, up: 55, labelAt: [1365, 322, 'middle'] },
  { id: 'rules', label: 'Rules', at: [1117, 611], along: 55, up: 127, labelAt: [1262, 668, 'start'] }
]
export const PLACES = {
  scout: [110, 560],
  builder: [210, 340], mutation: [380, 425], sonar: [550, 510],
  sentinel: [680, 106], hunter: [850, 191], reviewer: [1020, 276],
  fixer: [830, 540], keeper: [1045, 647], you: [1190, 575], branch: [1365, 448]
}
const ROOM = {
  scout: 'plan', builder: 'make', mutation: 'make', sonar: 'make', sentinel: 'check', hunter: 'check', reviewer: 'check', fixer: 'repair', keeper: 'rules', you: 'rules', branch: 'save'
}
// The doors between two rooms, in walking order.
const TO_MAKE = [[165, 533], [325, 452]]
// Every change enters the check room at Sentinel, fresh from a maker or back from the Fixer.
const TO_CHECK = [[274, 309], [622, 135]]
const BACK_TO_MAKE = [[606, 213], [400, 316]]
const TO_REPAIR = [[866, 300], [866, 500]]
const TO_RULES = [[885, 567], [990, 620]]
const FROM_REPAIR = [[748, 512], [748, 206]]
const WAYS = {
  'plan-make': TO_MAKE, 'plan-check': [...TO_MAKE, ...TO_CHECK], 'plan-repair': [...TO_MAKE, ...TO_CHECK, ...TO_REPAIR],
  'make-check': TO_CHECK, 'check-make': BACK_TO_MAKE, 'check-repair': TO_REPAIR, 'repair-check': FROM_REPAIR,
  'repair-rules': TO_RULES, 'rules-check': [...TO_RULES.toReversed(), ...FROM_REPAIR], 'check-rules': [...TO_REPAIR, ...TO_RULES], 'check-save': [[1075, 303], [1310, 420]]
}
// Every arrow that is always on the floor.
const ARROWS = [
  { id: 'plan-make', from: TO_MAKE[0], to: TO_MAKE[1], wide: true },
  { id: 'make-check', from: TO_CHECK[0], to: TO_CHECK[1], wide: true },
  { id: 'check-save', from: [1075, 303], to: [1310, 420], wide: true },
  { id: 'check-make', from: BACK_TO_MAKE[0], to: BACK_TO_MAKE[1], tone: 'back', label: 'sent back', labelAt: [506, 300, 'start'] },
  { id: 'check-repair', from: TO_REPAIR[0], to: TO_REPAIR[1], tone: 'bug', label: 'real bug', labelAt: [886, 408, 'start'] },
  { id: 'repair-check', from: FROM_REPAIR[0], to: FROM_REPAIR[1], tone: 'good', label: 'fixed, check it again', labelAt: [730, 408, 'end'] },
  { id: 'repair-rules', from: TO_RULES[0], to: TO_RULES[1], tone: 'rule', label: 'new rule', labelAt: [952, 574, 'start'] },
  { id: 'sentinel-hunter', from: [736, 134], to: [794, 163] },
  { id: 'hunter-reviewer', from: [906, 219], to: [964, 248] },
  { id: 'keeper-you', from: [1090, 624], to: [1146, 597], tone: 'rule' },
  { id: 'builder-mutation', from: [274, 356], to: [330, 384] }, { id: 'mutation-builder', from: [316, 408], to: [260, 380] },
  { id: 'mutation-sonar', from: [444, 441], to: [500, 469] }, { id: 'sonar-mutation', from: [506, 503], to: [456, 478] }
]
// After every job the code is different, and rules a person approved count from then on, so Scout looks again.
const LOOP = [[1365, 540], [1365, 764], [110, 764], [110, 652]]
const RULES_JOIN = [[1190, 672], [1190, 756]]

export function s(doc, tag, props = {}, ...kids) {
  const node = doc.createElementNS(SVG, tag)
  for (const [key, value] of Object.entries(props)) if (value !== null && value !== undefined && value !== false) node.setAttribute(key, String(value))
  for (const kid of kids.flat(2)) if (kid !== null && kid !== undefined && kid !== false) node.append(kid)
  return node
}

const round = value => Math.round(value * 10) / 10
const list = points => points.map(([x, y]) => round(x) + ',' + round(y)).join(' ')
const line = points => 'M' + points.map(([x, y]) => round(x) + ' ' + round(y)).join(' L')

// The way a job really travels: through the doors, never through empty space.
export function journey(from, to) {
  return line([PLACES[from], ...(WAYS[`${ROOM[from]}-${ROOM[to]}`] ?? []), PLACES[to]])
}

// Which arrows on the floor belong to that stretch.
export function litArrows(route) {
  if (!route) return []
  const [from, to] = route
  if (from === 'you') return ['rules-join', 'loop']
  const doors = ROOM[from] === ROOM[to] ? [from, to] : [ROOM[from], ROOM[to]]
  const [a, b] = doors
  const passes = { 'plan-check': ['plan-make', 'make-check'], 'plan-repair': ['plan-make', 'make-check', 'check-repair'], 'rules-check': ['repair-check'], 'check-rules': ['check-repair', 'repair-rules'] }
  return passes[`${a}-${b}`] ?? [`${a}-${b}`]
}

function box(doc, [x, y], { w, h, depth }, cls) {
  return s(doc, 'g', { class: cls },
    s(doc, 'polygon', { class: 'faceLeft', points: list([[x - w, y], [x, y + h], [x, y + h + depth], [x - w, y + depth]]) }),
    s(doc, 'polygon', { class: 'faceRight', points: list([[x + w, y], [x, y + h], [x, y + h + depth], [x + w, y + depth]]) }),
    s(doc, 'polygon', { class: 'faceTop', points: list([[x, y - h], [x + w, y], [x, y + h], [x - w, y]]) }))
}

function island(doc, { id, label, note, at: [x, y], along, up, labelAt }) {
  const corner = (a, b) => [x + a * along + b * up, y + a * along / 2 - b * up / 2]
  const [left, top, right, bottom] = [corner(-1, -1), corner(-1, 1), corner(1, 1), corner(1, -1)]
  const down = ([px, py]) => [px, py + 20]
  const words = (cls, dy, text) => s(doc, 'text', { class: cls, x: labelAt[0], y: labelAt[1] + dy, 'text-anchor': labelAt[2] }, text)
  return s(doc, 'g', { class: 'island', 'data-island': id },
    s(doc, 'polygon', { class: 'faceLeft', points: list([left, bottom, down(bottom), down(left)]) }),
    s(doc, 'polygon', { class: 'faceRight', points: list([right, bottom, down(bottom), down(right)]) }),
    s(doc, 'polygon', { class: 'faceTop', points: list([top, right, bottom, left]) }),
    words('islandLabel', 0, label), note ? words('islandNote', 21, note) : null)
}

// A strip of chevrons, so the direction shows even when nothing moves.
function arrow(doc, { id, from, to, wide, tone = '', label, labelAt }, active) {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]]
  const length = Math.hypot(dx, dy)
  const [ux, uy] = [dx / length, dy / length]
  const size = wide ? 9 : 6
  const count = Math.max(2, Math.floor(length / (size * 2.1)))
  const marks = Array.from({ length: count }, (_, i) => {
    const t = (i + 0.7) / count * length
    const [x, y] = [from[0] + ux * t, from[1] + uy * t]
    const side = turn => [x - ux * size - uy * size * turn, y - uy * size * 0.8 + ux * size * turn * 0.8]
    return s(doc, 'path', { class: 'chevron', style: `--n:${i}`, d: line([side(1), [x, y], side(-1)]) })
  })
  return s(doc, 'g', { class: ['arrow', wide ? 'wide' : '', tone, active ? 'is-active' : ''].filter(Boolean).join(' '), 'data-arrow': id },
    wide ? s(doc, 'path', { class: 'bridge', d: line([from, to]) }) : null, marks,
    label ? s(doc, 'text', { class: 'arrowLabel', x: labelAt[0], y: labelAt[1], 'text-anchor': labelAt[2] }, label) : null)
}

function loop(doc, active, joins) {
  const legs = LOOP.slice(1).map((to, i) => arrow(doc, { id: 'loop-' + (i + 1), from: LOOP[i], to, tone: 'loop' }, active))
  return s(doc, 'g', { class: 'loopBack' }, legs, arrow(doc, { id: 'rules-join', from: RULES_JOIN[0], to: RULES_JOIN[1], tone: 'rule' }, joins),
    s(doc, 'text', { class: 'arrowLabel', x: 620, y: 748, 'text-anchor': 'middle' }, 'The code has changed and your rules count from now on, so Scout looks again'))
}

// The stretch of the journey a package is on right now, or null. It is read from the stops the package really made.
export function activeRoute({ step, waiting, trail = [] }) {
  if (waiting || !trail.length) return null
  if (['commit', 'metrics'].includes(step)) return ['reviewer', 'branch']
  const [before, here] = trail.slice(-2).map(stop => stop.agent)
  if (!here || before === here || !Object.hasOwn(PLACES, before) || !Object.hasOwn(PLACES, here)) return null
  return before === 'scout' && here === 'keeper' ? ['fixer', 'keeper'] : [before, here]
}

// Every stretch that is in use. The replay page names its own.
export const activeRoutes = crew => crew.routes ?? onTheWay(crew).map(activeRoute).filter(Boolean)

function entity(doc, id, x, y, size = 5.8) {
  const layer = (cls, dx, dy) => {
    const body = robot(doc, id)
    for (const [key, value] of [['x', round(x - size * 4.5 + dx)], ['y', round(y - size * 8 + dy)], ['width', round(size * 9)], ['height', round(size * 8)], ['class', cls]]) body.setAttribute(key, String(value))
    return body
  }
  return s(doc, 'g', { class: 'entity' }, layer('entityBack', size * 0.6, size * 0.45), layer('entityFront', 0, 0))
}

function badge(doc, [x, y]) {
  const top = y - 88
  return s(doc, 'g', { class: 'bubble', 'aria-hidden': 'true' },
    s(doc, 'rect', { x: x - 40, y: top, width: 80, height: 25, rx: 5 }),
    s(doc, 'polygon', { points: list([[x - 6, top + 24], [x + 6, top + 24], [x, top + 31]]) }),
    s(doc, 'text', { x, y: top + 17.5, 'text-anchor': 'middle' }, 'Working'))
}

function plaque(doc, [x, y], name, detail) {
  const top = y + TILE.h + TILE.depth
  return s(doc, 'g', { class: 'plaque' },
    s(doc, 'text', { class: 'plaqueName', x, y: top + 14, 'text-anchor': 'middle' }, name),
    s(doc, 'text', { class: 'plaqueDetail', x, y: top + 31, 'text-anchor': 'middle' }, detail))
}

// Packages that wait in line for this agent stand in front of its tile.
function lineOf(doc, [x, y], waiting) {
  return Array.from({ length: Math.min(waiting, 4) }, (_, i) => s(doc, 'g', { class: 'inLine' }, box(doc, [x - 66 - i * 22, y + 22 - i * 11], { w: 11, h: 5.5, depth: 10 }, 'slab')))
}

// What it did tonight, in a few words. "No work yet" is different from "looked and found nothing".
export function tileNote(agent) {
  const result = `${agent.big} ${agent.unit}`.trim()
  const jobs = agent.accepted + agent.held
  if (['scout', 'reviewer', 'sentinel'].includes(agent.id)) return result
  if (!jobs) return agent.working ? 'First job' : 'No work yet'
  return agent.big === '0' ? `${plural(jobs, 'job')}, ${result}` : result
}

function agentTile(doc, crew, agent, selected, index) {
  const at = PLACES[agent.id]
  const detail = tileNote(agent)
  return s(doc, 'g', {
    class: ['tile', agent.tone, agent.working ? 'is-working' : 'is-idle', agent.accepted + agent.held || agent.working ? '' : 'is-fresh', selected === agent.id ? 'is-selected' : ''].filter(Boolean).join(' '),
    role: 'button', tabindex: '0', 'data-do': 'nightagent', 'data-agent': agent.id, 'data-run': crew.id, 'aria-haspopup': 'dialog',
    'aria-label': `${agent.name}, ${agent.statusLabel}, ${detail}. Open details.`, style: `--i:${index}`
  },
  s(doc, 'g', { class: 'lift' },
    box(doc, at, TILE, 'slab'),
    s(doc, 'ellipse', { class: 'shadow', cx: at[0], cy: at[1] + 7, rx: 27, ry: 10 }),
    entity(doc, agent.id, at[0], at[1] + 8),
    agent.working ? badge(doc, at) : null),
  lineOf(doc, at, agent.queue ?? 0))
}

// Every accepted change adds one slab to the pile at the end of the road.
function branchTile(doc, changes) {
  const at = PLACES.branch
  const slabs = Array.from({ length: Math.min(changes, MAX_SLABS) }, (_, i) => box(doc, [at[0], at[1] - 4 - i * SLAB_STEP], SLAB, 'slab change'))
  return s(doc, 'g', { class: 'tile branchTile', 'data-agent': 'branch' }, box(doc, at, TILE, 'slab'), slabs)
}

// The one stop that is a person. It opens the Contracts page.
export function rulesNote(crew) {
  const rules = crew.contracts ?? []
  const waiting = rules.filter(rule => rule.status === 'proposed').length
  if (waiting) return `${plural(waiting, 'rule')} to approve${crew.ended ? '' : ', work goes on'}`
  const active = rules.filter(rule => rule.status === 'approved').length
  return active ? `${plural(active, 'rule')} approved` : 'No rules yet'
}

function youTile(doc, crew) {
  const at = PLACES.you
  const waiting = (crew.contracts ?? []).some(rule => rule.status === 'proposed')
  const [x, y] = [at[0], at[1] + 6]
  return s(doc, 'a', { class: 'tile youTile' + (waiting ? ' is-waiting' : ''), href: '#contracts', 'data-agent': 'you', 'aria-label': `You, ${rulesNote(crew)}. Open Contracts.` },
    s(doc, 'g', { class: 'lift' }, box(doc, at, TILE, 'slab'),
      s(doc, 'ellipse', { class: 'shadow', cx: at[0], cy: at[1] + 7, rx: 22, ry: 9 }),
      s(doc, 'path', { class: 'person', d: `M${x - 17} ${y} v-14 a17 17 0 0 1 34 0 v14 z` }), s(doc, 'circle', { class: 'person', cx: x, cy: y - 42, r: 11 })))
}

// Changes only when something visible changes, so a refresh in between can keep the running animation.
export function stageKey(crew, selected) {
  const board = agentBoard(crew).map(agent => [agent.id, agent.working, agent.queue, tileNote(agent)])
  return JSON.stringify([crew.id, selected, board, activeRoutes(crew), changeJobs(crew).length, rulesNote(crew)])
}

export function renderStage(doc, { crew, selected = null }) {
  const board = agentBoard(crew)
  const routes = activeRoutes(crew)
  const changes = changeJobs(crew).length
  const tiles = [
    ...board.map((agent, index) => ({ id: agent.id, node: agentTile(doc, crew, agent, selected, index), top: agent.working })),
    { id: 'you', node: youTile(doc, crew), top: false }, { id: 'branch', node: branchTile(doc, changes), top: false }
  ].sort((a, b) => Number(a.top) - Number(b.top) || PLACES[a.id][1] - PLACES[b.id][1])
  const roads = [...new Map(routes.filter(route => route[0] !== 'you').map(route => [route.join('-'), journey(...route)]))]
  const lit = routes.flatMap(litArrows)
  const resting = !routes.length && !onTheWay(crew).length && !crew.ended && Boolean(crew.jobs?.length)
  return s(doc, 'svg', { class: 'stageScene', viewBox: `0 0 ${SCENE.width} ${SCENE.height}`, role: 'group', 'aria-label': 'Work moves from Plan to Make to Check to Save. Real bugs go to Repair and become rules.', 'data-key': stageKey(crew, selected) },
    ISLANDS.map(item => island(doc, item)),
    loop(doc, resting || lit.includes('loop'), lit.includes('rules-join')),
    ARROWS.map(item => arrow(doc, item, lit.includes(item.id))),
    roads.map(([id, path]) => s(doc, 'path', { class: 'road is-active', d: path, 'data-route': id })),
    tiles.map(tile => tile.node),
    s(doc, 'g', { class: 'plaques', 'aria-hidden': 'true' },
      board.map(agent => plaque(doc, PLACES[agent.id], agent.name, tileNote(agent) + (agent.queue ? `, ${agent.queue} in line` : ''))),
      plaque(doc, PLACES.you, 'You', rulesNote(crew)),
      plaque(doc, PLACES.branch, 'Night branch', plural(changes, 'saved change'))),
    roads.map(([, path]) => s(doc, 'g', { class: 'parcel', style: `offset-path:path("${path}")`, 'aria-hidden': 'true' }, box(doc, [0, -12], { w: 13, h: 6.5, depth: 12 }, 'slab'))))
}

// A new zoom level and the scroll position that keeps the middle of the view where it is.
export function zoomTo(next, before, view) {
  const zoom = Math.min(2, Math.max(1, next))
  if (zoom === 1) return { zoom, x: 0, y: 0 }
  const keep = (start, size) => (start + size / 2) * zoom / before - size / 2
  return { zoom, x: keep(view.scrollLeft, view.clientWidth), y: keep(view.scrollTop, view.clientHeight) }
}

// One sentence under the heading, for anyone who cannot or does not want to follow the animation.
export function stageCaption(crew, now) {
  const routes = activeRoutes(crew)
  if (routes.length !== 1 || onTheWay(crew).length > 1) return heroInfo(crew, now).sentence
  const [route] = routes
  const name = id => (id === 'branch' ? 'the night branch' : agentInfo(id).name)
  return `${onTheWay(crew)[0]?.title ? onTheWay(crew)[0].title + ': ' : ''}${name(route[0])} to ${name(route[1])}.`
}
