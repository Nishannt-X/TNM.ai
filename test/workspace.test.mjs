import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyToCopy, createWorkspace, openIntegration, readPatch } from '../src/workspace.mjs'

const GIT = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false']

function git(cwd, ...args) {
  return execFileSync('git', [...GIT, ...args], { cwd, encoding: 'utf8' }).trim()
}

function temp(t, prefix = 'tnm-ws-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function shopApp(root) {
  mkdirSync(join(root, 'shop'), { recursive: true })
  mkdirSync(join(root, 'test'), { recursive: true })
  writeFileSync(join(root, 'shop', 'price.mjs'), 'export function price(n) {\n  return n * 2\n}\n')
  writeFileSync(join(root, 'shop', 'SPEC.md'), '# Spec\nprice doubles\n')
  writeFileSync(join(root, 'shop', 'backlog.json'), '[]\n')
  writeFileSync(join(root, 'test', 'shop-price.test.mjs'), "import { test } from 'node:test'\ntest('x', () => {})\n")
  writeFileSync(join(root, 'test', 'unrelated.test.mjs'), 'not part of the shop\n')
  writeFileSync(join(root, 'README.md'), 'outside the shop\n')
  return root
}

test('createWorkspace builds a minimal repo committed as base', async t => {
  const app = shopApp(temp(t))
  const to = join(temp(t), 'ws')
  const ws = await createWorkspace({ from: app, to })
  assert.equal(ws.dir, to)
  assert.deepEqual(git(to, 'ls-files').split('\n').sort(), ['.gitignore', 'package.json', 'shop/SPEC.md', 'shop/backlog.json', 'shop/price.mjs', 'test/shop-price.test.mjs'])
  assert.equal(git(to, 'log', '--format=%s'), 'base')
  assert.equal(git(to, 'rev-parse', 'HEAD'), ws.base)
  assert.equal(git(to, 'status', '--porcelain'), '')
  const pkg = JSON.parse(readFileSync(join(to, 'package.json'), 'utf8'))
  assert.equal(pkg.type, 'module')
  assert.match(pkg.scripts.test, /shop-\*\.test\.mjs/)
  assert.equal(existsSync(join(to, 'README.md')), false)
  assert.equal(existsSync(join(to, 'test', 'unrelated.test.mjs')), false)
})

test('createWorkspace replaces an old directory and links node_modules', async t => {
  const app = shopApp(temp(t))
  const modules = temp(t, 'tnm-modules-')
  const to = join(temp(t), 'ws')
  mkdirSync(to)
  writeFileSync(join(to, 'stale.txt'), 'old')
  await createWorkspace({ from: app, to, modulesDir: modules })
  assert.equal(existsSync(join(to, 'stale.txt')), false)
  assert.equal(lstatSync(join(to, 'node_modules')).isSymbolicLink(), true)
  // the link is ignored, so it never shows up in a patch
  assert.equal((await readPatch(to)).patch, '')
  await assert.rejects(createWorkspace({ from: app, to: join(app, 'inside') }), /separate/)
  await assert.rejects(createWorkspace({ from: join(app, 'shop'), to: app }), /separate/)
  assert.equal(existsSync(join(app, 'shop', 'price.mjs')), true)
})

