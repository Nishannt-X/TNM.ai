import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runNight } from '../src/night-crew.mjs'
import { world } from './night-world.mjs'

const clean = { status: 'clean', files: [], rounds: 1, checked: ['shop/tax.mjs'] }

// ---------- several packages at once ----------

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const linesOf = w => w.read('night-shift.jsonl').trim().split('\n').map(line => JSON.parse(line))

test('makers work side by side, an agent takes one package at a time, and a waiting person stops nobody', async () => {
  const w = world()
  const inside = {}
  let together = 0
  let most = 0
  const seen = []
  const runPackage = async ({ job, workers, log }) => {
    seen.push(job.agent)
    most = Math.max(most, ++together)
    for (const [agent, at] of [[job.agent, 'make'], ['reviewer', 'judge']]) {
      const leave = await workers.enter(agent)
      inside[agent] = (inside[agent] ?? 0) + 1
      assert.equal(inside[agent], 1, agent + ' has two packages')
      log(agent, at, {})
      await pause(at === 'judge' ? 500 : 30)
      log(agent, at + '_done', { outcome: at === 'judge' ? 'approved' : 'done' })
      inside[agent]--
      leave()
    }
    together--
    return { status: 'clean', files: [], rounds: 1, checked: job.module ? [job.module] : [] }
  }
  writeFileSync(join(w.dir, 'shop/backlog.json'), JSON.stringify([1, 2, 3].map(i => ({ id: 'SHOP-' + i, title: 'Item ' + i, module: `shop/item${i}.mjs`, criteria: [] }))))
  try {
    const state = await runNight(['n1', '--hours', '0.0012', '--heartbeat-ms', '300', '--no-push'], { ...w.deps, sleep: pause, runPackage })
    assert.deepEqual([...seen.slice(0, 2)].sort(), ['builder', 'mutation'])
    assert.equal(seen.filter(agent => agent === 'builder').length, 3)
    assert.ok(most >= 2 && most <= 5, 'at once: ' + most)
    assert.equal(new Set(state.jobs.map(job => job.id)).size, state.jobs.length)
    assert.deepEqual(state.active, [])
    const queued = linesOf(w).filter(line => line.event === 'queued')
    assert.ok(queued.length && queued.every(line => line.role === 'reviewer' && line.data.ahead >= 1))
  } finally { w.clean() }
})

test('two packages that do not fit together: the later one starts over once from the new branch', async () => {
  const w = world()
  const tries = []
  const runPackage = async ({ job, from }) => {
    if (job.kind !== 'feature') {
      await pause(60)
      return { status: 'accepted', patch: 'write shop/tax.mjs', files: [{ path: 'shop/tax.mjs' }], proof: 'p', rounds: 1, checked: ['shop/tax.mjs'] }
    }
    tries.push(job.data.previousFailure ?? '')
    const copy = readFileSync(join(from, 'shop/tax.mjs'), 'utf8')
    await pause(400)
    assert.equal(readFileSync(join(from, 'shop/tax.mjs'), 'utf8'), copy, 'the copy moved under the package')
    return { status: 'accepted', patch: 'write shop/giftcards.mjs', files: [{ path: 'shop/giftcards.mjs' }], proof: 'p', rounds: 1 }
  }
  let clash = true
  const runShopSuite = async () => {
    if (w.git.messages.length === 2 && clash) { clash = false; return { ok: false, pass: 1, failures: ['wrap clashes with tax'] } }
    return { ok: true, pass: 24, failures: [] }
  }
  try {
    const state = await runNight(['n1', '--hours', '0.0008', '--heartbeat-ms', '300', '--no-push'], { ...w.deps, sleep: pause, runPackage, runShopSuite })
    assert.equal(tries.length, 2)
    assert.match(tries[1], /other work was saved[\s\S]*clashes/)
    const feature = state.jobs.filter(job => job.kind === 'feature')
    assert.deepEqual(feature.map(job => [job.status, job.attempt, Boolean(job.commit)]), [['accepted', 1, true]])
    assert.ok(linesOf(w).some(line => line.event === 'start_over'))
  } finally { w.clean() }
})

test('all packages on the way survive a restart, and one outage is waited for once', async () => {
  const w = world()
  const file = join(w.root, 'runs/n1/shift.json')
  const item = (id, agent) => ({ job: { id, key: id, kind: 'tests', agent, title: id, module: null, data: {}, attempt: 1 }, agent, title: id, startedAt: 1, step: 'make', waiting: 'reviewer', trail: [] })
  try {
    await runNight(['n1', '--hours', '0.0007', '--heartbeat-ms', '300', '--no-push'], { ...w.deps, runPackage: async () => clean })
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...saved, ended: null, started: Date.now(), active: [item('J091', 'builder'), item('J092', 'mutation')] }))
    const seen = []
    const state = await runNight(['n1', '--hours', '0.0007', '--heartbeat-ms', '300', '--no-push'], {
      ...w.deps, sleep: ms => pause(Math.min(ms, 400)), runPackage: async ({ job }) => { seen.push(job.id); if (seen.length <= 2) { await pause(200); throw Object.assign(new Error('limit'), { kind: 'quota' }) } return clean }
    })
    assert.deepEqual(seen.slice(0, 4), ['J091', 'J092', 'J091', 'J092'])
    assert.equal(state.stats.waits, saved.stats.waits + 1)
    assert.ok(['J091', 'J092'].every(id => state.jobs.some(job => job.id === id)))
  } finally { w.clean() }
})

test('a bug found in another module gets one repair, however many packages met it', async () => {
  const w = world()
  const bug = { title: 'Tax rounds twice', module: 'shop/tax.mjs', expected: '2', actual: '1' }
  const seen = []
  const runPackage = async ({ job }) => {
    seen.push(job.kind)
    if (job.kind === 'feature') return { status: 'accepted', patch: 'write ' + job.module, files: [{ path: job.module }], proof: 'p', rounds: 1, elsewhere: [bug, { ...bug, module: 'shop/gone.mjs' }] }
    if (job.kind === 'bugfix') { await pause(500); return { status: 'accepted', patch: 'write shop/tax.mjs', files: [{ path: 'shop/tax.mjs' }], proof: 'p', rounds: 1, checked: ['shop/tax.mjs'] } }
    return clean
  }
  writeFileSync(join(w.dir, 'shop/backlog.json'), JSON.stringify([1, 2].map(i => ({ id: 'SHOP-' + i, title: 'Item ' + i, module: `shop/item${i}.mjs`, criteria: [] }))))
  try {
    const state = await runNight(['n1', '--hours', '0.0007', '--heartbeat-ms', '300', '--no-push', '--lanes', '1'], { ...w.deps, sleep: pause, runPackage })
    assert.equal(seen.filter(kind => kind === 'bugfix').length, 1)
    assert.deepEqual(state.bugs.map(item => [item.module, item.status]), [['shop/tax.mjs', 'fixed']])
  } finally { w.clean() }
})
