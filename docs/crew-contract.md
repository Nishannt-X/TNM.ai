# Strong crew: contract between modules

One supervisor moves several jobs at once (`--lanes`, default 3, plus up to 2 repairs and rules) against a target app (`shop/`), on a night branch. Each job is one durable Omega workflow. Agents work in their own copy of the target with real tools. Independent checks decide what is accepted. Accepted work is committed, pushed and re-scanned by SonarQube.

## Job
`{ id, kind, agent, title, goal, files: [], criteria: [], data: {}, module: 'shop/x.mjs'|null, attempt }`

| kind | agent | goal | proof needed on top of the common checks |
|---|---|---|---|
| `feature` | builder | implement one backlog item with tests | new module and new test file exist; at least 60% of mutants in the changed modules are killed by the shop suite |
| `bugfix` | fixer | fix a confirmed bug that is still open | a test fails without the fix and passes with it, and so does everything else |
| `contract` | keeper | draft a rule with a test against a fixed bug | the rule's test fails on the code from before the fix |
| `sonar` | sonar | fix the SonarQube findings listed for one file | no suppressions or comment-only edits; the suite passes |
| `tests` | mutation | kill the listed surviving mutants of one module, or test an unchecked module against its contract | only test files changed; at least 40% of the listed survivors die |
| `repair` | fixer | make the night branch's failed CI or gate pass | the suite passes |

Common checks: only `shop/*.mjs` and `test/shop-*.test.mjs` may change; never SPEC.md or backlog.json; at most 700 changed lines; no suppressions; no dangerous APIs; every shop test passes in a fresh sandboxed copy. Existing test lines may be removed only by `bugfix` and `repair`, at most 15 lines, and the reviewer is told.

## src/worker.mjs: `agent(prompt, { cwd, role, mode, timeoutMs })`
`mode` is 'edit', 'read' or 'probe' (experiments in a throwaway copy). Shares routing, parking, usage, and events with `ask`. Returns `{ text, result }`, where `result` is the parsed JSON after the last line starting with `RESULT:` or null.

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

## src/package.mjs
- `runPackage({ job, dir, from, modulesDir, workers, log })` takes one job through its stops. `workers = { work(role, ...), probe(role, ...), verify, weakness, regression }`.
- `route(job, state, seen)` is pure and decides the next stop from what was just seen: `make`, `check`, `strengthen`, `hunt`, `judge`, `fix`, then the end. A bug fix starts at `fix`, everything else at `make`. Only rules skip `hunt`.
- Limits: 20 stops for a job, 3 tries for each maker. At the limit the job is held with its reason.
- Every stop is an Omega step with a checkpoint. After a crash the job continues at the last finished stop, in the same workspace.
- Returns `{ status: 'accepted'|'held'|'clean', patch, files, proof, summary, review, rounds, bugs, noticed, trail, reason, ... }`. `clean` means the tests already covered the module and nobody could break it.

## src/story.mjs
`buildStory(rows, { jobs, bugs, contracts })` -> `{ moments, stories }` from the log of any run. The replay page plays it (`GET /api/story?run=ID`).

## Lines and lanes (src/night-crew.mjs)
- `workers.enter(agent)` resolves when the agent is free and returns `leave`. First come, first served. A package that waits is logged as `queued`.
- Each package works on its own snapshot of the branch (`jobs/<id>/from`). Saving, measuring and pushing happen for one package at a time.
- When a saved package does not fit with one that was saved meanwhile, it starts over once (`start_over`). After that it is held.
- `shift.json` lists every active package, so after a crash all of them continue.

## src/planner.mjs (pure)
`candidates(known)` lists everything worth doing. `followUp(options)` is a repair or a rule, which starts by itself. `forMakers(options, { busy, onTheWay })` is what Scout may choose from: work for a maker who is free.


## crew.json, written by the supervisor, read by the console
`{ version: 2, name, target: 'Corner Shop', started, deadline, ended, cycle, branch, pr, headSha, active: [{ jobId, agent, title, step, since, waiting, trail }], agents: [{ id, name, does, status, doing, accepted, held, tried, metric }], before: Metrics, now: Metrics, jobs: [{ id, kind, agent, title, status, proof, summary, reason, rounds, commit, startedAt, endedAt }], bugs: [{ id, title, module, status: 'found'|'fixed', expected, actual, foundBy, commit }], stats, router, updated }`
Metrics: `{ tests, coverage, mutationScore, sonarIssues, gate, features, modules }`, null when unknown.
