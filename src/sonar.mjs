// Only allow findings from the configured project and explicitly approved file.
export async function inspect(project, token, path, request = fetch) {
  if (!project || !token) throw new Error('Set SONAR_PROJECT_KEY and SONAR_TOKEN')
  async function query(endpoint, params) {
    const url = new URL('/api/' + endpoint, 'https://sonarcloud.io')
    url.search = new URLSearchParams(params).toString()
    const response = await request(url, {
      headers: { Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(15000), redirect: 'error'
    })
    if (!response.ok) throw new Error('SonarCloud HTTP ' + response.status)
    return response.json()
  }
  const component = project + ':' + path
  const [gate, findings] = await Promise.all([
    query('qualitygates/project_status', { projectKey: project }),
    query('issues/search', { componentKeys: component, resolved: 'false', types: 'CODE_SMELL', ps: '100' })
  ])
  if (!Array.isArray(findings.issues) || !gate.projectStatus?.status) throw new Error('Invalid Sonar response')
  const issue = findings.issues.find(i => i.component === component &&
    i.type === 'CODE_SMELL' && i.rule === 'javascript:S3358')
  return {
    baseline: gate.projectStatus.status,
    issue: issue ? { key: issue.key, rule: issue.rule, line: issue.line } : null
  }
}

const SAFE_PATH = /^[A-Za-z0-9._/-]+\.(?:mjs|js|ts|mts|cts)$/
const SAFE_KEY = /^[A-Za-z0-9_-]{1,80}$/

export function isSafeSourcePath(file) {
  return typeof file === 'string' && file.length <= 200 && !file.startsWith('/') &&
    !file.includes('..') && !file.includes('//') && SAFE_PATH.test(file)
}

export async function listProjectIssues(project, { expectedSha = '', token = '', request = fetch } = {}) {
  if (!project || !/^[\w.-]{1,120}$/.test(project)) throw new Error('Invalid Sonar project key')
  async function query(endpoint, params) {
    const url = new URL('/api/' + endpoint, 'https://sonarcloud.io')
    url.search = new URLSearchParams(params).toString()
    const headers = token ? { Authorization: 'Bearer ' + token } : {}
    const response = await request(url, { headers, signal: AbortSignal.timeout(15000), redirect: 'error' })
    if (!response.ok) throw new Error('SonarCloud HTTP ' + response.status)
    return response.json()
  }
  const [gate, analyses, findings] = await Promise.all([
    query('qualitygates/project_status', { projectKey: project }),
    query('project_analyses/search', { project, ps: '1' }),
    query('issues/search', { componentKeys: project, resolved: 'false', ps: '100' })
  ])
  if (!Array.isArray(findings.issues) || !gate.projectStatus?.status) throw new Error('Invalid Sonar response')
  const latest = Array.isArray(analyses.analyses) ? analyses.analyses[0] : null
  const revision = typeof latest?.revision === 'string' ? latest.revision : null
  const analyzedAt = typeof latest?.date === 'string' ? latest.date : null
  const prefix = project + ':'
  const issues = []
  for (const item of findings.issues) {
    if (typeof item?.key !== 'string' || !SAFE_KEY.test(item.key)) continue
    if (typeof item.component !== 'string' || !item.component.startsWith(prefix)) continue
    const file = item.component.slice(prefix.length)
    if (!isSafeSourcePath(file)) continue
    const line = Number.isInteger(item.line) && item.line > 0 ? item.line : null
    issues.push({
      key: item.key,
      rule: String(item.rule ?? ''),
      severity: String(item.severity ?? 'INFO'),
      type: String(item.type ?? 'CODE_SMELL'),
      file,
      line,
      message: String(item.message ?? '').slice(0, 300)
    })
  }
  return {
    project,
    baseline: String(gate.projectStatus.status),
    revision,
    analyzedAt,
    stale: Boolean(expectedSha && revision && revision !== expectedSha),
    issues
  }
}
