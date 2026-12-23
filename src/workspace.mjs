import { execFile } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'

// Git helpers for the strong crew: the night-branch worktree, throwaway job workspaces and patches.
// Everything here shells out to git in directories the caller names; nothing touches the caller's repo
// beyond the worktree it was asked to open.

const GIT = ['/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git'].find(file => existsSync(file)) ?? '/usr/bin/git'
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }
const FALLBACK_IDENTITY = ['-c', 'user.name=Omega Crew', '-c', 'user.email=crew@omega.local']
const WORKSPACE_PACKAGE = { name: 'shop-workspace', private: true, type: 'module', scripts: { test: 'node --test test/shop-*.test.mjs' } }
const SHOP_TEST = /^shop-[\w.-]+\.test\.mjs$/
const STATUS_NAMES = { A: 'added', M: 'modified', D: 'deleted', T: 'modified', U: 'modified' }

/**
 * Run git and return trimmed stdout. Rejects with the git error text.
 * @param {string[]} args
 * @param {{ cwd: string, input?: string }} options
 */
export function git(args, { cwd, input }) {
  return new Promise((resolvePromise, reject) => {
    const child = execFile(GIT, ['-c', 'core.quotepath=false', ...args], { cwd, env: GIT_ENV, maxBuffer: 64 << 20 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`git ${args[0]} failed: ${String(stderr || error.message).trim().slice(0, 600)}`))
      else resolvePromise(String(stdout))
    })
    if (input !== undefined) child.stdin?.end(input)
  })
}

async function identityArgs(cwd) {
  try {
    const email = (await git(['config', 'user.email'], { cwd })).trim()
    if (email) return []
  } catch {
    // no identity configured: fall back below
  }
  return FALLBACK_IDENTITY
}

async function hasRef(repoDir, ref) {
  try {
    await git(['rev-parse', '--verify', '--quiet', ref], { cwd: repoDir })
    return true
  } catch {
    return false
  }
}

/**
 * Open (or reuse) the git worktree that holds the night branch.
 * @param {{ repoDir: string, dir: string, branch: string, baseRef?: string }} options
 */
export async function openIntegration({ repoDir, dir, branch, baseRef = 'HEAD' }) {
  if (!existsSync(join(dir, '.git'))) {
    mkdirSync(dirname(dir), { recursive: true })
    if (await hasRef(repoDir, `refs/heads/${branch}`)) await git(['worktree', 'add', dir, branch], { cwd: repoDir })
    else await git(['worktree', 'add', '-b', branch, dir, baseRef], { cwd: repoDir })
  } else {
    const current = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir })).trim()
    if (current !== branch) throw new Error(`Integration worktree ${dir} is on ${current}, expected ${branch}`)
  }
  const head = async () => (await git(['rev-parse', 'HEAD'], { cwd: dir })).trim()
  return {
    dir,
    branch,
    head,
    /** Commit everything in the worktree. Returns the new sha, or null when nothing changed. */
    async commit(message) {
      await git(['add', '-A'], { cwd: dir })
      const dirty = (await git(['status', '--porcelain'], { cwd: dir })).trim()
      if (!dirty) return null
      await git([...(await identityArgs(dir)), '-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-q', '-m', message], { cwd: dir })
      return head()
    },
    /** The recent commit whose message contains `text`, or null. Lets a restarted supervisor see its own work. */
    async find(text) {
      return (await git(['log', '--max-count=1', '--fixed-strings', `--grep=${text}`, '--format=%H'], { cwd: dir })).trim() || null
    },
    async apply(patch) {
      if (!String(patch ?? '').trim()) return
      // Without --index: git would refuse a good patch when only the cached timestamps are stale. commit() stages everything.
      await git(['apply', '--whitespace=nowarn', '-'], { cwd: dir, input: patch })
    },
    async reset(sha) {
      await git(['reset', '--hard', '-q', sha], { cwd: dir })
      await git(['clean', '-fdq'], { cwd: dir })
    },
    /** Undo anything that was not committed, after a crash in the middle of a save. */
    async clean() {
      await git(['reset', '--hard', '-q', 'HEAD'], { cwd: dir })
      await git(['clean', '-fdq'], { cwd: dir })
    },
    async push(remote = 'origin') {
      await git(['push', '-u', remote, branch], { cwd: dir })
      return true
    }
  }
}

