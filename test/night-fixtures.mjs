// Shared version 2 crews for the night format and view tests. Not a test file, so `node --test test/*.test.mjs` skips it.
export const T0 = Date.UTC(2026, 11, 22, 1, 0)
export const HOUR = 3600000
export const iso = minutes => new Date(T0 + minutes * 60000).toISOString()
export const PR = 'https://github.com/Nishannt-X/TNM.ai/pull/7'
export const sha = letter => letter.repeat(40)

const metrics = (extra = {}) => ({ tests: null, coverage: null, mutationScore: null, sonarIssues: null, gate: null, features: null, modules: null, ...extra })
const zero = { tirionCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, waits: 0, waitedMin: 0, restarts: 0, omegaCheckpoints: 0, omegaResumes: 0, heartbeats: 0, maxGapMs: 0 }

export function emptyCrew(extra = {}) {
  return {
    version: 2, id: 'fresh', name: 'fresh', target: null, started: T0, deadline: T0 + 6 * HOUR, ended: null, updated: T0, cycle: 0, branch: null, pr: null,
    headSha: null, current: null, agents: [], before: metrics(), now: metrics(), jobs: [], bugs: [], stats: { ...zero }, timeline: [], lastHeartbeat: null,
    silenceMs: null, report: null, digest: null, contracts: [], ...extra
  }
}

const job = (id, agent, status, extra = {}) => ({
  id, kind: 'feature', agent, title: 'Job ' + id, status, proof: null, summary: null, reason: null, rounds: 1, attempt: 1, killed: null, findings: null,
  commit: null, startedAt: T0, endedAt: T0 + 60000, review: null, ...extra
})

const contract = (id, status, extra = {}) => ({
  id, status, title: 'Refunds round once', rule: 'Every refund is rounded once, at the end.', why: 'Refunds were a cent short.', module: 'shop/refunds.mjs',
  testFile: 'test/shop-contract-refunds.test.mjs', proof: 'Fails on the old code, passes on the fixed code.', run: 'night2', jobId: 'J013', bugId: 'B1',
  commits: {}, proposedAt: iso(120), decidedAt: status === 'proposed' ? null : iso(130), note: null, ...extra
})

