import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DASH, NIGHT_AGENTS, acceptedByAgent, acceptedList, acceptedJobs, agentBoard, agentInfo, beforeNow, bugRows, commitUrl, counts, describeNight, heldJobs,
  heroInfo, hoursObserved, isNight, longestSilence, morningVerdict, nightFeed, nightStatus, notWorked, nowSentence, plural, proofFacts, sentBack,
  shortSha, splitMetric, stepOf, whenText, changeJobs, badgeOf, trails, tookText, agentResults, activePath, pickAgent,
  resultsChart, ruleState, contractGroups, CONTRACT_NOTE
} from '../src/ui/night-format.js'
import { HOUR, PR, T0, emptyCrew, finishedCrew, iso, runningCrew, sha } from './night-fixtures.mjs'

const NOW = T0 + 252 * 60000

test('the nine agents come in the order of the work, each with its own colour', () => {
  assert.deepEqual(NIGHT_AGENTS.map(a => a.id), ['scout', 'builder', 'hunter', 'fixer', 'keeper', 'sonar', 'mutation', 'reviewer', 'sentinel'])
  assert.equal(new Set(NIGHT_AGENTS.map(a => a.tone)).size, 9)
  assert.deepEqual([agentInfo('keeper').name, NIGHT_AGENTS[4].does], ['Contract Keeper', 'Turns each fixed bug into a rule you approve once'])
  assert.equal(agentInfo('fixer').name, 'Fixer')
  assert.equal(agentInfo('nobody').name, 'Crew')
  assert.equal(isNight({ version: 2 }), true)
  assert.equal(isNight({ version: 1 }), false)
  assert.equal(isNight(null), false)
  assert.equal(plural(1, 'bug'), '1 bug')
  assert.equal(plural(2, 'fix', 'fixes'), '2 fixes')
  assert.equal(shortSha(sha('a')), 'aaaaaaa')
  assert.equal(shortSha('abc'), '')
  assert.equal(shortSha(null), '')
})

test('before and now strip: improvements, regressions, equals and unknowns', () => {
  const tiles = beforeNow(runningCrew())
  assert.deepEqual(tiles.map(t => t.label), ['Features built', 'Tests', 'Coverage', 'Planted bugs caught', 'Open SonarQube findings', 'SonarQube gate'])
  assert.deepEqual(tiles.map(t => [t.before, t.now, t.tone]), [
    ['0', '2', 'better'], ['10', '31', 'better'], ['61.5%', '78%', 'better'], ['40%', '90%', 'better'], ['9', '4', 'better'], ['Failed', 'Passed', 'better']
  ])
  const worse = beforeNow(runningCrew({
    before: { ...runningCrew().before, tests: 30, sonarIssues: 2, gate: 'OK', coverage: 80, mutationScore: 0.5, features: 2 },
    now: { ...runningCrew().now, tests: 20, sonarIssues: 5, gate: 'ERROR', coverage: 80, mutationScore: 0.5, features: 2 }
  }))
  assert.deepEqual(worse.map(t => t.tone), ['same', 'worse', 'same', 'same', 'worse', 'worse'])
  const fresh = beforeNow(emptyCrew())
  assert.ok(fresh.every(t => t.before === DASH && t.now === DASH && t.tone === 'unknown'))
  const odd = beforeNow(emptyCrew({ before: { gate: 'NONE' }, now: { gate: 'WARN', tests: 5 } }))
  assert.deepEqual([odd[5].before, odd[5].now, odd[5].tone, odd[1].before, odd[1].now, odd[1].tone], ['Not set', 'Warning', 'unknown', DASH, '5', 'unknown'])
  assert.equal(beforeNow(emptyCrew({ now: { gate: 'custom' } }))[5].now, 'custom')
  assert.equal(beforeNow({ jobs: [] })[0].now, DASH)
})

test('counts and job lists', () => {
  const crew = runningCrew()
  assert.deepEqual(counts(crew), { accepted: 5, held: 4, bugs: 3, fixed: 2, open: 1 })
  assert.equal(acceptedJobs(crew).length, 7)
  assert.equal(changeJobs(crew).length, 5)
  assert.equal(heldJobs(crew).length, 4)
  assert.deepEqual(counts(emptyCrew()), { accepted: 0, held: 0, bugs: 0, fixed: 0, open: 0 })
  assert.deepEqual(counts({}), { accepted: 0, held: 0, bugs: 0, fixed: 0, open: 0 })
})

test('step names and the one sentence about what is happening now', () => {
  assert.deepEqual(stepOf('work2'), { phase: 'work', round: 2 })
  assert.deepEqual(stepOf('check1'), { phase: 'check', round: 1 })
  assert.deepEqual(stepOf('review3'), { phase: 'review', round: 3 })
  for (const bad of ['work4', 'work0', 'work', 'final', 'workx', null, undefined, 7]) assert.equal(stepOf(bad), null)
  const crew = runningCrew()
  assert.equal(nowSentence(crew, NOW), 'Fixer is working on "Make 3 failing tests pass in refunds.mjs", step 2 of 3.')
  const at = step => nowSentence({ ...crew, current: { ...crew.current, step } }, NOW)
  assert.equal(at('check1'), 'Sentinel is checking "Make 3 failing tests pass in refunds.mjs", step 1 of 3.')
  assert.equal(at('review3'), 'Reviewer is reviewing "Make 3 failing tests pass in refunds.mjs", step 3 of 3.')
  assert.equal(at('final'), 'Fixer is working on "Make 3 failing tests pass in refunds.mjs".')
  assert.equal(nowSentence({ ...crew, current: { agent: 'scout', title: '  ', step: null } }, NOW), 'Scout is working on the next job.')
  assert.match(nowSentence({ ...crew, ended: T0 + 5 * HOUR, jobs: crew.jobs.slice(0, 8) }, NOW), /^The shift is complete\. 5 changes accepted, 1 sent back\.$/)
  assert.match(nowSentence(crew, NOW + 40 * 60000), /^The shift stopped early\. The last sign of life was 41m ago\.$/)
  const waiting = { ...crew, timeline: [{ at: iso(5), role: 'shift', event: 'waiting', data: { until: iso(300) } }] }
  assert.match(nowSentence(waiting, NOW), /^Waiting for Tirion to come back, next try at \d\d:\d\d:\d\d\.$/)
  assert.equal(nowSentence({ ...waiting, timeline: [{ at: iso(5), role: 'shift', event: 'waiting', data: {} }] }, NOW), 'Waiting for Tirion to come back.')
  const idle = { ...crew, current: null }
  assert.equal(nowSentence(idle, NOW), 'Fixer is working on "Make 3 failing tests pass in refunds.mjs".')
  assert.equal(nowSentence({ ...idle, agents: [{ id: 'hunter', status: 'working', doing: null }] }, NOW), 'Bug Hunter is working.')
  assert.equal(nowSentence({ ...idle, agents: [], timeline: [{ at: iso(1), role: 'scout', event: 'no_work', data: {} }] }, NOW), 'No work is due right now. Scout will look again soon.')
  assert.equal(nowSentence({ ...idle, agents: [], timeline: [] }, NOW), 'Scout is picking the next job.')
  assert.equal(nowSentence(emptyCrew(), T0 + 60000), 'The crew is getting ready for its first job.')
  assert.equal(heroInfo(crew, NOW).prLabel, 'Draft PR #7')
  assert.equal(heroInfo({ ...crew, pr: { number: null, url: PR } }, NOW).prLabel, 'Draft PR')
  assert.equal(heroInfo(emptyCrew(), T0).prLabel, '')
  assert.equal(heroInfo(crew, NOW).big, '4h 12m')
})

