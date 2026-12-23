// The workflow as a small isometric world: every agent stands on its own tile, and the job travels between them.
// Builds SVG nodes only. Run data is never parsed as HTML.
import { robot } from './crew-view.js'
import { activePath, agentBoard, agentInfo, changeJobs, heroInfo, plural, stepOf, trails } from './night-format.js'

const SVG = 'http://www.w3.org/2000/svg'
export const SCENE = { width: 1430, height: 720 }
const TILE = { w: 62, h: 31, depth: 14 }
const SLAB = { w: 34, h: 17, depth: 6 }
const SLAB_STEP = 8
const MAX_SLABS = 12

// Four islands, visited in order. Along and up are the half sizes in the floor's two directions.
export const ISLANDS = [
  { id: 'plan', label: '1  Plan', at: [140, 490], along: 55, up: 55, labelAt: [92, 438, 'end'] },
  { id: 'make', label: '2  Make', at: [520, 300], along: 230, up: 180, labelAt: [268, 182, 'end'] },
  { id: 'check', label: '3  Check', at: [1012, 474], along: 55, up: 130, labelAt: [1000, 412, 'end'] },
  { id: 'save', label: '4  Save', at: [1290, 336], along: 55, up: 55, labelAt: [1290, 202, 'middle'] }
]
export const PLACES = {
  scout: [140, 490],
  builder: [472, 179], hunter: [617, 251], fixer: [762, 323],
  sonar: [278, 277], mutation: [423, 349], keeper: [568, 421],
  sentinel: [940, 510], reviewer: [1085, 438], branch: [1290, 336]
}
const MAKERS = ['builder', 'hunter', 'fixer', 'keeper', 'sonar', 'mutation']
// Where the bridges leave and reach an island.
const GATES = { planOut: [195, 462], makeIn: [340, 390], makeOut: [750, 415], checkIn: [885, 483], backOut: [847, 502], backIn: [712, 434], checkOut: [1142, 410], saveIn: [1235, 364] }
// Every arrow that is always on the floor. `on` names the stretch of the journey that lights it up.
const ARROWS = [
  { id: 'plan-make', from: GATES.planOut, to: GATES.makeIn, wide: true },
  { id: 'make-check', from: GATES.makeOut, to: GATES.checkIn, wide: true },
  { id: 'check-save', from: GATES.checkOut, to: GATES.saveIn, wide: true },
  { id: 'sentinel-reviewer', from: [980, 490], to: [1043, 459] },
  { id: 'hunter-fixer', from: [658, 271], to: [720, 302], tone: 'bug' },
  { id: 'fixer-keeper', from: [722, 343], to: [610, 400], tone: 'bug', label: 'new rule', labelAt: [652, 366, 'end'] },
  { id: 'sent-back', from: GATES.backOut, to: GATES.backIn, tone: 'back', label: 'sent back', labelAt: [764, 500, 'end'] },
  { id: 'ask-hunter', from: [1050, 392], to: [700, 217], tone: 'ask', label: 'asks for help', labelAt: [905, 300, 'start'] }
]
// After every job the code is different, so Scout looks at everything again.
const LOOP = [[1290, 420], [1290, 470], [1000, 660], [330, 660], [172, 540]]

export function s(doc, tag, props = {}, ...kids) {
  const node = doc.createElementNS(SVG, tag)
  for (const [key, value] of Object.entries(props)) if (value !== null && value !== undefined && value !== false) node.setAttribute(key, String(value))
  for (const kid of kids.flat(2)) if (kid !== null && kid !== undefined && kid !== false) node.append(kid)
  return node
}

const round = value => Math.round(value * 10) / 10
const list = points => points.map(([x, y]) => round(x) + ',' + round(y)).join(' ')

const line = points => 'M' + points.map(([x, y]) => round(x) + ' ' + round(y)).join(' L')

// The aisle runs between the two rows of makers. A job walks along it and turns off beside its robot.
const AISLE_ENTRY = [[412, 426], [592, 336]]
const beside = id => {
  const [x, y] = PLACES[id]
  return ['builder', 'hunter', 'fixer'].includes(id) ? [x - 97, y + 49] : [x + 97, y - 49]
}