function inside(parent, child) {
  const rel = resolve(child)
  const root = resolve(parent)
  return rel === root || rel.startsWith(root + sep)
}

function dirOf(workspace) {
  return typeof workspace === 'string' ? workspace : workspace.dir
}

/**
 * A fresh minimal git repo holding shop/, test/shop-*.test.mjs and a tiny package.json, committed as `base`.
 * @param {{ from: string, to: string, modulesDir?: string }} options
 */
export async function createWorkspace({ from, to, modulesDir }) {
  const source = resolve(from)
  const target = resolve(to)
  if (inside(target, source) || inside(source, target)) throw new Error('Workspace and source must be separate directories')
  rmSync(target, { recursive: true, force: true })
  mkdirSync(join(target, 'test'), { recursive: true })
  if (existsSync(join(source, 'shop'))) cpSync(join(source, 'shop'), join(target, 'shop'), { recursive: true, filter: file => basename(file) !== 'node_modules' })
  const testDir = join(source, 'test')
  if (existsSync(testDir)) {
    for (const name of readdirSync(testDir).filter(file => SHOP_TEST.test(file))) cpSync(join(testDir, name), join(target, 'test', name))
  }
  writeFileSync(join(target, 'package.json'), JSON.stringify(WORKSPACE_PACKAGE, null, 2) + '\n')
  writeFileSync(join(target, '.gitignore'), 'node_modules\n')
  if (modulesDir && existsSync(modulesDir)) symlinkSync(resolve(modulesDir), join(target, 'node_modules'))
  await git(['init', '-q'], { cwd: target })
  await git(['add', '-A'], { cwd: target })
  await git([...FALLBACK_IDENTITY, '-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-q', '-m', 'base'], { cwd: target })
  await git(['tag', '-f', 'base'], { cwd: target })
  return { dir: target, base: (await git(['rev-parse', 'HEAD'], { cwd: target })).trim() }
}

function splitZ(text) {
  const parts = text.split('\0')
  if (parts.at(-1) === '') parts.pop()
  return parts
}

/**
 * The workspace's changes against `base`, untracked files included.
 * @param {string | { dir: string }} workspace
 * @returns {Promise<{ patch: string, files: Array<{ path: string, added: number, deleted: number, status: string }> }>}
 */
export async function readPatch(workspace) {
  const cwd = dirOf(workspace)
  const base = (await hasRef(cwd, 'refs/tags/base')) ? 'base' : 'HEAD'
  await git(['add', '-A', '--intent-to-add', '.'], { cwd })
  const diffArgs = ['--no-color', '--no-ext-diff', '--no-renames']
  const patch = await git(['diff', ...diffArgs, base], { cwd })
  const status = new Map()
  const names = splitZ(await git(['diff', ...diffArgs, '--name-status', '-z', base], { cwd }))
  for (let i = 0; i + 1 < names.length; i += 2) status.set(names[i + 1], STATUS_NAMES[names[i][0]] ?? 'modified')
  const files = []
  // numstat -z (no renames) prints "added<TAB>deleted<TAB>path" records separated by NUL
  for (const record of splitZ(await git(['diff', ...diffArgs, '--numstat', '-z', base], { cwd }))) {
    const [added, deleted, ...rest] = record.split('\t')
    const path = rest.join('\t')
    files.push({ path, added: Number(added) || 0, deleted: Number(deleted) || 0, status: status.get(path) ?? 'modified' })
  }
  return { patch, files }
}

/**
 * A fresh workspace with `patch` applied on top (left uncommitted, so readPatch returns the same change).
 * @param {{ from: string, to: string, patch: string, modulesDir?: string }} options
 */
export async function applyToCopy({ from, to, patch, modulesDir }) {
  const workspace = await createWorkspace({ from, to, modulesDir })
  if (String(patch ?? '').trim()) await git(['apply', '--whitespace=nowarn', '-'], { cwd: workspace.dir, input: patch })
  return workspace
}

/** A scratch directory under `parent` (or the OS temp dir). */
export function scratchDir(prefix, parent = tmpdir()) {
  mkdirSync(parent, { recursive: true })
  return mkdtempSync(join(parent, prefix))
}
