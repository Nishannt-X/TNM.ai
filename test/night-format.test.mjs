import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DASH, NIGHT_AGENTS, acceptedByAgent, acceptedList, acceptedJobs, agentBoard, agentInfo, beforeNow, bugRows, commitUrl, counts, describeNight, heldJobs,
  heroInfo, hoursObserved, isNight, longestSilence, morningVerdict, nightFeed, nightStatus, notWorked, nowSentence, plural, proofFacts, sentBack,
  shortSha, splitMetric, stepOf, whenText
} from '../src/ui/night-format.js'
import { HOUR, PR, T0, emptyCrew, finishedCrew, iso, runningCrew, sha } from './night-fixtures.mjs'

const NOW = T0 + 252 * 60000

test('the eight agents come in the order of the work, each with its own colour', () => {
  assert.deepEqual(NIGHT_AGENTS.map(a => a.id), ['scout', 'builder', 'hunter', 'fixer', 'sonar', 'mutation', 'reviewer', 'sentinel'])
  assert.equal(new Set(NIGHT_AGENTS.map(a => a.tone)).size, 8)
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
  assert.deepEqual(counts(crew), { accepted: 6, held: 4, bugs: 3, fixed: 2, open: 1 })
  assert.equal(acceptedJobs(crew).length, 6)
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
  assert.match(nowSentence({ ...crew, ended: T0 + 5 * HOUR, jobs: crew.jobs.slice(0, 7) }, NOW), /^The shift is complete\. 6 changes accepted, 1 sent back\.$/)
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
  assert.deepEqual([fixer.big, fixer.unit, fixer.tally, fixer.statusLabel, fixer.doing], ['1', 'fix accepted', 'accepted 1 · sent back 1', 'Working now', 'Make 3 failing tests pass in refunds.mjs'])
  assert.deepEqual([cards[6].big, cards[6].unit], ['3', 'of 9 reviews sent back'])
  assert.equal(cards[0].statusLabel, 'Idle')
  assert.equal(cards[0].doing, '')
  assert.equal(cards[1].does, 'Builds features')
  assert.equal(cards.every(c => c.tone && c.name), true)
  assert.deepEqual(agentBoard(finishedCrew()).filter(c => c.working), [])

  const derived = agentBoard(runningCrew({ agents: [] }))
  assert.deepEqual(derived.map(c => c.big + ' ' + c.unit), ['11 jobs planned', '2 features built', '3 bugs proved', '1 fix accepted', '5 findings fixed', '6 planted bugs caught', '4 changes sent back', '5 commits verified'])
  assert.deepEqual(derived.filter(c => c.working).map(c => c.id), ['fixer'])
  assert.equal(derived[1].tally, 'accepted 2 · sent back 1')
  assert.equal(derived[1].does, 'Builds features from the backlog, with tests')
  const fresh = agentBoard(emptyCrew())
  assert.deepEqual(fresh.map(c => c.big), ['0', '0', '0', '0', '0', '0', '0', '0'])
  assert.deepEqual(fresh.map(c => c.working), Array(8).fill(false))
  assert.equal(fresh[7].tally, 'accepted 0 · sent back 0')
  assert.equal(agentBoard(runningCrew({ agents: [{ id: 'scout', status: 'working', doing: null, metric: null, accepted: 'x' }], current: null }))[0].doing, '')
})

test('accepted list: newest first, with the short hash linked to the PR commit', () => {
  const crew = runningCrew()
  const list = acceptedList(crew)
  assert.deepEqual(list.map(j => j.id), ['J006', 'J005', 'J004', 'J003', 'J002', 'J001'])
  assert.deepEqual([list[0].commit, list[0].commitUrl, list[0].agentName, list[0].tone], ['6666666', PR + '/commits/' + sha('6'), 'Fixer', 'gold'])
  assert.deepEqual([list[1].commit, list[1].commitUrl], ['', null])
  assert.equal(list[2].proof, 'All checks passed')
  assert.equal(list[2].summary, '')
  assert.equal(list[2].commit, 'abcdef1')
  assert.equal(list[4].title, '<b>Loyalty points</b>')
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
  assert.deepEqual(groups.map(g => [g.id, g.jobs.map(j => j.id)]), [['builder', ['J002', 'J001']], ['hunter', ['J003']], ['fixer', ['J006']], ['sonar', ['J004']], ['mutation', ['J005']]])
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
  assert.deepEqual(say(13), ['Crew', 'amber', 'Bug noticed: Refund rounds down', 'shop/refunds.mjs'])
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
  assert.equal(row('bus', 'published', { type: 'bug.noticed' }).title, 'Bug noticed: a bug')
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
    'The crew has accepted 6 changes in 4.2 hours and sent back 4. It found 3 bugs and fixed 2. Tests went from 10 to 31. Nothing is merged until you merge the draft PR.')
  assert.equal(morningVerdict(finishedCrew(), NOW),
    'The crew accepted 2 changes in 6.0 hours and sent back 1. It found 2 bugs and fixed 2. Tests went from 10 to 31. Nothing is merged until you merge the draft PR.')
  assert.equal(morningVerdict(emptyCrew(), T0 + 10 * 60000), 'The crew has not accepted any changes yet. Nothing has been merged.')
  assert.equal(morningVerdict(emptyCrew({ ended: T0 + 2 * HOUR }), T0 + 3 * HOUR), 'The crew did not accept any changes in 2.0 hours. Nothing has been merged.')
  assert.match(morningVerdict(runningCrew({ lastHeartbeat: iso(10) }), NOW), /^The shift stopped early\. The crew has accepted 6 changes in 0\.2 hours/)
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
