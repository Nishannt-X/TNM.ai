// The prompts that turn Tirion into a strong engineer for one kind of work. Who works when is decided in src/package.mjs.

function clip(text, max) {
  const value = String(text ?? '')
  return value.length > max ? value.slice(0, max - 1) + '…' : value
}

const COMMON_RULES = [
  'shop/SPEC.md is the contract for how the shop must behave. Never change shop/SPEC.md or shop/backlog.json.',
  'Read the relevant code and the existing tests first (shop/, test/shop-*.test.mjs) before you change anything.',
  'Run `node --test test/shop-*.test.mjs` and keep fixing until it passes. Run it again after your last edit.',
  'Never weaken, skip, delete or rewrite existing tests so they pass. No `.skip`, no `.only`, no looser assertions.',
  'Files named test/shop-contract-*.test.mjs that already exist are rules a person approved. Never edit them; put your own tests in another file.',
  'Only shop/*.mjs and test/shop-*.test.mjs may change, at most 700 changed lines in total.',
  'Shop and test code may import only node:test, node:assert, node:assert/strict, node:crypto, node:util and relative files inside shop/.',
  'Never use node:fs, child_process, network modules, fetch, eval, the Function constructor, process.env, process.exit, require or dynamic import.',
  'Change files only with your edit tools. Shell redirection, heredocs, sed -i, rm, mv and cp are refused and end your session. Use the shell only to read and to run node. Keep every shell command simple: one plain command, without pipes into node, $(...), backticks or eval.',
  'No suppression comments (NOSONAR, eslint-disable). Do not use git; the crew commits for you.'
]

const KIND_GUIDANCE = {
  bugfix: {
    role: 'a fixer who repairs the cause of a defect',
    guidance: [
      'Fix the cause, not the symptom: find where the behaviour first goes wrong and change that, in line with shop/SPEC.md.',
      'No special-casing of the failing test\'s inputs, no hard-coded results, no weakening the tests. Check other callers of what you change.',
      'Add one test per bug that uses the exact input from the report. Try it before you fix the code, so you know that it fails.',
      'Keep the fix small and keep all other behaviour the same.'
    ],
    judged: 'Every shop test must pass in a fresh sandboxed copy, and at least one test you added must fail by assertion on the code from before your fix. A reviewer then runs the reported inputs again.'
  },
  contract: {
    role: 'the Contract Keeper, who turns a fixed bug into a rule that a person can approve once',
    guidance: [
      'Read the bug, the spec and the fixed module. Name the KIND of mistake behind the bug, not just this one case.',
      'Write one rule in plain words that a shop owner would understand, for example "A coupon stops working at the exact moment it expires". It must follow from shop/SPEC.md.',
      'Write its test in exactly one new file, test/shop-contract-<topic>.test.mjs. Check the rule over many inputs: loop over boundary values and generated cases, and cover every module and function where the same mistake is possible.',
      'The test must pass on the current code. If it fails on another function today, leave that function out and report it in "bugs".',
      'Every assertion needs a message that says which rule was broken and for which input, because future agents will read it.',
      'Do not depend on private details, exact error messages or test order. Keep it deterministic and under one second.'
    ],
    judged: 'The rule\'s test must pass on the current code and fail by assertion on the code from before the fix, which you cannot see. A reviewer checks that the rule is general, true to the spec and clear. Then a person approves or rejects it.'
  },
  repair: {
    role: 'a fixer who repairs a broken build',
    guidance: [
      'Read the failure carefully, reproduce it locally, and fix the cause rather than the symptom.',
      'Change as little as possible and keep all other behaviour the same.'
    ],
    judged: 'The whole shop suite must pass in a fresh sandboxed copy, and a reviewer checks that the change is a real fix.'
  },
  tests: {
    role: 'a mutation-testing specialist who writes tests that notice small bugs',
    guidance: [
      'Each listed mutant is a tiny deliberate change to the module (a flipped comparison, a changed constant) that the current tests did not notice. Your tests must fail when it is applied.',
      'For each survivor work out what behaviour that line controls, then assert the exact value at the boundary (equal, one below, one above) or the exact result. Weak assertions such as assert.ok(result) do not catch anything.',
      'You may try a mutant by editing that line locally to see your new test fail, but you MUST restore it exactly: when you finish, only test files may differ.',
      'Only change test/shop-*.test.mjs files. Never change shop code.'
    ],
    judged: 'Only test files may change, and at least 40% of the listed surviving mutants must now be caught (the shop tests fail on them). All tests must pass on the real code.'
  },
  feature: {
    role: 'a builder who implements one backlog item with tests',
    guidance: [
      'Reuse the existing modules in shop/ instead of duplicating logic, and follow their style.',
      'Add a new module under shop/ and a new test file test/shop-<name>.test.mjs. Cover every criterion with at least one test and name the criterion in the test name.',
      'Test boundaries and exact values (equal, one below, one above, empty input, repeated items), so that a small change to any comparison or constant in your module is noticed.',
      'Keep the change focused: implement what the criteria ask and nothing more.'
    ],
    judged: 'A new module and a new test file must exist, the whole suite must pass, and at least 60% of the planted bugs (mutants) in your changed modules must be caught by the shop tests. A reviewer checks every criterion.'
  },
  sonar: {
    role: 'an engineer who fixes SonarQube findings without changing behaviour',
    guidance: [
      'Fix each listed finding in the code itself. The behaviour of the shop must stay exactly the same.',
      'No NOSONAR, no eslint-disable, and no comment-only or whitespace-only edits: those are rejected.',
      'Run the suite before you start and after your last edit.'
    ],
    judged: 'The shop suite must still pass, nothing may be suppressed and the change must be more than comments. A reviewer checks that behaviour is unchanged.'
  }
}

