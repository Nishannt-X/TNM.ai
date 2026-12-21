import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getSource, inspectRepo, openDraft } from '../src/github.mjs'

const repo = 'Nishannt-X/TNM.ai'
const sha = 'a'.repeat(40)
const path = 'sample/pricing.js'
const source = '\ufeff// café\r\n'
const input = { repo, sha, path, source, candidate: '// proposed\n' }
const root = 'b'.repeat(40), blob = 'c'.repeat(40), expected = 'd'.repeat(40), tip = 'e'.repeat(40)

function fixture(name = repo) {
  const file = { path, type: 'blob', mode: '100644', sha: blob, size: Buffer.byteLength(source) }
  const state = {
    file, files: [file], bytes: Buffer.from(source), truncated: false, refs: [], prs: [], writes: [],
    metadata: { nameWithOwner: name, visibility: 'PUBLIC', primaryLanguage: { name: 'JavaScript' },
      defaultBranchRef: { name: 'main', target: { oid: sha } }, issues: { totalCount: 7 }, pullRequests: { totalCount: 2 } },
    commit: { sha: tip, tree: { sha: expected }, parents: [{ sha }] }
  }
  state.api = async (endpoint, body) => {
    if (endpoint === 'graphql') {
      const [owner, project] = name.split('/')
      assert.deepEqual(body.variables, { owner, name: project })
      return { data: { repository: state.metadata } }
    }
    const route = endpoint.slice(`repos/${name}/`.length)
    assert.equal(endpoint, `repos/${name}/${route}`)
    if (body) state.writes.push(route)
    if (route === `git/commits/${sha}`) return { sha, tree: { sha: root } }
    if (route === `git/trees/${root}?recursive=1`) return { sha: root, tree: state.files, truncated: state.truncated }
    if (route === `git/blobs/${blob}`) return { sha: blob, encoding: 'base64', content: state.bytes.toString('base64') }
    if (route === 'git/trees') {
      assert.deepEqual(body, { base_tree: root, tree: [{ path, mode: file.mode, type: 'blob', content: input.candidate }] })
      return { sha: expected }
    }
    if (route.startsWith('git/matching-refs/heads/tnm/repair-')) return state.refs
    if (route === 'git/commits') {
      assert.deepEqual(body.parents, [sha])
      assert.equal(body.tree, expected)
      return state.commit
    }
    if (route === `git/commits/${tip}`) return state.commit
    if (route === 'git/refs') {
      assert.match(body.ref, /^refs\/heads\/tnm\/repair-[a-f0-9]+$/)
      assert.equal(body.sha, tip)
      assert.equal(state.refs.length, 0)
      state.refs.push({ ref: body.ref, object: { sha: tip } })
      if (state.race) throw new Error('ref exists')
      return state.refs[0]
    }
    if (route.startsWith('pulls?state=all&head=Nishannt-X%3Atnm%2Frepair-')) return [...state.prs]
    if (route === 'pulls') {
      assert.equal(body.draft, true)
      assert.equal(body.base, 'main')
      assert.equal('refs/heads/' + body.head, state.refs[0].ref)
      assert.match(body.body, /pending review/i)
      const project = { full_name: repo }
      state.prs.push({ number: 8, draft: body.draft, state: 'open', head: { ref: body.head, sha: tip, repo: project },
        base: { ref: body.base, sha, repo: project } })
      if (state.race) throw new Error('PR exists')
      return state.prs[0]
    }
    assert.fail(endpoint)
  }
  return state
}