test('the big number of a metric is its leading number', () => {
  assert.deepEqual(splitMetric('3 features built'), { big: '3', unit: 'features built' })
  assert.deepEqual(splitMetric('5 of 7 reviews sent back'), { big: '5', unit: 'of 7 reviews sent back' })
  assert.deepEqual(splitMetric('82%'), { big: '82%', unit: '' })
  assert.deepEqual(splitMetric('1,200 calls'), { big: '1,200', unit: 'calls' })
  assert.deepEqual(splitMetric('Ready'), { big: 'Ready', unit: '' })
  assert.deepEqual(splitMetric('%'), { big: '%', unit: '' })
  assert.deepEqual(splitMetric(''), { big: DASH, unit: '' })
  assert.deepEqual(splitMetric(null), { big: DASH, unit: '' })
})

test('agent board: the supplied rows, the derived fallback and the working glow', () => {
  const cards = agentBoard(runningCrew())
  assert.deepEqual(cards.map(c => c.id), NIGHT_AGENTS.map(a => a.id))
  assert.deepEqual(cards.filter(c => c.working).map(c => c.id), ['fixer'])
  const fixer = cards[3]
  assert.deepEqual([fixer.big, fixer.unit, fixer.tally, fixer.statusLabel, fixer.doing], ['1', 'fix accepted', 'accepted 1, sent back 1', 'Working now', 'Make 3 failing tests pass in refunds.mjs'])
  assert.deepEqual([cards[7].big, cards[7].unit], ['3', 'of 9 reviews sent back'])
  assert.equal(cards[0].statusLabel, 'Idle')
  assert.equal(cards[0].doing, '')
  assert.equal(cards[1].does, 'Builds features')
  assert.equal(cards.every(c => c.tone && c.name), true)
  assert.deepEqual(agentBoard(finishedCrew()).filter(c => c.working), [])

  const derived = agentBoard(runningCrew({ agents: [] }))
  assert.deepEqual(derived.map(c => c.big + ' ' + c.unit), ['12 jobs planned', '2 features built', '3 bugs proved', '1 fix accepted', '1 rule drafted', '5 findings fixed', '6 planted bugs caught', '4 changes sent back', '4 commits verified'])
  assert.deepEqual(derived.filter(c => c.working).map(c => c.id), ['fixer'])
  assert.equal(derived[1].tally, 'accepted 2, sent back 1')
  assert.equal(derived[1].does, 'Builds features from the backlog, with tests')
  const fresh = agentBoard(emptyCrew())
  assert.deepEqual(fresh.map(c => c.big), Array(9).fill('0'))
  assert.deepEqual(fresh.map(c => c.working), Array(9).fill(false))
  assert.equal(fresh[8].tally, 'accepted 0, sent back 0')
  assert.equal(agentBoard(runningCrew({ agents: [{ id: 'scout', status: 'working', doing: null, metric: null, accepted: 'x' }], current: null }))[0].doing, '')
})

test('accepted list: newest first, with the short hash linked to the PR commit', () => {
  const crew = runningCrew()
  const list = acceptedList(crew)
  assert.deepEqual(list.map(j => j.id), ['J013', 'J006', 'J005', 'J004', 'J003', 'J002', 'J001'])
  assert.deepEqual([list[1].commit, list[1].commitUrl, list[1].agentName, list[1].tone, list[1].badge], ['6666666', PR + '/commits/' + sha('6'), 'Fixer', 'gold', ''])
  assert.deepEqual([list[2].commit, list[2].commitUrl], ['', null])
  assert.equal(list[3].proof, 'All checks passed')
  assert.equal(list[3].summary, '')
  assert.equal(list[3].commit, 'abcdef1')
  assert.equal(list[5].title, '<b>Loyalty points</b>')
  // a drafted rule and a proved bug carry a badge and never a commit, even when the file lists one
  assert.deepEqual([list[0].badge, list[0].commit, list[0].commitUrl], ['Rule drafted', '', null])
  assert.deepEqual([list[4].badge, list[4].commit], ['Bug proved', ''])
  const odd = acceptedList(runningCrew({ jobs: [{ id: 'X', kind: 'bughunt', status: 'accepted', commit: sha('9') }] }))
  assert.deepEqual([odd[0].badge, odd[0].commit, odd[0].commitUrl], ['Bug proved', '', null])
  assert.equal(commitUrl({ pr: null }, sha('a')), null)
  assert.equal(commitUrl(crew, null), null)
  assert.equal(acceptedList({ ...crew, pr: null })[0].commitUrl, null)
  const ties = acceptedList({ jobs: [{ id: 'A', status: 'accepted' }, { id: 'B', status: 'accepted' }, { id: 'C', status: 'accepted', title: 'Named' }] })
  assert.deepEqual(ties.map(j => j.id), ['C', 'B', 'A'])
  assert.equal(ties[1].title, 'B')
  assert.deepEqual(acceptedList(emptyCrew()), [])
})

