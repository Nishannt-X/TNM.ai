// What GitHub and SonarQube Cloud say about the night branch. Read-only, except for opening one draft pull request.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { isSafeSourcePath } from './sonar.mjs'

const GH_PATHS = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh']
const FIXED_PATH = '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin'

export function gh(args, input = '') {
  const executable = GH_PATHS.find(file => existsSync(file))
  if (!executable) return Promise.reject(new Error('GitHub CLI not found'))
  return new Promise((resolve, reject) => {
    const child = execFile(executable, args, { timeout: 45000, maxBuffer: 8 << 20, env: { PATH: FIXED_PATH, HOME: process.env.HOME, USER: process.env.USER } },
      (error, stdout, stderr) => error ? reject(new Error('gh: ' + String(stderr || error.message).trim().slice(0, 200))) : resolve(stdout.trim()))
    child.stdin.end(input)
  })
}

export async function ensureDraft({ repo, branch, title, body, run = gh }) {
  const found = JSON.parse(await run(['pr', 'list', '-R', repo, '--head', branch, '--state', 'open', '--json', 'number,url']) || '[]')
  if (found[0]) return found[0]
  const url = await run(['pr', 'create', '-R', repo, '--draft', '--base', 'main', '--head', branch, '--title', title, '--body-file', '-'], body)
  return { number: Number(url.split('/').at(-1)), url }
}

export async function ciStatus({ repo, sha, run = gh }) {
  const rows = JSON.parse(await run(['api', `repos/${repo}/commits/${sha}/check-runs`, '--jq', '[.check_runs[] | {name, status, conclusion}]']) || '[]')
  if (!rows.length || rows.some(row => row.status !== 'completed')) return 'pending'
  return rows.every(row => ['success', 'skipped', 'neutral'].includes(row.conclusion)) ? 'passed' : 'failed'
}

export async function sonarStatus({ project, pr, sha, request = fetch }) {
  async function query(endpoint, params) {
    const url = new URL('/api/' + endpoint, 'https://sonarcloud.io')
    url.search = new URLSearchParams(params).toString()
    const response = await request(url, { signal: AbortSignal.timeout(20000), redirect: 'error' })
    if (!response.ok) throw new Error('SonarCloud HTTP ' + response.status)
    return response.json()
  }
  const pullRequest = String(pr)
  const { pullRequests = [] } = await query('project_pull_requests/list', { project })
  const scan = pullRequests.find(row => row.key === pullRequest)
  if (!scan) return { fresh: false, revision: null, gate: null, issues: [], total: null, coverage: null }
  const [found, gate, measures] = await Promise.all([
    query('issues/search', { componentKeys: project, pullRequest, resolved: 'false', ps: '200' }),
    query('qualitygates/project_status', { projectKey: project, pullRequest }),
    query('measures/component', { component: project, pullRequest, metricKeys: 'new_coverage' })
  ])
  const issues = (found.issues ?? []).map(item => ({
    key: String(item.key), rule: String(item.rule), severity: String(item.severity), type: String(item.type),
    file: String(item.component).slice(project.length + 1), line: Number(item.line) || 1, message: String(item.message).slice(0, 300)
  })).filter(item => isSafeSourcePath(item.file))
  const coverage = measures.component?.measures?.find(row => row.metric === 'new_coverage')
  return {
    fresh: scan.commit?.sha === sha, revision: scan.commit?.sha ?? null, gate: gate.projectStatus?.status ?? null,
    failing: (gate.projectStatus?.conditions ?? []).filter(row => row.status === 'ERROR').map(row => row.metricKey),
    issues, total: found.total ?? issues.length, coverage: coverage ? Number(coverage.period?.value ?? coverage.periods?.[0]?.value ?? coverage.value) : null
  }
}
