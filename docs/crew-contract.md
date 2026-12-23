# Strong crew: contract between modules

One supervisor runs agent jobs one at a time against a target app (`shop/`), on a night branch. Each job is one durable Omega workflow. Agents work in their own copy of the target with real tools. Independent checks decide what is accepted. Accepted work is committed, pushed and re-scanned by SonarQube.

## Job
`{ id, kind, agent, title, goal, files: [], criteria: [], data: {}, module: 'shop/x.mjs'|null, attempt }`

| kind | agent | goal | proof needed on top of the common checks |
|---|---|---|---|
| `feature` | builder | implement one backlog item with tests | new module and new test file exist; at least 60% of mutants in the changed modules are killed by the shop suite |
| `bughunt` | hunter | compare one module with shop/SPEC.md and write one test per real deviation | the new test file FAILS on the current code by assertion while every other test passes; or an honest "no bug found" |
| `bugfix` | fixer | make the hunter's failing tests pass | those tests now pass, and so does everything else |
| `sonar` | sonar | fix the SonarQube findings listed for one file | no suppressions or comment-only edits; the suite passes |
| `tests` | mutation | kill the listed surviving mutants of one module | only test files changed; at least 40% of the listed survivors die |
| `repair` | fixer | make the night branch's failed CI or gate pass | the suite passes |

Common checks: only `shop/*.mjs` and `test/shop-*.test.mjs` may change; never SPEC.md or backlog.json; at most 700 changed lines; no suppressions; no dangerous APIs; every shop test passes in a fresh sandboxed copy (except the hunter's new test). Existing test lines may be removed only by `bugfix` and `repair`, at most 15 lines, and the reviewer is told.

## src/worker.mjs: `agent(prompt, { cwd, role, mode, timeoutMs })`
`mode` is 'edit' or 'read'. Shares routing, parking, usage, and events with `ask`. Returns `{ text, result }`, where `result` is the parsed JSON after the last line starting with `RESULT:` or null.

## src/workspace.mjs
- `openIntegration({ repoDir, dir, branch, baseRef })` -> `{ dir, head() , commit(message), apply(patch), reset(sha), push() }`: a git worktree for the night branch. Reuses it when it exists.
- `createWorkspace({ from, to, modulesDir })`: a fresh minimal git repo with `shop/`, `test/shop-*.test.mjs` and a tiny package.json, committed as `base`.
- `readPatch(workspace)` -> `{ patch, files: [{ path, added, deleted, status }] }`, including untracked files.
- `applyToCopy({ from, to, patch })`: fresh workspace plus the patch.

## src/checks.mjs
- `runNode(args, { cwd, timeoutMs })` -> `{ ok, code, output, timedOut }`: node with a minimal env, wrapped in `/usr/bin/sandbox-exec` on macOS (no network, writes only inside cwd).
- `runShopSuite(cwd, files?)` -> `{ ok, pass, fail, failures: [name], output }`.
- `mutationScore({ dir, module, max, only })` -> `{ killed, total, score, survivors: [{ line, from, to, id }] }`.
- `verifyJob({ job, from, patch, files, modulesDir, scratch })` -> `{ ok, stage, output, proof }`. Stages in order: scope, suppression, safety, suite, proof. Never throws. `proof` is a short factual sentence, for example "9 of 12 planted bugs caught".

## src/job.mjs
- `runJob({ job, dir, from, modulesDir, workers, log })` -> `{ status: 'accepted'|'held'|'clean', patch, files, proof, summary, review, rounds, bugs, reason }`. `clean` is a hunter that found nothing. `workers = { work(prompt, cwd), review(prompt, cwd), verify(input) }`.
- Omega steps: work1, check1, review1, work2, check2, review2, work3, check3, review3, final. Later rounds do nothing once a round is accepted. Each later round continues in the same workspace and gets the exact failure and the reviewer's notes.
- Resumes from `omega.json` after a crash.

## src/planner.mjs (pure)
`nextJob({ backlog, history, sonarIssues, sonarFresh, scores, hashes, ci, bugs })` -> job or null.

## crew.json, written by the supervisor, read by the console
`{ version: 2, name, target: 'Corner Shop', started, deadline, ended, cycle, branch, pr, headSha, current: { jobId, agent, title, step, since } | null, agents: [{ id, name, does, status, doing, accepted, held, tried, metric }], before: Metrics, now: Metrics, jobs: [{ id, kind, agent, title, status, proof, summary, reason, rounds, commit, startedAt, endedAt }], bugs: [{ id, title, module, status: 'found'|'fixed', expected, actual, foundBy, commit }], stats, router, updated }`
Metrics: `{ tests, coverage, mutationScore, sonarIssues, gate, features, modules }`, null when unknown.