test('accepted work is grouped by agent in board order', () => {
  const groups = acceptedByAgent(runningCrew())
  assert.deepEqual(groups.map(g => [g.id, g.jobs.map(j => j.id)]), [['builder', ['J002', 'J001']], ['hunter', ['J003']], ['fixer', ['J006']], ['keeper', ['J013']], ['sonar', ['J004']], ['mutation', ['J005']]])
  const other = acceptedByAgent({ jobs: [{ id: 'X', agent: 'ghost', status: 'accepted' }] })
  assert.deepEqual(other.map(g => [g.id, g.name]), [['crew', 'Crew']])
  assert.deepEqual(acceptedByAgent(emptyCrew()), [])
})

test('bugs list expected against actual, Fixed or Open; suspects and dismissed bugs stay out', () => {
  const rows = bugRows(runningCrew())
  assert.deepEqual(rows.map(r => [r.title, r.label, r.fixed, r.tone]), [
    ['Half cent is lost', 'Fixed', true, 'green'], ['Two halves are lost', 'Fixed', true, 'green'], ['Negative quantity accepted', 'Open', false, 'amber']
  ])
  assert.deepEqual([rows[0].expected, rows[0].actual, rows[0].module, rows[0].foundBy], ['1.00', '0.99', 'shop/refunds.mjs', 'Bug Hunter'])
  assert.deepEqual([rows[2].expected, rows[2].actual], ['An error', 'A credit'])
  const bare = bugRows({ bugs: [{ status: 'found', items: [{ title: null, expected: null, actual: null }] }] })
  assert.deepEqual([bare[0].title, bare[0].expected, bare[0].foundBy], ['Untitled bug', '', ''])
  assert.deepEqual(bugRows(emptyCrew()), [])
})

test('sent back jobs carry the reason, falling back to the reviewer notes', () => {
  const rows = sentBack(runningCrew())
  assert.deepEqual(rows.map(r => r.id), ['J011', 'J010', 'J008', 'J007'])
  assert.equal(rows[2].reason, 'Tests only repeat the code')
  assert.equal(rows[3].reason, 'Tests failed on round 3')
  assert.equal(rows[3].rounds, 3)
  assert.equal(sentBack({ jobs: [{ id: 'Z', status: 'held' }] })[0].reason, 'No reason was recorded.')
  assert.deepEqual(sentBack(emptyCrew()), [])
})

test('every supported event has a plain sentence and unknown events are skipped', () => {
  const crew = runningCrew()
  const say = index => {
    const row = describeNight(crew.timeline[index])
    return row && [row.agent, row.status, row.title, row.detail]
  }
  assert.deepEqual(say(0), ['Shift', 'green', 'The night shift started', 'Planned for 6 hours'])
  assert.deepEqual(say(1), ['Scout', '', 'Scout checked SonarQube: 9 open findings', 'Gate: Failed'])
  assert.deepEqual(say(2), ['Scout', '', 'Scout planned: Refund requests', 'For Builder'])
  assert.deepEqual(say(3), ['Tirion', '', 'Tirion call for work', 'sonnet · 12k in, 800 out · 42.0s'])
  assert.deepEqual(say(4), ['Builder', '', 'Builder wrote round 1', 'Refund requests · 2 files · 80 lines'])
  assert.deepEqual(say(5), ['Sentinel', 'red', 'Checks failed on round 1', 'suite · 2 failed · Two tests fail'])
  assert.deepEqual(say(6), ['Sentinel', 'green', 'Checks passed on round 2', '12 tests passed'])
  assert.deepEqual(say(7), ['Reviewer', 'green', 'Reviewer approved round 2', 'Risk low · Looks right'])
  assert.deepEqual(say(8), ['Reviewer', 'red', 'Reviewer sent back round 1', 'Risk medium'])
  assert.deepEqual(say(9), ['Builder', 'green', 'Accepted: Refund requests', '9 of 12 mutants killed'])
  assert.deepEqual(say(10), ['Sentinel', '', 'Sentinel measured the night branch', '22 tests · 70.5% coverage · 80% of planted bugs caught'])
  assert.deepEqual(say(11), ['Sentinel', 'green', 'Sentinel pushed 1111111', 'To night/corner-shop'])
  assert.deepEqual(say(12), ['Sentinel', 'green', 'CI passed on 1111111', ''])
  assert.deepEqual(say(13), ['Crew', 'amber', 'An agent called in Bug Hunter', 'Refund rounds down'])
  assert.deepEqual(say(14), ['Crew', 'red', 'Bug proved by a failing test: Refund rounds down', 'Expected 1.00, got 0.99'])
  assert.deepEqual(say(15), ['Builder', 'red', 'Sent back: Gift cards', 'Tests failed on round 3'])
  assert.deepEqual(say(16), ['Sentinel', 'red', 'Sentinel reverted 2222222', 'CI failed'])
  assert.deepEqual(say(17), ['Bug Hunter', 'green', 'Nothing wrong found in tax.mjs', ''])
  assert.deepEqual(say(18), ['Shift', 'amber', 'The shift restarted and picked up where it left off', 'Restart 2 · Offline for 10m'])
  assert.deepEqual(say(19), ['Scout', '', 'Scout found no work that is due', 'backlog empty'])
  assert.equal(say(20), null)
  assert.equal(say(21), null)
  assert.equal(describeNight(crew.timeline[0]).at, iso(0))
})

