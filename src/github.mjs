import { execFile } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { createHash } from 'node:crypto'
import { isUtf8 } from 'node:buffer'

const limit = 32 * 1024
const target = 'Nishannt-X/TNM.ai'
const approved = 'sample/pricing.js'

function check(ok, message = 'Unexpected GitHub response') {
  if (!ok) throw new Error(message)
}

// Resolve only standard installation paths. The console also runs from IDEs with custom PATHs.
export function githubExecutable() {
  for (const file of ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh']) {
    try {
      accessSync(file, constants.X_OK)
      return file
    } catch {
      // Try the next standard installation directory.
    }
  }
  throw new Error('GitHub CLI is unavailable in a standard installation directory')
}

// JSON on stdin avoids shell interpretation, gh field expansion and argv size limits.
function gh(endpoint, body = undefined) {
  return new Promise((resolve, reject) => {
    const args = ['api', '--hostname', 'github.com', endpoint]
    if (body) args.push('--method', 'POST', '--input', '-')
    const executable = githubExecutable()
    const child = execFile(executable, args, { timeout: 30000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
      if (error) return reject(new Error('GitHub API request failed'))
      try { resolve(JSON.parse(stdout)) } catch { reject(new Error('Invalid GitHub JSON')) }
    })
    child.stdin.on('error', reject)
    child.stdin.end(body && JSON.stringify(body))
  })
}

function oid(value) {
  check(typeof value === 'string' && /^[a-f0-9]{40}$/.test(value), 'Invalid SHA')
  return value
}

function allowed(path) {
  return typeof path === 'string' && path.length <= 1024 && /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path) &&
    !/\.min\.[^.]+$/i.test(path) && path.split('/').every(part => /^[\w@-][\w@.-]*$/.test(part) &&
      !/^(?:node_modules|vendors?|third[-_]?party|dist|build|coverage|bower_components)$/i.test(part))
}

function regular(file) {
  return file?.type === 'blob' && ['100644', '100755'].includes(file.mode)
}

// Ask for separate issue and PR counts (REST open_issues_count includes both).
async function metadata(repo, api) {
  check(typeof repo === 'string' && /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?\/[\w.-]{1,100}$/i.test(repo) &&
    !['.', '..'].includes(repo.split('/')[1]), 'Invalid repository')
  const [owner, name] = repo.split('/')
  const response = await api('graphql', {
    query: `query($owner:String!,$name:String!) { repository(owner:$owner,name:$name) {
      nameWithOwner visibility primaryLanguage { name } defaultBranchRef { name target { oid } }
      issues(states:OPEN) { totalCount } pullRequests(states:OPEN) { totalCount }
    } }`, variables: { owner, name }
  })
  const r = response.data?.repository
  check(!response.errors && r?.visibility === 'PUBLIC' && r.nameWithOwner.toLowerCase() === repo.toLowerCase(),
    'Expected a public GitHub repository')
  const branch = r.defaultBranchRef?.name
  check(typeof branch === 'string' && branch.length, 'Missing default branch')
  return { repo, branch, sha: oid(r.defaultBranchRef.target.oid), language: r.primaryLanguage?.name ?? null,
    issues: r.issues.totalCount, openPRs: r.pullRequests.totalCount }
}

async function tree(repo, sha, api) {
  const commit = await api(`repos/${repo}/git/commits/${sha}`)
  check(commit.sha === sha)
  const result = await api(`repos/${repo}/git/trees/${oid(commit.tree.sha)}?recursive=1`)
  check(result.sha === commit.tree.sha)
  return result
}

export async function inspectRepo(repo, api = gh) {
  const info = await metadata(repo, api)
  const result = await tree(repo, info.sha, api)
  const paths = result.tree.filter(f => regular(f) && allowed(f.path)).map(f => f.path)
  return { ...info, files: paths.slice(0, 500), truncated: !!result.truncated || paths.length > 500 }
}