test('readPatch reports modified, added and deleted files with line counts', async t => {
  const app = shopApp(temp(t))
  const to = join(temp(t), 'ws')
  await createWorkspace({ from: app, to })
  assert.deepEqual(await readPatch(to), { patch: '', files: [] })
  writeFileSync(join(to, 'shop', 'price.mjs'), 'export function price(n) {\n  return n * 3\n}\nexport const unit = 1\n')
  writeFileSync(join(to, 'shop', 'fresh.mjs'), 'export const a = 1\nexport const b = 2\n')
  writeFileSync(join(to, 'test', 'shop-fresh.test.mjs'), 'one\n')
  rmSync(join(to, 'shop', 'backlog.json'))
  const { patch, files } = await readPatch({ dir: to })
  const byPath = Object.fromEntries(files.map(f => [f.path, f]))
  assert.deepEqual(byPath['shop/price.mjs'], { path: 'shop/price.mjs', added: 2, deleted: 1, status: 'modified' })
  assert.deepEqual(byPath['shop/fresh.mjs'], { path: 'shop/fresh.mjs', added: 2, deleted: 0, status: 'added' })
  assert.deepEqual(byPath['test/shop-fresh.test.mjs'], { path: 'test/shop-fresh.test.mjs', added: 1, deleted: 0, status: 'added' })
  assert.deepEqual(byPath['shop/backlog.json'], { path: 'shop/backlog.json', added: 0, deleted: 1, status: 'deleted' })
  assert.equal(files.length, 4)
  assert.match(patch, /^diff --git a\/shop\/fresh\.mjs b\/shop\/fresh\.mjs\nnew file mode/m)
  assert.match(patch, /^\+export const unit = 1$/m)
  // reading the patch twice gives the same answer and does not commit anything
  assert.equal((await readPatch(to)).patch, patch)
  assert.equal(git(to, 'log', '--format=%s'), 'base')
})

test('readPatch measures against base even if the agent committed', async t => {
  const app = shopApp(temp(t))
  const to = join(temp(t), 'ws')
  await createWorkspace({ from: app, to })
  writeFileSync(join(to, 'shop', 'price.mjs'), 'export const price = 1\n')
  git(to, 'commit', '-qam', 'agent commit')
  const { files } = await readPatch(to)
  assert.deepEqual(files.map(f => f.path), ['shop/price.mjs'])
})

test('applyToCopy gives a fresh workspace plus the patch', async t => {
  const app = shopApp(temp(t))
  const first = join(temp(t), 'a')
  await createWorkspace({ from: app, to: first })
  writeFileSync(join(first, 'shop', 'price.mjs'), 'export function price(n) {\n  return n * 5\n}\n')
  writeFileSync(join(first, 'shop', 'extra.mjs'), 'export const extra = 1\n')
  const { patch, files } = await readPatch(first)
  const second = join(temp(t), 'b')
  const copy = await applyToCopy({ from: app, to: second, patch })
  assert.equal(copy.dir, second)
  assert.equal(readFileSync(join(second, 'shop', 'price.mjs'), 'utf8'), readFileSync(join(first, 'shop', 'price.mjs'), 'utf8'))
  assert.equal(readFileSync(join(second, 'shop', 'extra.mjs'), 'utf8'), 'export const extra = 1\n')
  assert.deepEqual((await readPatch(second)).files, files)
  assert.equal((await readPatch(second)).patch, patch)
  // the original app is untouched
  assert.equal(readFileSync(join(app, 'shop', 'price.mjs'), 'utf8').includes('n * 2'), true)
  // an empty patch is just a fresh workspace
  assert.equal((await readPatch(await applyToCopy({ from: app, to: join(temp(t), 'c'), patch: '' }))).patch, '')
  // a patch that does not fit is an error
  await assert.rejects(applyToCopy({ from: app, to: join(temp(t), 'd'), patch: patch.replace('n * 2', 'n * 9') }), /git apply failed/)
})

function sourceRepo(t) {
  const repo = temp(t, 'tnm-repo-')
  git(repo, 'init', '-q', '-b', 'main')
  shopApp(repo)
  git(repo, 'add', '-A')
  git(repo, 'commit', '-qm', 'initial')
  return repo
}