test('event sentences cope with missing and odd data', () => {
  const row = (role, event, data = {}) => describeNight({ at: iso(1), role, event, data })
  assert.equal(row('shift', 'start').detail, '')
  assert.equal(row('shift', 'resume').detail, '')
  assert.equal(row('shift', 'waiting', { reason: 'rate_limit', waitMin: 5, until: iso(9) }).detail.startsWith('rate limit · 5 minutes · Next try at '), true)
  assert.deepEqual([row('shift', 'ended', { cycles: 4, boots: 1 }).title, row('shift', 'ended', { cycles: 4, boots: 1 }).detail], ['The night shift ended', '4 cycles · 1 start'])
  assert.equal(row('shift', 'unknown'), null)
  assert.equal(row('scout', 'planned', { job: 'Plain title', kind: 'feature' }).detail, 'feature')
  assert.equal(row('scout', 'planned').title, 'Scout planned: the next job')
  assert.equal(row('scout', 'sonar_scan').title, 'Scout checked SonarQube')
  assert.equal(row('scout', 'sonar_scan', { issues: 1 }).title, 'Scout checked SonarQube: 1 open finding')
  assert.equal(row('scout', 'other'), null)
  assert.equal(row('tirion', 'call').title, 'Tirion call for an agent')
  assert.equal(row('tirion', 'call', { route: 'a' }).detail, 'a')
  assert.equal(row('tirion', 'failover'), null)
  assert.equal(row('release', 'accepted', { summary: 'S' }).detail, 'S')
  assert.equal(row('release', 'accepted', { jobId: 'J9' }).title, 'Accepted: J9')
  assert.equal(row('release', 'accepted').title, 'Accepted: a job')
  assert.equal(row('release', 'held', { stage: 'hard_check' }).detail, 'hard check')
  assert.equal(row('release', 'clean', { reason: 'nothing' }).detail, 'nothing')
  assert.equal(row('release', 'draft'), null)
  assert.equal(row('bus', 'published', { type: 'bug.proved', bug: 'Just a title' }).detail, '')
  assert.equal(row('bus', 'published', { type: 'bug.proved', title: 'T', expected: 'x' }).detail, 'Expected x, got something else')
  assert.equal(row('bus', 'published', { type: 'bug.noticed' }).title, 'An agent called in Bug Hunter')
  assert.equal(row('bus', 'published', { type: 'task.done' }), null)
  assert.equal(row('bus', 'claimed'), null)
  assert.equal(row('sentinel', 'measured').detail, '')
  assert.equal(row('sentinel', 'pushed').title, 'Sentinel pushed the latest commit')
  assert.equal(row('sentinel', 'pushed', { commit: sha('c') }).detail, 'To the night branch')
  assert.deepEqual([row('sentinel', 'ci', { ok: false, reason: 'boom' }).title, row('sentinel', 'ci', { ok: false, reason: 'boom' }).detail], ['CI failed', 'boom'])
  assert.equal(row('sentinel', 'ci', { status: 'failure', sha: sha('d') }).title, 'CI failed on ddddddd')
  assert.equal(row('sentinel', 'ci', { ok: true }).status, 'green')
  assert.equal(row('sentinel', 'ci', { state: 'pending' }).title, 'CI is running')
  assert.equal(row('sentinel', 'ci', { status: 'queued', sha: sha('e') }).title, 'CI is running on eeeeeee')
  assert.equal(row('sentinel', 'reverted').title, 'Sentinel reverted the latest commit')
  assert.equal(row('sentinel', 'other'), null)
  assert.equal(row('job', 'work3', { agent: 'fixer', added: 4, deleted: 2 }).detail, '+4 -2')
  assert.equal(row('job', 'work3').title, 'The crew wrote round 3')
  assert.equal(row('job', 'check3').title, 'Checks ran on round 3')
  assert.equal(row('job', 'check3', { fail: 0 }).title, 'Checks passed on round 3')
  assert.equal(row('job', 'check3', { passed: false }).title, 'Checks failed on round 3')
  assert.equal(row('job', 'review3', { verdict: 'maybe' }).title, 'Reviewer looked at round 3')
  assert.equal(row('job', 'review3', { verdict: 'Approved' }).status, 'green')
  assert.equal(row('job', 'review3', { verdict: 'held' }).status, 'red')
  for (const event of ['work4', 'work0', 'workx', 'work', 'check10', 'final']) assert.equal(row('job', event), null, event)
  assert.equal(row('omega', 'checkpoint'), null)
  assert.equal(describeNight(null), null)
  assert.equal(describeNight({ role: 'shift' }), null)
  assert.equal(describeNight({ at: iso(1), role: 'shift', event: 'start', data: null }).title, 'The night shift started')
})

test('feed is newest first, skips unknown events and keeps the latest ones', () => {
  const rows = nightFeed(runningCrew())
  assert.equal(rows.length, 20)
  assert.equal(rows[0].title, 'Scout found no work that is due')
  assert.equal(rows.at(-1).title, 'The night shift started')
  assert.deepEqual(nightFeed(runningCrew(), 3).map(r => r.title), ['Scout found no work that is due', 'The shift restarted and picked up where it left off', 'Nothing wrong found in tax.mjs'])
  assert.deepEqual(nightFeed(emptyCrew()), [])
  assert.deepEqual(nightFeed({}), [])
})

test('longest silence prefers the server figure, then stats, then the timeline', () => {
  assert.equal(longestSilence(finishedCrew()), 25 * 60000)
  assert.equal(longestSilence(runningCrew({ silenceMs: 0 })), 0)
  assert.equal(longestSilence(runningCrew({ silenceMs: null, stats: { maxGapMs: 90000 } })), 90000)
  assert.equal(longestSilence(runningCrew({ silenceMs: undefined })), 60000)
  assert.equal(longestSilence(emptyCrew()), null)
  assert.equal(longestSilence(emptyCrew({ timeline: [{ at: iso(1) }, { at: 'bad' }] })), null)
  assert.equal(longestSilence({ timeline: [{ at: iso(1) }, { at: iso(8) }, { at: iso(10) }] }), 7 * 60000)
})

test('morning verdict is one honest paragraph', () => {
  assert.equal(morningVerdict(runningCrew(), NOW),
    'The crew has accepted 5 changes in 4.2 hours and sent back 4. It found 3 bugs and fixed 2. Tests went from 10 to 31. Nothing is merged until you merge the draft PR.')
  assert.equal(morningVerdict(finishedCrew(), NOW),
    'The crew accepted 2 changes in 6.0 hours and sent back 1. It found 2 bugs and fixed 2. Tests went from 10 to 31. Nothing is merged until you merge the draft PR.')
  assert.equal(morningVerdict(emptyCrew(), T0 + 10 * 60000), 'The crew has not accepted any changes yet. Nothing has been merged.')
  assert.equal(morningVerdict(emptyCrew({ ended: T0 + 2 * HOUR }), T0 + 3 * HOUR), 'The crew did not accept any changes in 2.0 hours. Nothing has been merged.')
  assert.match(morningVerdict(runningCrew({ lastHeartbeat: iso(10) }), NOW), /^The shift stopped early\. The crew has accepted 5 changes in 0\.2 hours/)
  assert.equal(morningVerdict(runningCrew({ jobs: runningCrew().jobs.slice(0, 1), bugs: [] }), NOW).includes('found'), false)
  assert.equal(hoursObserved(finishedCrew(), NOW), 6)
  assert.equal(hoursObserved(emptyCrew({ started: T0 + HOUR }), T0), 0)
})

