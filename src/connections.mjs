import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync } from 'node:fs'
import { githubExecutable } from './github.mjs'

const exec = promisify(execFile)
export const projectRepo = 'Nishannt-X/TNM.ai'

export async function connections(run = exec, request = fetch, findGitHub = githubExecutable) {
  async function output(command, args) {
    try {
      const { stdout } = await run(command(), args, { timeout: 9000, maxBuffer: 8192 })
      return stdout.trim()
    } catch { return null }
  }

  const [tirion, key] = await Promise.all([
    output(() => 'tirion',['--version']),
    output(findGitHub,['variable','get','SONAR_PROJECT_KEY','--repo',projectRepo])
  ])
  const omega=JSON.parse(readFileSync(new URL('../node_modules/@future-agi/omega-core/package.json',import.meta.url),'utf8')).version
  const info={ tirion, omega, key, gate: null }
  if (key) {
    try {
      const query = new URLSearchParams({projectKey:key})
      const result = await request('https://sonarcloud.io/api/qualitygates/project_status?' + query, {signal:AbortSignal.timeout(7000)})
      if (result.ok) info.gate=(await result.json()).projectStatus?.status ?? null
    } catch { /* Keep the project link available when the public API is offline. */ }
  }
  return info
}