// The way a job really travels, over the bridges and never through empty space.
export function journey(from, to) {
  const [a, b] = [PLACES[from], PLACES[to]]
  if (from === 'scout') return line([a, GATES.planOut, GATES.makeIn, ...AISLE_ENTRY, beside(to), b])
  if (from === 'reviewer' && to !== 'branch') return line([a, PLACES.sentinel, GATES.backOut, GATES.backIn, beside(to), b])
  if (to === 'sentinel') return line([a, beside(from), GATES.makeOut, GATES.checkIn, b])
  if (to === 'branch') return line([a, GATES.checkOut, GATES.saveIn, b])
  return line([a, b])
}

function box(doc, [x, y], { w, h, depth }, cls) {
  return s(doc, 'g', { class: cls },
    s(doc, 'polygon', { class: 'faceLeft', points: list([[x - w, y], [x, y + h], [x, y + h + depth], [x - w, y + depth]]) }),
    s(doc, 'polygon', { class: 'faceRight', points: list([[x + w, y], [x, y + h], [x, y + h + depth], [x + w, y + depth]]) }),
    s(doc, 'polygon', { class: 'faceTop', points: list([[x, y - h], [x + w, y], [x, y + h], [x - w, y]]) }))
}

function island(doc, { id, label, at: [x, y], along, up, labelAt }) {
  const corner = (a, b) => [x + a * along + b * up, y + a * along / 2 - b * up / 2]
  const [left, top, right, bottom] = [corner(-1, -1), corner(-1, 1), corner(1, 1), corner(1, -1)]
  const depth = 20
  const down = ([px, py]) => [px, py + depth]
  return s(doc, 'g', { class: 'island', 'data-island': id },
    s(doc, 'polygon', { class: 'faceLeft', points: list([left, bottom, down(bottom), down(left)]) }),
    s(doc, 'polygon', { class: 'faceRight', points: list([right, bottom, down(bottom), down(right)]) }),
    s(doc, 'polygon', { class: 'faceTop', points: list([top, right, bottom, left]) }),
    s(doc, 'text', { class: 'islandLabel', x: labelAt[0], y: labelAt[1], 'text-anchor': labelAt[2] }, label))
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

function loop(doc, active) {
  const legs = LOOP.slice(1).map((to, i) => arrow(doc, { id: 'loop-' + (i + 1), from: LOOP[i], to, tone: 'loop' }, active))
  return s(doc, 'g', { class: 'loopBack' }, legs, s(doc, 'text', { class: 'arrowLabel', x: 665, y: 692, 'text-anchor': 'middle' }, 'the code has changed, so Scout looks at everything again'))
}

// Who the current job belongs to, also while the Reviewer or Sentinel has it.
export function jobOwner(crew) {
  const planned = (crew.timeline ?? []).findLast(event => event.role === 'scout' && event.event === 'planned')
  const id = MAKERS.includes(crew.current?.agent) ? crew.current.agent : planned?.data?.agent
  return MAKERS.includes(id) ? id : null
}

// The stretch of the journey the job is on right now, or null.
export function activeRoute(crew, now) {
  const { agent, edges } = activePath(crew, now)
  if (edges.includes('sentinel-branch')) return ['reviewer', 'branch']
  const owner = jobOwner(crew)
  if (!owner || !crew.current) return null
  if (agent === 'sentinel') return [owner, 'sentinel']
  if (agent === 'reviewer') return ['sentinel', 'reviewer']
  if (agent !== owner) return null
  return (stepOf(crew.current.step)?.round ?? 1) > 1 ? ['reviewer', owner] : ['scout', owner]
}

// Which arrows on the floor belong to that stretch.
export function litArrows(route) {
  if (!route) return []
  const [from, to] = route
  if (from === 'reviewer' && to === 'hunter') return ['ask-hunter']
  if (from === 'scout') return ['plan-make', ...(to === 'fixer' ? ['hunter-fixer'] : []), ...(to === 'keeper' ? ['fixer-keeper'] : [])]
  if (to === 'sentinel') return ['make-check']
  if (to === 'reviewer') return ['sentinel-reviewer']
  return to === 'branch' ? ['check-save'] : ['sent-back']
}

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

// What it did tonight, in a few words. "No work yet" is different from "looked and found nothing".
export function tileNote(agent) {
  const result = `${agent.big} ${agent.unit}`.trim()
  const jobs = agent.accepted + agent.held
  if (!MAKERS.includes(agent.id)) return result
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
    agent.working ? badge(doc, at) : null))
}