test('status, what did not work and proof of an unattended run', () => {
  const status = nightStatus(runningCrew(), NOW)
  assert.deepEqual([status.tone, status.label, status.endLabel], ['amber', 'Running · 1:48:00 left', 'Due'])
  assert.notEqual(status.endText, DASH)
  assert.deepEqual([nightStatus(finishedCrew(), NOW).tone, nightStatus(finishedCrew(), NOW).label], ['green', 'Shift complete'])
  assert.deepEqual([nightStatus(runningCrew(), NOW + HOUR).tone, nightStatus(runningCrew(), NOW + HOUR).label], ['red', 'Stopped early'])
  assert.equal(nightStatus(emptyCrew({ deadline: null }), T0).endText, DASH)
  assert.equal(whenText(0), DASH)
  assert.equal(whenText(null), DASH)

  const rows = notWorked(runningCrew())
  assert.deepEqual(rows.map(r => r.title), ['Fix findings in tax.mjs', 'Repair CI', 'Kill survivors in tax.mjs', 'Gift cards', 'The supervisor restarted 1 time', 'Tirion was unavailable 2 times'])
  assert.equal(rows[3].detail, 'Tests failed on round 3 (3 rounds)')
  assert.equal(rows[5].detail, '25 minutes of waiting in total.')
  assert.deepEqual(notWorked(emptyCrew()), [])
  assert.deepEqual(notWorked({}), [])

  assert.deepEqual(proofFacts(finishedCrew(), NOW), [
    ['Ran unattended', '6.0 hours'], ['Longest silence', '25m'], ['Heartbeats', '250'], ['Restarts survived', '1'], ['Omega checkpoints', '88'], ['Omega resumes', '2']
  ])
  assert.equal(proofFacts(emptyCrew(), T0)[1][1], DASH)
  assert.equal(proofFacts({ started: T0, ended: T0 }, T0)[2][1], '0')
})

// ---------- Nine agents, workflow, results, chart, rules ----------

test('the reviewer and Sentinel are busy in review and check steps, and an agent can be waiting', () => {
  const crew = runningCrew({ agents: [] })
  const busy = step => agentBoard({ ...crew, current: { ...crew.current, step } }).filter(card => card.working).map(card => card.id)
  assert.deepEqual([busy('work1'), busy('review1'), busy('check2'), busy('final')], [['fixer'], ['reviewer'], ['sentinel'], ['fixer']])
  const waiting = agentBoard(runningCrew({ current: null, agents: [{ id: 'scout', status: 'waiting', accepted: 1, held: 0, metric: '1 job planned' }] }))
  assert.deepEqual([waiting[0].statusLabel, waiting[0].working], ['Waiting', false])
  assert.equal(agentBoard(runningCrew({ ended: T0 + HOUR, agents: [{ id: 'scout', status: 'waiting' }] }))[0].statusLabel, 'Idle')
})

test('rules drafted and bugs proved are accepted work, not accepted changes', () => {
  assert.equal(badgeOf({ kind: 'contract' }), 'Rule drafted')
  assert.equal(badgeOf({ kind: 'bughunt' }), 'Bug proved')
  assert.equal(badgeOf({ kind: 'feature' }), '')
  assert.equal(badgeOf(null), '')
  const crew = runningCrew()
  assert.deepEqual(changeJobs(crew).map(job => job.id), ['J001', 'J002', 'J004', 'J005', 'J006'])
  // they still count for their own agent
  const cards = agentBoard(runningCrew({ agents: [] }))
  assert.deepEqual([cards[2].accepted, cards[4].accepted], [2, 1])
  assert.match(nowSentence({ ...crew, ended: T0 + HOUR }, NOW), /^The shift is complete\. 5 changes accepted, 4 sent back\.$/)
})

test('the path in use follows the step, the round and what just happened', () => {
  const crew = runningCrew()
  const at = (patch, time = NOW) => activePath({ ...crew, ...patch }, time)
  assert.deepEqual(at({}), { edges: ['reviewer-makers'], agent: 'fixer' })
  assert.deepEqual(at({ current: { ...crew.current, step: 'work1' } }), { edges: ['scout-makers', 'hunter-fixer'], agent: 'fixer' })
  assert.deepEqual(at({ current: { ...crew.current, agent: 'keeper', step: 'work1' } }), { edges: ['scout-makers', 'fixer-keeper'], agent: 'keeper' })
  assert.deepEqual(at({ current: { ...crew.current, agent: 'builder', step: 'work1' } }), { edges: ['scout-makers'], agent: 'builder' })
  assert.deepEqual(at({ current: { ...crew.current, step: 'work3' } }), { edges: ['reviewer-makers'], agent: 'fixer' })
  assert.deepEqual(at({ current: { ...crew.current, step: 'review1' } }), { edges: ['makers-reviewer'], agent: 'reviewer' })
  assert.deepEqual(at({ current: { ...crew.current, step: 'check1' } }), { edges: ['reviewer-sentinel'], agent: 'sentinel' })
  assert.deepEqual(at({ current: { agent: 'nobody', step: null } }), { edges: ['scout-makers'], agent: null })
  const idle = { current: null, agents: [] }
  assert.deepEqual(at({ ...idle, timeline: [{ at: iso(1), role: 'sentinel', event: 'pushed', data: {} }] }), { edges: ['sentinel-branch'], agent: 'sentinel' })
  assert.deepEqual(at({ ...idle, timeline: [{ at: iso(1), role: 'scout', event: 'no_work', data: {} }] }), { edges: ['sentinel-scout'], agent: 'scout' })
  assert.deepEqual(at({ current: null, timeline: [], agents: [{ id: 'scout', status: 'working' }] }), { edges: ['sentinel-scout'], agent: 'scout' })
  const none = { edges: [], agent: null }
  assert.deepEqual(at({ ...idle, timeline: [] }), none)
  assert.deepEqual(at({ ended: T0 + HOUR }), none)
  assert.deepEqual(at({}, NOW + HOUR), none)
  assert.deepEqual(at({ timeline: [{ at: iso(5), role: 'shift', event: 'waiting', data: {} }] }), none)
})