test('inspect public default revision, filter tree modes and vendor paths, cap files', async () => {
  const other = 'example/demo'
  const f = fixture(other)
  f.files.push({ ...f.file, path: 'src/app.tsx', mode: '100755' }, { ...f.file, path: 'link.js', mode: '120000' },
    ...['vendor/lib.js', 'lib/node_modules/pkg/index.js', 'dist/main.js', 'x.min.js', 'a.json'].map(path => ({ ...f.file, path })))
  assert.deepEqual(await inspectRepo(other, f.api), { repo: other, branch: 'main', sha, files: [path, 'src/app.tsx'],
    truncated: false, language: 'JavaScript', issues: 7, openPRs: 2 })
  f.truncated = true
  assert.equal((await inspectRepo(other, f.api)).truncated, true)
  f.truncated = false
  for (let i = 0; i < 500; i++) f.files.push({ ...f.file, path: `${i}.ts` })
  const result = await inspectRepo(other, f.api)
  assert.equal(result.files.length, 500)
  assert.equal(result.truncated, true)
})

test('read pinned UTF-8 bytes even after HEAD advances, reject links, invalid bytes and oversized blobs', async () => {
  const f = fixture()
  f.metadata.defaultBranchRef.target.oid = tip
  const read = () => getSource(repo, sha, path, f.api)
  assert.equal(await read(), source)
  f.file.mode = '120000'
  await assert.rejects(read(), /regular/)
  f.file.mode = '100644'
  f.bytes = Buffer.from([255])
  f.file.size = 1
  await assert.rejects(read(), /UTF-8/)
  f.file.size = 32769
  await assert.rejects(read(), /32 KiB/)
})

test('refuse private, malformed and unauthorized inputs before writes', async () => {
  const f = fixture()
  f.metadata.visibility = 'PRIVATE'
  await assert.rejects(inspectRepo(repo, f.api), /public/)
  await assert.rejects(getSource(repo, sha, path, f.api), /public/)
  await assert.rejects(openDraft(input, f.api), /public/)
  for (const invalid of ['../x.js', '/x.js', 'x\\a.ts', 'x%2Fa.js', 'x.js?ref=a.js', 'vendor/a.js', 'x.yml']) {
    await assert.rejects(getSource(repo, sha, invalid, f.api), /path/)
  }
  await assert.rejects(inspectRepo('github.com/user/repo', f.api), /repository/)
  await assert.rejects(getSource(repo, 'main', path, f.api), /SHA/)
  for (const fields of [{ repo: 'other/project' }, { path: 'other.js' }, { candidate: source }, { candidate: 'é'.repeat(17000) }]) {
    await assert.rejects(openDraft({ ...input, ...fields }, f.api), /authorized|candidate/)
  }
  assert.deepEqual(f.writes, [])
})

test('stale base or changed source bytes prevent even object creation', async () => {
  const f = fixture()
  await assert.rejects(openDraft({ ...input, source: source.trim() }, f.api), /Stale source/)
  f.metadata.defaultBranchRef.target.oid = tip
  await assert.rejects(openDraft(input, f.api), /HEAD/)
  assert.deepEqual(f.writes, [])
})

test('create only a draft, recover concurrent creation and replay without overwriting', async () => {
  for (const race of [false, true]) {
    const f = fixture()
    f.race = race
    const result = await openDraft(input, f.api)
    assert.deepEqual(result, { url: `https://github.com/${repo}/pull/8`, number: 8, branch: f.prs[0].head.ref })
    assert.deepEqual(await openDraft(input, f.api), result)
    assert.deepEqual(f.writes, ['git/trees', 'git/commits', 'git/refs', 'pulls', 'git/trees'])
  }
})

test('refuse replaced branch, foreign head or closed PR on replay', async () => {
  const f = fixture()
  await openDraft(input, f.api)
  f.commit.tree.sha = root
  await assert.rejects(openDraft(input, f.api), /Conflicting repair branch/)
  f.commit.tree.sha = expected
  f.prs[0].head.repo = { full_name: 'other/project' }
  await assert.rejects(openDraft(input, f.api), /Conflicting pull request/)
  f.prs[0].head.repo = { full_name: repo }
  f.prs[0].state = 'closed'
  await assert.rejects(openDraft(input, f.api), /Conflicting pull request/)
  assert.equal(f.prs.length, 1)
  assert.equal(f.refs.length, 1)
})
