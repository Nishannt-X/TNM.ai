import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync } from 'node:fs'

const exec = promisify(execFile)
export const projectRepo = 'Nishannt-X/TNM.ai'

async function output(command, args) {
  try {
    const { stdout } = await exec(command,args,{ timeout: 9000, maxBuffer: 8192 })
    return stdout.trim()
  } catch { return null }
}

export async function connections() {
  const [tirion, key] = await Promise.all([
    output('tirion',['--version']),
    output('gh',['variable','get','SONAR_PROJECT_KEY','--repo',projectRepo])
  ])
  const omega=JSON.parse(readFileSync(new URL('../node_modules/@future-agi/omega-core/package.json',import.meta.url),'utf8')).version
  const info={ tirion, omega, key, gate: null }
  if (key) {
    try {
      const query = new URLSearchParams({projectKey:key})
      const result = await fetch('https://sonarcloud.io/api/qualitygates/project_status?' + query, {signal:AbortSignal.timeout(7000)})
      if (result.ok) info.gate=(await result.json()).projectStatus?.status ?? null
    } catch { /* Keep the project link available when the public API is offline. */ }
  }
  return info
}