test('an agent id from the address must be one of the nine', () => {
  assert.equal(pickAgent('keeper'), 'keeper')
  for (const bad of ['', 'nobody', null, undefined, 3, '__proto__', 'constructor']) assert.equal(pickAgent(bad), null)
})

test('one agent shows its accepted, clean and held jobs with proof and time taken', () => {
  const crew = runningCrew()
  const hunter = agentResults(crew, 'hunter')
  assert.deepEqual([hunter.name, hunter.accepted, hunter.clean, hunter.held], ['Bug Hunter', 1, 1, 0])
  assert.deepEqual(hunter.rows.map(r => [r.id, r.status, r.statusLabel, r.statusTone, r.canView]), [['J012', 'clean', 'Clean', 'green', false], ['J003', 'accepted', 'Accepted', 'green', true]])
  assert.deepEqual([hunter.rows[0].proof, hunter.rows[0].took, hunter.rows[1].badge, hunter.rows[1].commit, hunter.rows[1].proof], ['Nothing wrong was found.', '1h 50m', 'Bug proved', '', '2 failing tests'])
  const builder = agentResults(crew, 'builder')
  assert.deepEqual(builder.rows.map(r => r.id), ['J007', 'J002', 'J001'])
  assert.deepEqual([builder.rows[0].statusTone, builder.rows[0].summary, builder.rows[0].proof, builder.rows[0].canView], ['red', 'Tests failed on round 3', 'No proof was recorded.', false])
  assert.deepEqual([builder.rows[2].commit, builder.rows[2].commitUrl, builder.rows[2].took], ['1111111', PR + '/commits/' + sha('1'), '10m'])
  assert.equal(agentResults(crew, 'mutation').rows.find(r => r.id === 'J008').summary, 'Tests only repeat the code')
  assert.deepEqual(agentResults(crew, 'keeper').rows.map(r => [r.id, r.badge]), [['J013', 'Rule drafted']])
  assert.deepEqual(agentResults(crew, 'scout').rows.length, 12)
  assert.deepEqual(agentResults(crew, 'reviewer').rows.map(r => r.status).filter((s, i, all) => all.indexOf(s) === i), ['accepted', 'held'])
  assert.deepEqual(agentResults(crew, 'sentinel').rows.map(r => r.status).filter((s, i, all) => all.indexOf(s) === i), ['accepted'])
  assert.deepEqual(agentResults(emptyCrew(), 'fixer').rows, [])
  assert.equal(agentResults(crew, 'nobody'), null)
  assert.equal(agentResults({ jobs: [{ id: 'Z', agent: 'fixer', status: 'clean' }] }, 'fixer').rows[0].title, 'Z')
  assert.equal(agentResults({}, 'fixer').rows.length, 0)
  assert.equal(tookText({ startedAt: T0, endedAt: T0 + 90000 }), '1m')
  for (const bad of [{}, { startedAt: T0 }, { startedAt: T0 + 5, endedAt: T0 }, { startedAt: 'x', endedAt: 5 }]) assert.equal(tookText(bad), DASH)
})

test('feed sentences for contracts, the Contract Keeper, waits and releases', () => {
  const row = (role, event, data = {}) => describeNight({ at: iso(1), role, event, data })
  const proposed = row('bus', 'published', { type: 'contract.proposed', title: 'Refunds round once', summary: 'Needs your approval' })
  assert.deepEqual([proposed.agent, proposed.tone, proposed.status, proposed.title, proposed.detail], ['Contract Keeper', 'orchid', 'amber', 'Rule proposed, waiting for you: Refunds round once', 'Needs your approval'])
  assert.equal(row('bus', 'published', { type: 'contract.proposed' }).title, 'Rule proposed, waiting for you: a new rule')
  assert.deepEqual([row('keeper', 'approved', { title: 'T' }).status, row('keeper', 'approved', { title: 'T' }).title], ['green', 'You approved a rule: T'])
  assert.deepEqual([row('keeper', 'rejected', { title: 'T' }).status, row('keeper', 'rejected', { title: 'T' }).title], ['amber', 'You rejected a rule: T'])
  assert.equal(row('keeper', 'enforced', { title: 'T' }).title, 'Rule enforced on the night branch: T')
  assert.equal(row('keeper', 'enforced').title, 'Rule enforced on the night branch: a rule')
  assert.equal(row('keeper', 'enforced').agent, 'Contract Keeper')
  assert.equal(row('keeper', 'other'), null)
  for (const round of [1, 2, 3]) assert.equal(row('keeper', 'work' + round, { title: 'Rule' }).title, `Contract Keeper wrote round ${round}`)
  assert.equal(row('keeper', 'work1').agent, 'Contract Keeper')
  const scan = row('scout', 'sonar_scan', { issues: 4, gate: 'ERROR' })
  assert.deepEqual([scan.title, scan.detail], ['Scout checked SonarQube: 4 open findings', 'Gate: Failed'])
  const wait = row('shift', 'waiting', { kind: 'rate_limit', until: iso(30) })
  assert.equal(wait.detail.startsWith('rate limit · Next try at '), true)
  assert.equal(row('shift', 'waiting', { reason: 'busy', kind: 'rate_limit' }).detail, 'busy')
  const released = row('release', 'accepted', { title: 'Refund requests', job: 'J001', proof: 'ok' })
  assert.deepEqual([released.title, released.detail, released.agent], ['Accepted: Refund requests', 'ok', 'Crew'])
  assert.equal(row('release', 'held', { job: 'J007', reason: 'No' }).title, 'Sent back: J007')
  // with the job list, a release row names the agent that did the job
  const feed = nightFeed(runningCrew({ timeline: [{ at: iso(2), role: 'release', event: 'accepted', data: { title: 'Fix refund rounding', job: 'J006' } }] }))
  assert.deepEqual([feed[0].agent, feed[0].tone], ['Fixer', 'gold'])
  assert.equal(describeNight({ at: iso(1), role: 'release', event: 'accepted', data: { job: 'J006' } }, new Map([['J006', { agent: 'sonar' }]])).agent, 'Sonar Fixer')
})