test('openIntegration creates a worktree on the night branch and reuses it', async t => {
  const repo = sourceRepo(t)
  const dir = join(temp(t), 'night')
  const integration = await openIntegration({ repoDir: repo, dir, branch: 'night/1', baseRef: 'main' })
  assert.equal(integration.dir, dir)
  assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'night/1')
  assert.equal(await integration.head(), git(repo, 'rev-parse', 'main'))
  writeFileSync(join(dir, 'shop', 'price.mjs'), 'export const price = 7\n')
  const sha = await integration.commit('change price')
  assert.equal(sha, await integration.head())
  assert.equal(git(dir, 'log', '-1', '--format=%s'), 'change price')
  assert.equal(await integration.commit('nothing to commit'), null)
  // reuse: same directory, same commits
  const again = await openIntegration({ repoDir: repo, dir, branch: 'night/1', baseRef: 'main' })
  assert.equal(await again.head(), sha)
  // a branch that exists but has no worktree is checked out, not recreated
  rmSync(dir, { recursive: true, force: true })
  git(repo, 'worktree', 'prune')
  const back = await openIntegration({ repoDir: repo, dir, branch: 'night/1', baseRef: 'main' })
  assert.equal(await back.head(), sha)
  await assert.rejects(openIntegration({ repoDir: repo, dir, branch: 'other', baseRef: 'main' }), /expected other/)
})

test('integration applies a workspace patch, resets and pushes', async t => {
  const repo = sourceRepo(t)
  const remote = temp(t, 'tnm-remote-')
  git(remote, 'init', '-q', '--bare')
  git(repo, 'remote', 'add', 'origin', remote)
  const integration = await openIntegration({ repoDir: repo, dir: join(temp(t), 'night'), branch: 'night/2', baseRef: 'main' })
  const base = await integration.head()

  const ws = join(temp(t), 'ws')
  await createWorkspace({ from: integration.dir, to: ws })
  writeFileSync(join(ws, 'shop', 'price.mjs'), 'export function price(n) {\n  return n * 4\n}\n')
  writeFileSync(join(ws, 'shop', 'new.mjs'), 'export const n = 1\n')
  const { patch } = await readPatch(ws)

  await integration.apply(patch)
  assert.equal(readFileSync(join(integration.dir, 'shop', 'price.mjs'), 'utf8').includes('n * 4'), true)
  assert.equal(readFileSync(join(integration.dir, 'shop', 'new.mjs'), 'utf8'), 'export const n = 1\n')
  const sha = await integration.commit('feat: apply patch')
  assert.notEqual(sha, base)
  assert.equal(await integration.apply(''), undefined)
  await assert.rejects(integration.apply(patch), /git apply failed/)

  assert.equal(await integration.push(), true)
  assert.equal(git(remote, 'rev-parse', 'refs/heads/night/2'), sha)

  writeFileSync(join(integration.dir, 'shop', 'junk.mjs'), 'x\n')
  await integration.reset(base)
  assert.equal(await integration.head(), base)
  assert.equal(existsSync(join(integration.dir, 'shop', 'junk.mjs')), false)
  assert.equal(existsSync(join(integration.dir, 'shop', 'new.mjs')), false)
  assert.equal(git(integration.dir, 'status', '--porcelain'), '')
})

test('a patch applies even when the cached timestamps of the branch are stale', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tnm-stale-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo')
  mkdirSync(join(repo, 'shop'), { recursive: true })
  writeFileSync(join(repo, 'shop/a.mjs'), 'export const a = 1\n')
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-qm', 'base')
  const branch = await openIntegration({ repoDir: repo, dir: join(root, 'night'), branch: 'night/x', baseRef: 'main' })
  const file = join(branch.dir, 'shop/a.mjs')
  writeFileSync(file, 'export const a = 1\n')
  utimesSync(file, new Date(0), new Date(0))
  await branch.apply('--- a/shop/a.mjs\n+++ b/shop/a.mjs\n@@ -1 +1 @@\n-export const a = 1\n+export const a = 2\n')
  const sha = await branch.commit('change\n\nJob: x/J001 (builder)')
  assert.match(String(sha), /^[0-9a-f]{40}$/)
  assert.equal(await branch.find('Job: x/J001 '), sha)
  assert.equal(await branch.find('Job: x/J002 '), null)
})