async function readPinned(repo, sha, path, api) {
  const root = await tree(repo, sha, api)
  const file = root.tree.find(f => f.path === path)
  check(regular(file) && file.size <= limit, 'Expected a regular source file up to 32 KiB')
  const blob = await api(`repos/${repo}/git/blobs/${oid(file.sha)}`)
  check(blob.sha === file.sha && blob.encoding === 'base64' && typeof blob.content === 'string')
  const bytes = Buffer.from(blob.content, 'base64')
  check(bytes.length === file.size && bytes.toString('base64') === blob.content.replace(/\s/g, '') &&
    isUtf8(bytes) && !bytes.includes(0), 'Invalid UTF-8 source')
  return { text: bytes.toString(), mode: file.mode, base_tree: root.sha }
}

export async function getSource(repo, sha, path, api = gh) {
  oid(sha)
  check(allowed(path), 'Invalid source path')
  await metadata(repo, api)
  return (await readPinned(repo, sha, path, api)).text
}

export async function openDraft({ repo, sha, path, source, candidate }, api = gh) {
  check(repo === target && path === approved, 'Publication not authorized')
  oid(sha)
  check(typeof candidate === 'string' && candidate.trim() && candidate !== source && !candidate.includes('\0') &&
    Buffer.byteLength(candidate) <= limit && Buffer.from(candidate).toString() === candidate, 'Invalid candidate')
  const digest = createHash('sha256').update(JSON.stringify([repo, sha, path, candidate])).digest('hex')
  const branch = 'tnm/repair-' + digest.slice(0, 24)
  const ref = 'refs/heads/' + branch
  const request = (suffix, body = undefined) => api(`repos/${repo}/${suffix}`, body)
  async function fresh() {
    const info = await metadata(repo, api)
    check(info.sha === sha && info.branch !== branch, 'Stale default HEAD')
    return info.branch
  }
  const base = await fresh()
  const { text, mode, base_tree } = await readPinned(repo, sha, path, api)
  check(text === source, 'Stale source bytes')
  // Trees are content-addressed: require the entire proposed tree, not just the changed file.
  const expected = oid((await request('git/trees', { base_tree, tree: [{ path, mode, type: 'blob', content: candidate }] })).sha)
  async function head() {
    const refs = await request('git/matching-refs/heads/' + branch)
    const found = refs.find(item => item.ref === ref)
    if (!found) return null
    const commit = await request('git/commits/' + oid(found.object.sha))
    check(commit.sha === found.object.sha && commit.tree.sha === expected && commit.parents.length === 1 &&
      commit.parents[0].sha === sha, 'Conflicting repair branch')
    return commit.sha
  }
  const pulls = () => request(`pulls?state=all&head=${repo.split('/')[0]}%3A${branch.replace('/', '%2F')}`)
  const title = 'refactor(pricing): simplify shipping thresholds with Tirion'
  let tip = await head()
  if (!tip) {
    check((await pulls()).length === 0, 'Previous pull request exists')
    const commit = await request('git/commits', { message: title, tree: expected, parents: [sha] })
    const revision = oid(commit.sha)
    check(await fresh() === base, 'Default branch changed')
    // Create only. A concurrent publisher may win; never PATCH or force a ref.
    try { await request('git/refs', { ref, sha: revision }) }
    catch (error) { if (!await head()) throw error }
    tip = await head()
    check(tip, 'Missing repair branch')
  }
  let prs = await pulls()
  if (!prs.length) {
    check(await fresh() === base && await head() === tip, 'Branch changed')
    try {
      prs = [await request('pulls', { title, head: branch, base, draft: true,
        body: `Proposed change to \`${path}\` against \`${sha}\`. Pending review.\n\nTirion replaced the nested shipping decision with early returns. Check express precedence and inclusive membership thresholds at $35 and $50. TNM compares the proposal with the original contract before submission. CI must replay the wider pricing grid and evaluate the SonarQube gate on this revision before merge.` })]
    } catch (error) {
      prs = await pulls()
      if (!prs.length) throw error
    }
  }
  const [pr] = prs
  check(prs.length === 1 && pr.state === 'open' && pr.draft === true && pr.head.ref === branch &&
    pr.head.sha === tip && pr.head.repo?.full_name === repo && pr.base.repo?.full_name === repo &&
    pr.base.ref === base && pr.base.sha === sha && Number.isSafeInteger(pr.number) && pr.number > 0,
  'Conflicting pull request')
  check(await head() === tip && await fresh() === base, 'Branch changed')
  return { url: `https://github.com/${repo}/pull/${pr.number}`, number: pr.number, branch }
}