test('the results chart places one dot per job, hollow when held, with a cumulative line', () => {
  const crew = runningCrew()
  const chart = resultsChart(crew, NOW)
  assert.equal(chart.empty, false)
  assert.equal(chart.dots.length, 12)
  assert.equal(chart.total, 5)
  assert.equal(chart.max, 5)
  assert.deepEqual(chart.dots.filter(d => d.held).map(d => d.id), ['J007', 'J008', 'J010', 'J011'])
  assert.deepEqual(chart.dots.slice(0, 2).map(d => [d.id, d.agent, d.tone]), [['J001', 'builder', 'blue'], ['J002', 'builder', 'blue']])
  assert.equal(chart.dots[0].label, 'Builder, Refund requests, accepted after 10m')
  assert.equal(chart.dots.find(d => d.id === 'J013').label, 'Contract Keeper, Rule: refunds round once, rule drafted after 2h')
  assert.equal(chart.dots.find(d => d.id === 'J007').label, 'Builder, Gift cards, sent back after 1h 10m')
  assert.equal(chart.dots.find(d => d.id === 'J012').label, 'Bug Hunter, Compare tax.mjs with the spec, clean after 1h 50m')
  assert.ok(chart.dots.every(d => d.x >= 4 && d.x <= 96 && d.y >= 12 && d.y <= 88))
  // the line steps up once per accepted change and never for a drafted rule or a held job
  const points = chart.steps.split(' ').map(p => p.split(',').map(Number))
  assert.equal(points.length, 2 + 2 * 5)
  assert.ok(points.every((p, i) => i === 0 || p[0] >= points[i - 1][0]))
  assert.ok(points.every((p, i) => i === 0 || p[1] <= points[i - 1][1]))
  assert.deepEqual(chart.ticks.map(t => t.label), ['Start', '1h', '2h', '3h', '4h'])
  assert.deepEqual(chart.legend.map(l => l.id), ['builder', 'hunter', 'sonar', 'mutation', 'fixer', 'keeper'])
  assert.equal(chart.summary, '5 accepted changes from 12 jobs in 4h 12m')
  assert.ok(chart.base > chart.top)
})

test('the results chart looks right with no jobs, one job and sixty jobs', () => {
  const none = resultsChart(emptyCrew(), T0 + 60000)
  assert.deepEqual([none.empty, none.dots, none.total, none.max], [true, [], 0, 1])
  assert.equal(none.summary, 'No results yet. Each job appears here when it finishes.')
  assert.equal(none.steps, `4,${none.base} 96,${none.base}`)
  assert.deepEqual(none.ticks.map(t => t.label), ['Start', '10m', '20m', '30m'])
  assert.deepEqual(resultsChart({}, 0).dots, [])

  const one = resultsChart(emptyCrew({ jobs: [{ id: 'A', agent: 'builder', status: 'accepted', startedAt: T0, endedAt: T0 + 10 * 60000 }] }), T0 + 15 * 60000)
  assert.equal(one.dots.length, 1)
  assert.equal(one.total, 1)
  assert.equal(one.summary, '1 accepted change from 1 job in 30m')
  assert.equal(one.dots[0].y, one.top)
  assert.ok(one.dots[0].x > 4 && one.dots[0].x < 96)
  assert.equal(one.steps.split(' ').length, 4)

  const many = Array.from({ length: 60 }, (_, i) => ({ id: 'M' + i, agent: ['builder', 'fixer', 'sonar'][i % 3], status: i % 5 === 4 ? 'held' : 'accepted', kind: i % 7 === 6 ? 'contract' : 'feature', startedAt: T0 + i * 5 * 60000, endedAt: T0 + (i * 5 + 4) * 60000 }))
  const sixty = resultsChart(emptyCrew({ jobs: many, ended: T0 + 6 * HOUR }), T0 + 7 * HOUR)
  assert.equal(sixty.dots.length, 60)
  assert.equal(sixty.dots.filter(d => d.held).length, 12)
  assert.deepEqual(sixty.ticks.map(t => t.label), ['Start', '2h', '4h', '6h'])
  assert.ok(sixty.dots.every(d => d.x >= 4 && d.x <= 96 && d.y >= 12 && d.y <= 88))
  assert.equal(sixty.total, sixty.dots.length - 12 - many.filter((j, i) => j.status === 'accepted' && j.kind === 'contract').length)
  assert.equal(new Set(sixty.legend.map(l => l.id)).size, 3)
  // jobs without a time are left out, and an earlier time than the start is clamped
  const odd = resultsChart(emptyCrew({ jobs: [{ id: 'N', status: 'accepted' }, { id: 'E', status: 'clean', endedAt: T0 - 5000 }, { id: 'S', status: 'running', endedAt: T0 }] }), T0)
  assert.deepEqual(odd.dots.map(d => [d.id, d.x]), [['E', 4]])
  assert.equal(resultsChart(emptyCrew({ jobs: [{ id: 'L', status: 'accepted', startedAt: T0 }], started: T0 }), T0).dots[0].x, 4)
})

