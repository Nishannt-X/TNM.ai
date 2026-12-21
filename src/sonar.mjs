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