// Every accepted change adds one slab to the pile at the end of the road.
function branchTile(doc, crew, changes) {
  const at = PLACES.branch
  const slabs = Array.from({ length: Math.min(changes, MAX_SLABS) }, (_, i) => box(doc, [at[0], at[1] - 4 - i * SLAB_STEP], SLAB, 'slab change'))
  return s(doc, 'g', { class: 'tile branchTile', 'data-agent': 'branch' }, box(doc, at, TILE, 'slab'), slabs)
}

// Changes only when something visible changes, so a refresh in between can keep the running animation.
export function stageKey(crew, now, selected) {
  const board = agentBoard(crew).map(agent => [agent.id, agent.working, tileNote(agent)])
  return JSON.stringify([crew.id, selected, board, activeRoute(crew, now), changeJobs(crew).length])
}

export function renderStage(doc, { crew, now, selected = null }) {
  const board = agentBoard(crew)
  const route = activeRoute(crew, now)
  const changes = changeJobs(crew).length
  const back = (a, b) => PLACES[a.id][1] - PLACES[b.id][1]
  const tiles = [
    ...board.map((agent, index) => ({ id: agent.id, node: agentTile(doc, crew, agent, selected, index), top: agent.working })),
    { id: 'branch', node: branchTile(doc, crew, changes), top: false }
  ].sort((a, b) => Number(a.top) - Number(b.top) || back(a, b))
  const path = route ? journey(...route) : null
  const lit = litArrows(route)
  return s(doc, 'svg', { class: 'stageScene', viewBox: `0 0 ${SCENE.width} ${SCENE.height}`, role: 'group', 'aria-label': 'Work moves from Plan to Make to Check to Save', 'data-key': stageKey(crew, now, selected) },
    ISLANDS.map(item => island(doc, item)),
    loop(doc, !route && !crew.ended && Boolean(crew.jobs?.length)),
    ARROWS.map(item => arrow(doc, item, lit.includes(item.id))),
    path ? s(doc, 'path', { class: 'road is-active', d: path, 'data-route': route.join('-') }) : null,
    tiles.map(tile => tile.node),
    s(doc, 'g', { class: 'plaques', 'aria-hidden': 'true' },
      board.map(agent => plaque(doc, PLACES[agent.id], agent.name, tileNote(agent))),
      plaque(doc, PLACES.branch, 'Night branch', plural(changes, 'accepted change'))),
    path ? s(doc, 'g', { class: 'parcel', style: `offset-path:path("${path}")`, 'aria-hidden': 'true' }, box(doc, [0, -12], { w: 13, h: 6.5, depth: 12 }, 'slab')) : null)
}

// A new zoom level and the scroll position that keeps the middle of the view where it is.
export function zoomTo(next, before, box) {
  const zoom = Math.min(2, Math.max(1, next))
  if (zoom === 1) return { zoom, x: 0, y: 0 }
  const keep = (start, size) => (start + size / 2) * zoom / before - size / 2
  return { zoom, x: keep(box.scrollLeft, box.clientWidth), y: keep(box.scrollTop, box.clientHeight) }
}

// One sentence under the scene, for anyone who cannot or does not want to follow the animation.
export function stageCaption(crew, now) {
  const route = activeRoute(crew, now)
  if (!route) return heroInfo(crew, now).sentence
  const name = id => id === 'branch' ? 'the night branch' : agentInfo(id).name
  const title = trails(crew)[0]?.current ? trails(crew)[0].title : ''
  return `${title ? title + ': ' : ''}${name(route[0])} to ${name(route[1])}.`
}