test('rules: waiting, approved and the state of each approved rule', () => {
  const groups = contractGroups(runningCrew().contracts)
  assert.deepEqual(groups.waiting.map(r => r.id), ['C1'])
  assert.deepEqual(groups.approved.map(r => [r.id, r.stateLabel, r.stateTone]), [
    ['C2', 'Enforced since 7777777', 'green'], ['C3', 'Joins at the next cycle', ''], ['C4', 'night2: its module is not on the branch', 'amber']
  ])
  assert.deepEqual(groups.rejected.map(r => [r.id, r.stateLabel, r.stateTone]), [['C5', 'A rule nobody wanted'.length ? 'Rejected' : '', 'red']])
  assert.equal(groups.all.length, 5)
  assert.deepEqual([groups.waiting[0].canView, groups.waiting[0].run, groups.waiting[0].jobId, groups.waiting[0].stateLabel], [true, 'night2', 'J013', 'Waiting for you'])
  assert.equal(ruleState({ commits: { a: 'abc', b: sha('e') } }).label, 'Enforced since eeeeeee')
  assert.equal(ruleState({ commits: 'no', note: '  ' }).label, 'Joins at the next cycle')
  assert.equal(ruleState({}).tone, '')
  const bare = contractGroups([{ id: 'X', status: 'proposed' }, null, 'bad', { status: 'approved' }])
  assert.deepEqual([bare.all.length, bare.waiting[0].title, bare.waiting[0].canView, bare.waiting[0].rule], [1, 'Untitled rule', false, ''])
  assert.deepEqual(contractGroups(undefined).all, [])
  assert.match(CONTRACT_NOTE, /^Approve once, and every later change must pass its test, tonight and on later nights\.$/)
})

test('ids and kinds from a log line never reach object prototypes', () => {
  for (const id of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    assert.equal(agentInfo(id).name, 'Crew', id)
    assert.equal(pickAgent(id), null, id)
    assert.equal(badgeOf({ kind: id }), '', id)
    assert.equal(agentResults(runningCrew(), id), null, id)
    assert.equal(describeNight({ at: iso(1), role: 'shift', event: id, data: {} }), null, id)
    assert.equal(describeNight({ at: iso(1), role: 'keeper', event: id, data: {} }), null, id)
    assert.equal(resultsChart(emptyCrew({ jobs: [{ id: 'A', status: id, endedAt: T0 + 1000 }] }), T0).dots.length, 0, id)
  }
  assert.equal(acceptedList(runningCrew({ jobs: [{ id: 'K', kind: 'constructor', status: 'accepted' }] }))[0].badge, '')
})

test('trails show who handled each job, in order, and how it ended', () => {
  const job = (id, kind, agent, status, extra = {}) => ({ id, kind, agent, status, title: id, rounds: 1, endedAt: Number(id.slice(1)), review: { verdict: 'approve' }, ...extra })
  const jobs = [job('J1', 'feature', 'builder', 'accepted'), job('J2', 'bughunt', 'hunter', 'clean', { review: null }), job('J3', 'bughunt', 'hunter', 'accepted'), job('J4', 'bugfix', 'fixer', 'held', { rounds: 3 }), job('J5', 'contract', 'keeper', 'accepted')]
  const crew = { jobs, timeline: [{ role: 'scout', event: 'planned', data: { agent: 'sonar', kind: 'sonar' } }], current: null }
  const rows = trails(crew)
  assert.deepEqual(rows.map(row => [row.id, row.end, row.steps.map(step => step.id).join(' ')]), [
    ['J5', 'Rule waits for you', 'scout keeper sentinel reviewer'], ['J4', 'Not accepted', 'scout fixer sentinel reviewer'], ['J3', 'Bug proved, goes to Fixer', 'scout hunter sentinel reviewer'],
    ['J2', 'No bug found', 'scout hunter sentinel'], ['J1', 'Saved', 'scout builder sentinel reviewer branch']
  ])
  assert.match(rows[1].why, /Bug Hunter proved/)
  const live = step => trails({ ...crew, current: { jobId: 'J6', title: 'Clean up', step } })[0]
  assert.deepEqual(live('work1').steps.map(step => step.state), ['done', 'now'])
  assert.deepEqual(live('review2').steps.map(step => step.state), ['done', 'done', 'done', 'now'])
  assert.deepEqual([live('review2').rounds, live('commit').steps[1].state, live('check1').steps[2].id], [2, 'now', 'sentinel'])
  assert.equal(trails({ ...crew, ended: 1, current: { jobId: 'J6' } }).length, 5)
  assert.equal(trails(crew, 2).length, 2)
  assert.deepEqual(trails({}), [])
})

test('rounds that a settled job skipped are not shown as events', () => {
  const row = (event, role) => ({ at: iso(1), role, event, data: { job: 'J2', ok: true } })
  const crew = { jobs: [{ id: 'J2', title: 'Hunt', rounds: 1, status: 'clean' }], timeline: [row('work1', 'hunter'), row('check1', 'sentinel'), row('work2', 'hunter'), row('check2', 'sentinel')] }
  assert.equal(nightFeed(crew).length, 2)
  assert.equal(nightFeed({ ...crew, jobs: [] }).length, 4)
})

test('trails say why Scout chose a job, which agent set it off, and when it paused', () => {
  const job = (id, extra) => ({ id, kind: 'feature', agent: 'builder', status: 'accepted', title: id, rounds: 1, endedAt: Number(id.slice(1)), review: { verdict: 'approve' }, ...extra })
  const rows = trails({ jobs: [job('J1', { status: 'blocked', why: 'Asked for most' }), job('J2', { kind: 'bughunt', agent: 'hunter', askedBy: 'reviewer' }), job('J3', { kind: 'bugfix', agent: 'fixer' }), job('J4', { askedBy: '__proto__' })] })
  assert.deepEqual(rows.map(row => row.from), [null, 'hunter', 'reviewer', null])
  assert.deepEqual([rows[3].end, rows[3].why], ['Paused for a bug elsewhere', 'Asked for most'])
  const live = trails({ jobs: [], current: { jobId: 'J5', title: 'T', step: 'work1' }, timeline: [{ role: 'scout', event: 'planned', data: { agent: 'mutation', kind: 'tests', reason: 'Weak tests', askedBy: 'reviewer' } }] })[0]
  assert.deepEqual([live.why, live.from], ['Weak tests', 'reviewer'])
  const say = (role, event, data) => describeNight({ at: iso(1), role, event, data })
  assert.equal(say('scout', 'planned', { title: 'Tax', chosen: true, reason: 'Money' }).title, 'Scout chose: Tax')
  assert.equal(say('bus', 'published', { type: 'tests.asked', from: 'reviewer', title: 'No zero rate' }).title, 'Reviewer called in Mutation Hunter')
  assert.equal(say('release', 'blocked', { title: 'Gift cards', reason: 'Tax first' }).title, 'Paused: Gift cards')
})