export function runningCrew(extra = {}) {
  return {
    ...emptyCrew(),
    id: 'night2', name: 'Corner Shop night', target: 'Corner Shop', updated: T0 + 251 * 60000, cycle: 3, branch: 'night/corner-shop',
    pr: { number: 7, url: PR }, headSha: sha('f'),
    current: { jobId: 'J009', agent: 'fixer', title: 'Make 3 failing tests pass in refunds.mjs', step: 'fix', since: T0 + 240 * 60000,
      trail: [
        { agent: 'scout', at: 'plan', outcome: 'done', note: 'Refunds handle money' }, { agent: 'hunter', at: 'hunt', outcome: 'found', note: 'Half cent is lost' },
        { agent: 'reviewer', at: 'judge', outcome: 'confirmed', note: 'Seen on 1.005' }, { agent: 'fixer', at: 'fix', outcome: null, note: '' }
      ] },
    agents: [
      { id: 'scout', name: 'Scout', does: 'Finds the work and picks the next job', status: 'idle', doing: null, accepted: 9, held: 0, tried: 9, metric: '9 jobs planned' },
      { id: 'builder', name: 'Builder', does: 'Builds features', status: 'idle', doing: null, accepted: 2, held: 0, tried: 2, metric: '2 features built' },
      { id: 'hunter', name: 'Bug Hunter', does: 'Proves bugs with failing tests', status: 'idle', doing: null, accepted: 1, held: 0, tried: 1, metric: '2 bugs proved' },
      { id: 'fixer', name: 'Fixer', does: 'Makes the failing tests pass', status: 'working', doing: 'Make 3 failing tests pass in refunds.mjs', accepted: 1, held: 1, tried: 2, metric: '1 fix accepted' },
      { id: 'keeper', name: 'Contract Keeper', does: 'Turns fixed bugs into rules', status: 'idle', doing: null, accepted: 1, held: 0, tried: 1, metric: '1 rule drafted' },
      { id: 'sonar', name: 'Sonar Fixer', does: 'Clears SonarQube findings', status: 'idle', doing: null, accepted: 1, held: 0, tried: 1, metric: '5 findings fixed' },
      { id: 'mutation', name: 'Mutation Hunter', does: 'Writes tests that catch planted bugs', status: 'idle', doing: null, accepted: 1, held: 1, tried: 2, metric: '6 planted bugs caught' },
      { id: 'reviewer', name: 'Reviewer', does: 'Challenges every change', status: 'idle', doing: null, accepted: 6, held: 3, tried: 9, metric: '3 of 9 reviews sent back' },
      { id: 'sentinel', name: 'Sentinel', does: 'Re-tests the night branch', status: 'idle', doing: null, accepted: 6, held: 0, tried: 6, metric: '6 commits verified' }
    ],
    before: metrics({ tests: 10, coverage: 61.54, mutationScore: 0.4, sonarIssues: 9, gate: 'ERROR', features: 0, modules: 3 }),
    now: metrics({ tests: 31, coverage: 78, mutationScore: 0.9, sonarIssues: 4, gate: 'OK', features: 2, modules: 5 }),
    jobs: [
      job('J001', 'builder', 'accepted', { title: 'Refund requests', summary: 'Customers can ask for a refund.', proof: '9 of 12 mutants killed', commit: sha('1'), endedAt: T0 + 10 * 60000 }),
      job('J002', 'builder', 'accepted', { title: '<b>Loyalty points</b>', summary: 'Points on every order.', proof: '8 of 10 mutants killed', commit: sha('2'), endedAt: T0 + 20 * 60000 }),
      job('J003', 'hunter', 'accepted', { kind: 'bughunt', title: 'Compare refunds.mjs with the spec', proof: '2 failing tests', commit: null, endedAt: T0 + 30 * 60000 }),
      job('J004', 'sonar', 'accepted', { kind: 'sonar', title: 'Fix findings in cart.mjs', findings: 5, commit: 'abcdef1', endedAt: T0 + 40 * 60000 }),
      job('J005', 'mutation', 'accepted', { kind: 'tests', title: 'Kill survivors in totals.mjs', killed: 6, proof: '6 of 8 survivors killed', endedAt: T0 + 50 * 60000 }),
      job('J006', 'fixer', 'accepted', { kind: 'bugfix', title: 'Fix refund rounding', summary: 'Rounds half cents up.', proof: 'Hunter tests pass', commit: sha('6'), endedAt: T0 + 60 * 60000 }),
      job('J013', 'keeper', 'accepted', { kind: 'contract', title: 'Rule: refunds round once', summary: 'A rule with a test.', proof: 'Test fails on the old code', commit: null, startedAt: T0 + 115 * 60000, endedAt: T0 + 120 * 60000 }),
      job('J007', 'builder', 'held', { title: 'Gift cards', reason: 'Tests failed on round 3', rounds: 3, endedAt: T0 + 70 * 60000 }),
      job('J008', 'mutation', 'held', { kind: 'tests', title: 'Kill survivors in tax.mjs', reason: null, review: { verdict: 'request_changes', risk: 'medium', notes: 'Tests only repeat the code' }, endedAt: T0 + 80 * 60000 }),
      job('J010', 'fixer', 'held', { title: 'Repair CI', reason: 'Gate still failing', rounds: 2, endedAt: T0 + 90 * 60000 }),
      job('J011', 'sonar', 'held', { title: 'Fix findings in tax.mjs', reason: 'Only comments changed', endedAt: T0 + 100 * 60000 }),
      job('J012', 'hunter', 'clean', { kind: 'bughunt', title: 'Compare tax.mjs with the spec', endedAt: T0 + 110 * 60000 })
    ],
    bugs: [
      { id: 'B1', title: 'Refund rounds down', module: 'shop/refunds.mjs', status: 'fixed', expected: '1.00', actual: '0.99', foundBy: 'hunter', commit: sha('6'),
        items: [{ title: 'Half cent is lost', expected: '1.00', actual: '0.99' }, { title: 'Two halves are lost', expected: '2.00', actual: '1.98' }] },
      { id: 'B2', title: 'Negative quantity accepted', module: 'shop/cart.mjs', status: 'found', expected: 'An error', actual: 'A credit', foundBy: 'hunter', commit: null, items: [] },
      { id: 'B3', title: 'Maybe wrong total', module: 'shop/totals.mjs', status: 'noticed', expected: null, actual: null, foundBy: null, commit: null, items: [] },
      { id: 'B4', title: 'Not a bug', module: 'shop/tax.mjs', status: 'dismissed', expected: null, actual: null, foundBy: null, commit: null, items: [] }
    ],
    contracts: [
      contract('C1', 'proposed'),
      contract('C2', 'approved', { title: 'Rounding is enforced', commits: { night2: sha('7') } }),
      contract('C3', 'approved', { title: 'Totals add up', commits: {} }),
      contract('C4', 'approved', { title: 'Tax is never negative', note: 'night2: its module is not on the branch' }),
      contract('C5', 'rejected', { title: 'A rule nobody wanted' })
    ],
    stats: { tirionCalls: 41, inputTokens: 2000, outputTokens: 900, costUsd: 3.2, waits: 2, waitedMin: 25, restarts: 1, omegaCheckpoints: 88, omegaResumes: 2, heartbeats: 250, maxGapMs: 0 },
    timeline: [
      { at: iso(0), role: 'shift', event: 'start', data: { hours: 6 } },
      { at: iso(1), role: 'scout', event: 'sonar_scan', data: { open: 9, gate: 'ERROR' } },
      { at: iso(2), role: 'scout', event: 'planned', data: { job: { id: 'J001', kind: 'feature', agent: 'builder', title: 'Refund requests' } } },
      { at: iso(3), role: 'tirion', event: 'call', data: { role: 'work', model: 'sonnet', inputTokens: 12000, outputTokens: 800, ms: 42000 } },
      { at: iso(4), role: 'builder', event: 'work1', data: { files: 2, lines: 80, title: 'Refund requests' } },
      { at: iso(5), role: 'job', event: 'check1', data: { ok: false, stage: 'suite', fail: 2, reason: 'Two tests fail' } },
      { at: iso(6), role: 'job', event: 'check2', data: { ok: true, pass: 12 } },
      { at: iso(7), role: 'job', event: 'review2', data: { verdict: 'approve', risk: 'low', notes: 'Looks right' } },
      { at: iso(8), role: 'job', event: 'review1', data: { verdict: 'request_changes', risk: 'medium' } },
      { at: iso(9), role: 'release', event: 'accepted', data: { title: 'Refund requests', proof: '9 of 12 mutants killed', agent: 'builder' } },
      { at: iso(10), role: 'sentinel', event: 'measured', data: { tests: 22, coverage: 70.5, mutationScore: 0.8 } },
      { at: iso(11), role: 'sentinel', event: 'pushed', data: { sha: sha('1'), branch: 'night/corner-shop' } },
      { at: iso(12), role: 'sentinel', event: 'ci', data: { conclusion: 'success', sha: sha('1') } },
      { at: iso(13), role: 'bus', event: 'published', data: { type: 'bug.noticed', bug: { title: 'Refund rounds down', module: 'shop/refunds.mjs' } } },
      { at: iso(14), role: 'bus', event: 'published', data: { type: 'bug.proved', bug: { title: 'Refund rounds down', expected: '1.00', actual: '0.99' } } },
      { at: iso(15), role: 'release', event: 'held', data: { title: 'Gift cards', reason: 'Tests failed on round 3', agent: 'builder' } },
      { at: iso(16), role: 'sentinel', event: 'reverted', data: { sha: sha('2'), reason: 'CI failed' } },
      { at: iso(17), role: 'release', event: 'clean', data: { title: 'tax.mjs', agent: 'hunter' } },
      { at: iso(18), role: 'shift', event: 'resume', data: { boot: 2, gapMs: 600000 } },
      { at: iso(19), role: 'scout', event: 'no_work', data: { reason: 'backlog_empty' } },
      { at: iso(20), role: 'omega', event: 'whatever', data: {} },
      { at: iso(21), role: 'shift', event: 'working', data: {} }
    ],
    lastHeartbeat: iso(251), report: '# Morning report\n- **6** changes accepted\n<script>alert(1)</script>', digest: 'digest <b>text</b>', ...extra
  }
}

export function finishedCrew(extra = {}) {
  const base = runningCrew()
  return {
    ...base, id: 'done2', name: 'Last night', ended: T0 + 6 * HOUR, updated: T0 + 6 * HOUR, current: null,
    jobs: base.jobs.filter(item => ['J001', 'J002', 'J007'].includes(item.id)),
    bugs: [base.bugs[0]],
    agents: base.agents.map(agent => ({ ...agent, status: 'idle' })),
    timeline: [{ at: iso(0), role: 'shift', event: 'start', data: { hours: 6 } }, { at: iso(359), role: 'shift', event: 'ended', data: { cycles: 4, boots: 2 } }],
    lastHeartbeat: iso(359), silenceMs: 25 * 60000, ...extra
  }
}
