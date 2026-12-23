// The workflow as a small isometric world: every agent stands on its own tile, and the job travels between them.
// Builds SVG nodes only. Run data is never parsed as HTML.
import { robot } from './crew-view.js'
import { activePath, agentBoard, agentInfo, changeJobs, heroInfo, plural, stepOf } from './night-format.js'

const SVG = 'http://www.w3.org/2000/svg'
export const SCENE = { width: 1280, height: 720 }
const FLOOR = { x: 640, y: 352, w: 620, h: 310, depth: 26, lines: 12 }
const TILE = { w: 70, h: 35, depth: 16 }
const SLAB = { w: 34, h: 17, depth: 6, step: 8 }
const MAX_SLABS = 12

// Where everyone stands. Neighbours that hand work to each other are one step apart.
export const PLACES = {
  builder: [480, 160], hunter: [620, 230], fixer: [760, 300],
  sonar: [290, 255], mutation: [430, 325], keeper: [570, 395],
  scout: [175, 385], reviewer: [730, 490], sentinel: [905, 402], branch: [1080, 314]
}
const MAKERS = ['builder', 'hunter', 'fixer', 'keeper', 'sonar', 'mutation']
const ROADS = [
  ...MAKERS.map(id => ['scout', id]), ...MAKERS.map(id => [id, 'reviewer']),
  ['hunter', 'fixer'], ['fixer', 'keeper'], ['reviewer', 'sentinel'], ['sentinel', 'branch']
]

export function s(doc, tag, props = {}, ...kids) {
  const node = doc.createElementNS(SVG, tag)
  for (const [key, value] of Object.entries(props)) if (value !== null && value !== undefined && value !== false) node.setAttribute(key, String(value))
  for (const kid of kids.flat(2)) if (kid !== null && kid !== undefined && kid !== false) node.append(kid)
  return node
}

const round = value => Math.round(value * 10) / 10
const list = points => points.map(([x, y]) => round(x) + ',' + round(y)).join(' ')

// A walk between two tiles that only turns along the floor's two directions.
export function walk(from, to) {
  const [x1, y1] = PLACES[from]
  const [x2, y2] = PLACES[to]
  const along = ((x2 - x1) / 2 + (y2 - y1)) / 2
  const points = [[x1, y1], [x1 + along * 2, y1 + along], [x2, y2]]
  return 'M' + points.map(([x, y]) => round(x) + ' ' + round(y)).join(' L')
}

function box(doc, [x, y], { w, h, depth }, cls) {
  return s(doc, 'g', { class: cls },
    s(doc, 'polygon', { class: 'faceLeft', points: list([[x - w, y], [x, y + h], [x, y + h + depth], [x - w, y + depth]]) }),
    s(doc, 'polygon', { class: 'faceRight', points: list([[x + w, y], [x, y + h], [x, y + h + depth], [x + w, y + depth]]) }),
    s(doc, 'polygon', { class: 'faceTop', points: list([[x, y - h], [x + w, y], [x, y + h], [x - w, y]]) }))
}

function floor(doc) {
  const { x, y, w, h, lines } = FLOOR
  const at = (u, v) => [x + (u - v) * w / 2, y + (u + v) * h / 2]
  const grid = []
  for (let i = 1; i < lines; i++) {
    const t = i / lines * 2 - 1
    for (const [a, b] of [[at(t, -1), at(t, 1)], [at(-1, t), at(1, t)]]) grid.push('M' + a.map(round).join(' ') + 'L' + b.map(round).join(' '))
  }
  return s(doc, 'g', { class: 'floor' }, box(doc, [x, y], FLOOR, 'slab'), s(doc, 'path', { class: 'grid', d: grid.join('') }))
}

// Who the current job belongs to, also while the Reviewer or Sentinel has it.
export function jobOwner(crew) {
  const planned = (crew.timeline ?? []).findLast(event => event.role === 'scout' && event.event === 'planned')
  const id = MAKERS.includes(crew.current?.agent) ? crew.current.agent : planned?.data?.agent
  return MAKERS.includes(id) ? id : null
}

// The stretch of floor the job is on right now, or null.
export function activeRoute(crew, now) {
  const { agent, edges } = activePath(crew, now)
  if (edges.includes('sentinel-branch')) return ['sentinel', 'branch']
  if (agent === 'sentinel') return ['reviewer', 'sentinel']
  const owner = jobOwner(crew)
  if (!owner || !crew.current) return null
  if (agent === 'reviewer') return [owner, 'reviewer']
  if (agent !== owner) return null
  if ((stepOf(crew.current.step)?.round ?? 1) > 1) return ['reviewer', owner]
  return [{ fixer: 'hunter', keeper: 'fixer' }[owner] ?? 'scout', owner]
}

function entity(doc, id, x, y, size = 6.4) {
  const layer = (cls, dx, dy) => {
    const body = robot(doc, id)
    for (const [key, value] of [['x', round(x - size * 4.5 + dx)], ['y', round(y - size * 8 + dy)], ['width', round(size * 9)], ['height', round(size * 8)], ['class', cls]]) body.setAttribute(key, String(value))
    return body
  }
  return s(doc, 'g', { class: 'entity' }, layer('entityBack', size * 0.6, size * 0.45), layer('entityFront', 0, 0))
}

function badge(doc, [x, y]) {
  const top = y - 92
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

function agentTile(doc, crew, agent, selected, index) {
  const at = PLACES[agent.id]
  const detail = `${agent.big} ${agent.unit}`.trim()
  return s(doc, 'g', {
    class: ['tile', agent.tone, agent.working ? 'is-working' : 'is-idle', selected === agent.id ? 'is-selected' : ''].filter(Boolean).join(' '),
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
  const slabs = Array.from({ length: Math.min(changes, MAX_SLABS) }, (_, i) => box(doc, [at[0], at[1] - 4 - i * SLAB.step], SLAB, 'slab change'))
  return s(doc, 'g', { class: 'tile branchTile', 'data-agent': 'branch' }, box(doc, at, TILE, 'slab'), slabs)
}

// Changes only when something visible changes, so a refresh in between can keep the running animation.
export function stageKey(crew, now, selected) {
  const board = agentBoard(crew).map(agent => [agent.id, agent.working, agent.doing, agent.big, agent.unit])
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
  const path = route ? walk(...route) : null
  return s(doc, 'svg', { class: 'stageScene', viewBox: `0 0 ${SCENE.width} ${SCENE.height}`, role: 'group', 'aria-label': 'The nine agents and the job moving between them', 'data-key': stageKey(crew, now, selected) },
    floor(doc),
    s(doc, 'path', { class: 'roads', d: ROADS.map(road => walk(...road)).join('') }),
    path ? s(doc, 'path', { class: 'road is-active', d: path, 'data-route': route.join('-') }) : null,
    tiles.map(tile => tile.node),
    s(doc, 'g', { class: 'plaques', 'aria-hidden': 'true' },
      board.map(agent => plaque(doc, PLACES[agent.id], agent.name, `${agent.big} ${agent.unit}`.trim())),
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
  const title = (crew.current?.title ?? '').trim()
  return `${title ? title + ': on' : 'On'} its way from ${name(route[0])} to ${name(route[1])}.`
}
