// A small fake world for the supervisor: a branch in memory, a tiny shop on disk and outside services that always answer.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function world() {
  const root = mkdtempSync(join(tmpdir(), 'tnm-night-'))
  const dir = join(root, 'integration')
  mkdirSync(join(dir, 'shop'), { recursive: true })
  mkdirSync(join(dir, 'test'))
  writeFileSync(join(dir, 'shop/tax.mjs'), 'export const tax = 1\n')
  writeFileSync(join(dir, 'shop/errors.mjs'), '')
  writeFileSync(join(dir, 'test/shop-tax.test.mjs'), "import { tax } from '../shop/tax.mjs'\n")
  writeFileSync(join(dir, 'shop/backlog.json'), JSON.stringify([{ id: 'SHOP-1', title: 'Gift cards', module: 'shop/giftcards.mjs', criteria: ['works'] }]))
  const git = { heads: ['a'.repeat(40)], messages: [], pushes: 0, resets: 0 }
  const integration = {
    dir, head: async () => git.heads.at(-1),
    apply: async patch => { if (patch.startsWith('write ')) writeFileSync(join(dir, patch.slice(6)), 'export const x = ' + git.heads.length + '\n') },
    commit: async text => { git.messages.push(text); git.heads.push(String(git.heads.length).repeat(40)); return git.heads.at(-1) },
    find: async text => { const i = git.messages.findLastIndex(m => m.includes(text)); return i < 0 ? null : git.heads[i + 1] }, reset: async sha => { git.resets++; git.heads.push(sha) }, push: async () => { git.pushes++ }
  }
  const deps = {
    repoDir: root, runsDir: join(root, 'runs'), signals: false, pollMs: 0, lastStartMs: 0, sleep: ms => new Promise(r => setTimeout(r, Math.min(ms, 40))),
    openIntegration: async () => integration, mutationScore: async () => ({ killed: 9, total: 10, score: 0.9, survivors: [] }), coverageOf: async () => 90,
    runShopSuite: async () => ({ ok: true, pass: 24 + git.messages.length, fail: 0, failures: [] }),
    ciStatus: async () => 'passed', ensureDraft: async () => ({ number: 7, url: 'https://github.com/x/y/pull/7' }),
    sonarStatus: async ({ sha }) => ({ fresh: true, revision: sha, gate: 'OK', failing: [], issues: [], total: 3 - git.messages.length, coverage: 90 }),
    ask: async () => '', agent: async () => ({ text: '', result: { verdict: 'approve' } })
  }
  return { root, git, deps, dir, read: name => readFileSync(join(root, 'runs/n1', name), 'utf8'), clean: () => rmSync(root, { recursive: true, force: true }) }
}

export const FLAGS = ['n1', '--hours', '0.0006', '--heartbeat-ms', '300', '--lanes', '1']