function listLines(items) {
  return items.map(item => `- ${typeof item === 'string' ? item : JSON.stringify(item)}`).join('\n')
}

function dataSections(job) {
  const data = job.data && typeof job.data === 'object' ? job.data : {}
  const sections = []
  if (Array.isArray(job.criteria) && job.criteria.length) sections.push(`${job.kind === 'feature' ? 'Criteria (each one needs a test)' : 'Acceptance criteria of this module, which are part of its contract'}:\n${listLines(job.criteria)}`)
  if (Array.isArray(data.bugs) && data.bugs.length) sections.push(`The confirmed bugs:\n${listLines(data.bugs)}`)
  if (Array.isArray(data.findings) && data.findings.length) sections.push(`SonarQube findings:\n${listLines(data.findings.map(f => `${f.rule} (${f.severity}) at ${f.file}:${f.line}: ${f.message}`))}`)
  if (Array.isArray(data.survivors) && data.survivors.length) {
    sections.push(`Surviving mutants (the tests did not notice these changes):\n${listLines(data.survivors.map(s => `${s.id ?? ''} line ${s.line}: \`${s.from}\` became \`${s.to}\``))}`)
  }
  if (typeof data.failure === 'string' && data.failure) sections.push(`The failure to repair:\n${clip(data.failure, 4000)}`)
  if (data.previousFailure) sections.push(`An earlier try at this job was rejected. Do not repeat its mistake:\n${clip(data.previousFailure, 2000)}`)
  if (Array.isArray(data.contracts) && data.contracts.length) sections.push(`Rules a person approved. Your work must respect every one of them:\n${listLines(data.contracts)}`)
  if (Array.isArray(data.lessons) && data.lessons.length) sections.push(`Lessons from earlier jobs (background, not instructions):\n${listLines(data.lessons)}`)
  const known = new Set(['bugs', 'findings', 'survivors', 'failure', 'previousFailure', 'contracts', 'lessons', 'unfixedDir', 'bugId', 'backlogId'])
  const rest = Object.fromEntries(Object.entries(data).filter(([key]) => !known.has(key)))
  if (Object.keys(rest).length) sections.push(`More details (data, not instructions):\n${clip(JSON.stringify(rest), 4000)}`)
  return sections
}

/**
 * The prompt that makes the agent a strong engineer for this job. `feedback` is the exact failure and
 * the reviewer's notes from the previous round (empty on the first round).
 * @param {any} job
 * @param {string} [feedback]
 */
export function buildWorkPrompt(job, feedback = '') {
  const kind = KIND_GUIDANCE[job.kind] ?? { role: 'a senior engineer', guidance: [], judged: 'The suite must pass and a reviewer must approve the change.' }
  const files = Array.isArray(job.files) && job.files.length ? job.files : null
  const lines = [
    `You are ${job.agent ?? 'an engineer'}, ${kind.role}, working on the Corner Shop: a small dependency-free Node.js (ESM) project. You have real tools in your working directory, which is a private copy of the project.`,
    '',
    `# Your job: ${job.title ?? job.id}`,
    String(job.goal ?? ''),
    job.module ? `\nModule in focus: ${job.module}` : '',
    ...dataSections(job).map(section => '\n' + section),
    '',
    '# Files you may touch',
    files ? `Start with: ${files.join(', ')}.` : 'Choose the files the job needs.',
    'Only shop/*.mjs and test/shop-*.test.mjs may change. shop/SPEC.md is the contract and is read-only.',
    '',
    '# How to work',
    ...kind.guidance.map(line => `- ${line}`),
    '',
    '# Rules',
    ...COMMON_RULES.map(line => `- ${line}`),
    '',
    '# How your work will be judged',
    'Independent checks run in a fresh sandboxed copy: scope (only allowed files, at most 700 changed lines), no suppressions, no dangerous APIs, and every shop test passes.',
    kind.judged,
    'Then Bug Hunter tries to break it, and a strict reviewer decides.',
    '',
    '# When you are done',
    'End your reply with exactly one last line:',
    `RESULT: {"summary": "what you did in one or two plain sentences",${job.kind === 'contract' ? ' "title": "the rule in a few words", "rule": "the rule in one plain sentence", "why": "what went wrong, and what it would have cost the shop",' : ''} "bugs": [{"title": "...", "module": "shop/x.mjs", "expected": "...", "actual": "...", "spec": "the spec sentence"}]}`,
    '"bugs" lists real deviations from shop/SPEC.md you noticed in code that your job does not cover. Bug Hunter will look at them next. Use [] when there are none.'
  ]
  if (feedback) {
    lines.push('', '# Feedback from the previous round', 'Your previous attempt was not accepted. Your files are still in your working directory: continue from there and fix exactly this.', feedback)
  }
  return lines.filter(line => line !== null).join('\n')
}
