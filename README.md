# TNM.ai · Night Shift

**A crew of five AI agents that works your codebase overnight, proves every change, and hands you a morning queue of verified drafts. It never pushes or merges.**

Built for the WeMakeDevs [Night Shift](https://www.wemakedevs.org/hackathons/nightshift) hackathon with **Tirion** (coding agent), **Future AGI Omega** (durable workflows) and **SonarQube Cloud** (quality gate).

![Night Shift event flow](docs/night-shift-flow.svg)

## The crew

| Agent | Job | How it proves its work |
|---|---|---|
| **Scout** | Fetches `origin/main` and exports a snapshot of the exact commit SonarQube analyzed | If SonarQube's analyzed revision ≠ `main`, the scan is marked stale and no edits happen |
| **Sentinel** | Runs the full test suite whenever `main` moves | Logs pass/fail counts per commit |
| **Sonar Fixer** | Takes the highest-priority open SonarQube issue. Tirion writes the fix, then a **second Tirion pass reviews the diff adversarially** | The fix must pass syntax checks, a 40-changed-line limit and the full test suite in an isolated copy, then get reviewer approval. On a failure or a reviewer objection, Omega sends it back for one appeal and verifies it again |
| **Mutation Hunter** | Maps coverage gaps, then Tirion writes new tests for the weakest file | **Every AI-written test must catch deliberately planted bugs.** TNM plants up to 12 mutants (`<`→`<=`, `&&`→`\|\|`, …) and keeps the test only if at least 50% of them make it fail. Tests are also scanned for unsafe APIs first |
| **Counterexample Patrol** | Tirion refactors the shipping-price rule once, then the patrol audits it every tick | 128 contract baskets, then 73 batches × 8,400 baskets (613,200 comparisons). A one-cent mismatch holds the release |

The **Night Shift supervisor** (`src/night-shift.mjs`) runs every lane inside Omega workflows with sync checkpoints. It ticks every 5 minutes, logs a heartbeat every 60 seconds, alternates the model-heavy lanes to spread Tirion usage, and rewrites `morning-report.md`, `morning-digest.txt` and `crew.json` every minute.

### Event bus and loops back

The agents hand work to each other over a durable event bus (`src/bus.mjs`, persisted to `runs/<name>/bus.json` with atomic writes). The supervisor is still the scheduler: it owns pacing, the Tirion budget, checkpoints and crash recovery. Each tick, after Scout and Sentinel, it runs the open bus task with the highest priority (oldest first). If there is none, it runs the routine lanes. Only one model call happens per tick. A task with the same type and key is never published twice, a task claimed before a crash runs again after restart, and every `published` / `claimed` / `completed` / `failed` step is logged as a `bus` event.

| Rule | Trigger | Handoff | What happens |
|---|---|---|---|
| R1 | Sonar fix held at `review` or `tests` (never reopened) | `tests.request` → Mutation Hunter, priority 1 | Tirion writes mutation-checked tests for that file. The reviewer notes or failing test output go with the request |
| R2 | Sonar fix ready for approval | `tests.request` → Mutation Hunter, priority 3 | Adds tests around the area the fix touched |
| R3 | Mutation tests ready | `suite.extend` (supervisor, no model call) | The accepted test goes into `runs/<name>/extra-tests/`. Every later Sonar verification copies it into the isolated workspace |
| R3 | …and the request came from R1 | `sonar.retry` → Sonar Fixer, priority 1 | Reopens the held fix. The next repair prompt gets the reviewer notes plus *"New mutation-verified tests now guard …"* |
| R3b | Mutation tests held, file not testable, or already attempted | `sonar.retry`, priority 2 | The fix still gets one more try, with the reviewer notes as feedback |
| R4 | Sentinel `suite_failed` on `main` | `interlock` | Sonar Fixer and Mutation Hunter pause until a later commit passes. Patrol keeps running |
| R5 | Patrol finds a price mismatch | `regression` (no model call) | Writes `test/pricing-regression.night.test.mjs`, which checks the **original** price for the mismatched basket. It is queued as a draft and added to `extra-tests` |

A Sonar item can be reopened only once, so the loops always end. The morning report has a **Handoffs** section with counts by type and one line per loop, for example *"Reviewer rejected fix for src/x.mjs:12 → Mutation Hunter wrote tests (killed 9/12) → Sonar Fixer retried with stronger suite → draft ready"*. `crew.json` gains `bus: { open, done, failed, byType, recent }`.

**Tirion router** (`src/worker.mjs`): every model request goes through Tirion in a tool-denied, ephemeral session, currently on Claude Sonnet 5.5. Failures are classified as quota, rate limit, timeout, empty or failed. Exhausted routes are parked until their reset time, and the park survives restarts. Affected items are **deferred with backoff, not dropped**. Our first overnight run failed exactly here: the ChatGPT allowance ran out and every issue was silently marked done. This router is the fix.

## Run the six-hour shift

```sh
npm ci --ignore-scripts
tirion auth login --setup          # Tirion signed in (Claude Code profile works)
caffeinate -dimsu scripts/night-shift.sh tonight
```

`scripts/night-shift.sh` is a watchdog: if the supervisor crashes or is killed, it restarts in 5 seconds, and Omega resumes every in-flight workflow from its last checkpoint. Re-running the same name always resumes. Flags: `--hours 6 --tick-ms 300000 --heartbeat-ms 60000 --pace-ms 0 --no-patrol`. `--pace-ms N` (default 0 = off) spreads real model jobs over the night: after a routine Sonar or Mutation job starts, the next one waits at least N ms, so the backlog is not drained in the first hour. Handoff tasks between agents are never paced. Ticks skipped for pacing are quiet and are logged as `paced` with the minutes until the next job. The last job time is saved in `shift.json`, so pacing survives restarts. Changing `--pace-ms` on an existing run name needs a fresh run name.

Outputs in `runs/<name>/`: `night-shift.log` / `.jsonl` (timestamped events), `morning-report.md` (wins **and** what went wrong), `morning-digest.txt` (Slack-ready), `queue.json` + `tests-queue.json` (drafts), `drafts/*.patch`, `crew.json` (live snapshot for the console). Check the evidence with `node src/evidence.mjs runs/<name>/night-shift.jsonl` (Node 24). It flags any silence longer than 6 minutes, a span under six hours, or a missing end record.

### Pull the plug

```sh
scripts/night-shift.sh plug-test --hours 0.1 --tick-ms 60000
kill -9 $(pgrep -f "night-shift.mjs plug-test")   # mid Tirion call
grep -E "resume|watchdog" runs/plug-test/night-shift.log runs/plug-test/watchdog.log
```

Verified result: `watchdog restart {"exit":137}` → `shift resume {"gapMs":7015,"lastEvent":"appeal revising"}` → `omega resume {"next":["appeal"]}`. The repair, isolated verification and review were not re-run.

## Open the web console

From this directory, use Node 24 and Git. Run `npm ci --ignore-scripts`, then `npm run web`. Open [TNM.ai locally](http://127.0.0.1:4173). Keep the server on loopback. Anyone with local access to this service can launch a model run or record a decision.

- Select **New run → Scripted demo** for a keyless Omega run. Live repair and night patrol use your Tirion model allowance.
- Open **Runs** to filter the timeline, compare code or test a basket. Try a $35 member order with standard shipping and zero weight. In the demo the rejected version charges $5. At $34.99 the versions agree.
- **Sleep contracts** authorize local approval of verified patches only for future console launches of the chosen type. Keep the same server running through completion. A six-hour patrol needs the twelve-hour option because the model work precedes the audit. Revocation and expiry return control to you.
- **Reports** shows coverage and local decisions. Download the handover, filtered event log or released patch. Approvals do not edit files, push changes, certify Sonar results or merge PRs.

The dashboard refreshes every three seconds. Live status is inferred from recent log activity. After seven minutes of silence, the console shows No signal. The repository link identifies the project. Work is scoped to the local pricing sample.

## Where to find the tools

Open [Tools](http://127.0.0.1:4173/#tools) in the running console. Tirion is the coding assistant. Run `tirion command-center` in Terminal to see recent development sessions. Runtime requests use temporary sessions. Omega runs inside Node. Open Runs and select Checkpoints to inspect it. SonarQube Cloud is the hosted code scanner. Tools links to the configured main project and GitHub Actions.

### Inspect a public repository

Install GitHub CLI at `/opt/homebrew/bin/gh`, `/usr/local/bin/gh`, or `/usr/bin/gh` and sign in with `gh auth login`. Enter a public GitHub URL or owner/name, inspect the default branch and select a regular JS or TS file up to 32 KiB. TNM lists up to 500 eligible files. It never installs dependencies from the inspected project or executes that code.

Choose Analyze file to find nested conditional returns in block statements. This is a local syntax check independent of SonarQube. **Send to Tirion** shares the selected statement with the configured model. Omega compares the conditions and leaf expressions in order, retries once and offers a proposed file for download. This structural check cannot replace repository tests. Other languages get repository metadata only.

### Publish a review request

For an approved, released live pricing run, select **Create draft PR** and confirm publication. Only the configured project Nishannt-X/TNM.ai and sample/pricing.js are eligible. The server rechecks the candidate, exact patch and remote baseline, then creates a deterministic branch and draft PR using GitHub CLI credentials. No automatic merges. Demo runs, downloads and Sleep Contracts alone never publish. Local access to this console permits publication under your GitHub identity. Keep it on a trusted machine and never expose the port.

## Run the courtroom demo

Use Node 24, Git and npm on macOS or Linux. From this directory:

```sh
npm ci --ignore-scripts
npm test
npm start -- demo trial
cat runs/trial/morning-report.md
git apply --check runs/trial/review.patch
npm run replay -- runs/trial/candidate.js
```

Demo uses scripted responses on the real Omega workflow. Look for the 41st basket. A member spending exactly $35 loses free shipping when an inclusive comparison becomes strict. The verifier rejects that patch and the revised one must match all 128 contract baskets. Replay checks an additional grid immediately, without creating elapsed-time evidence.

## Use real Tirion workers

Install [Tirion](https://www.tirioncode.com/) and run `tirion auth login --setup`. Pick a subscription or model you control. The worker inherits PATH and HOME for Tirion settings. It denies tools and uses an ephemeral session in a temporary directory. Only use personal, shareable source. The chosen provider receives the prompts and may charge for usage.

```sh
npm start -- live my-fix
npm start -- patrol overnight
```

Live requests a risk assessment and a refactor. Patrol does the same and withholds the patch until 73 Omega batches pass, five minutes apart. Over six hours it compares $0.00 through $72.99 by cent, weights 0 through 20, both membership states and both shipping speeds. This takes 613,200 comparisons. A mismatch stops release immediately. On macOS use `caffeinate -i node src/shift.mjs patrol overnight` and keep the lid open.

Use one process per run name. Repeat a command with the same name to resume. Use a fresh name for new inputs. The runner logs UTC events in `runs/NAME/night-shift.jsonl` and `night-shift.log`, updates `morning-report.md`, and saves Omega checkpoints and journal records locally. Never publish raw checkpoints or model session data. Preserve the original log and disclose interruptions. A six-hour span alone does not establish uninterrupted operation.

## Pull the plug

```sh
PAUSE_AFTER=challenge node src/shift.mjs demo plug
# In a second terminal, use the PID printed by the paused process.
kill -KILL <PID>
node src/shift.mjs demo plug
cat runs/plug/night-shift.log
```

The next step is appeal. The scout and first repair each start once. Replace demo with live for a real model run. Every completed Omega superstep is saved by atomic rename. A killed in-flight model request may be retried. A stopped audit logs its restart and reuses completed receipts.

## SonarQube Cloud and GitHub

1. Publish this directory alone as the project. Import it in [SonarQube Cloud](https://sonarcloud.io/) and select GitHub Actions analysis. Disable automatic analysis if enabled. Use the default EU endpoint.
2. Set repository Actions variables SONAR_ORGANIZATION and SONAR_PROJECT_KEY. Generate a token in My Account → Security and store it as the Actions secret SONAR_TOKEN. Require the **verify** check and human review on main. Every push builds and tests the code. Pushes to main and pull requests also wait for the SonarQube gate on the scanned revision. The free plan does not support standalone feature branch scans. Missing credentials block the scan.
3. For the live Sonar watcher, provide SONAR_PROJECT_KEY and SONAR_TOKEN through your local secret manager. Run `npm start -- night sonar-watch`. This separate six-hour mode polls the main project every five minutes. It accepts only unresolved javascript:S3358 code smells for sample/pricing.js and processes each finding key once. It may find nothing. Keep the checkout aligned with the analyzed main branch.
4. Inspect the patch on a clean feature branch. Run `git apply --check runs/my-fix/review.patch` before applying. Use the confirmed draft action or open a PR manually. CI compares the proposed pricing function to the PR base, reruns the suite and scans the revision. The baseline gate in the report never certifies a candidate. Only a reviewer should merge.

## Live SonarQube triage & morning review queue

In addition to the shadow pricing patrol (`src/shift.mjs`), `src/triage-shift.mjs` runs a continuous multi-agent loop against live open SonarQube issues:

```sh
node src/triage-shift.mjs triage-dec22 --hours 6 --interval-ms 300000 --max-issues 1
```

1. **Freshness check (`src/sonar.mjs`)** — pulls open issues from SonarQube Cloud and verifies the analyzed commit matches `origin/main` before allowing any edits. Stale scans are blocked.
2. **Prioritized triage (`src/triage.mjs`)** — ranks issues by severity (`BLOCKER` → `INFO`) and type (`VULNERABILITY` → `BUG` → `CODE_SMELL`), skipping unsafe paths and already-processed keys.
3. **Omega workflow (`@future-agi/omega-core`)** — runs `repair` → `challenge` → `appeal` → `reverify` with sync checkpoints (`omega.json` + `tools.jsonl`). If isolated verification fails, Tirion receives the failure output for one revision attempt.
4. **Isolated verification** — copies the repo into a temp directory (never touching live files), runs `node --check`, and executes `node --test test/*.test.mjs`.
5. **Local draft queue** — stages verified unified diffs under `runs/<id>/drafts/` and `runs/<id>/queue.json` plus `runs/<id>/morning-report.md`. Approve or reject them in **Reports → Morning review queue** at [http://127.0.0.1:4173/#reports](http://127.0.0.1:4173/#reports). Nothing is pushed or merged automatically.

## Boundaries and attribution

Tirion wrote the GitHub adapter, the console API and its initial tests, the shipping app, proof interpreter, worker adapter, shift runner, overnight audit and associated tests. **Additional AI tools used besides Tirion:** Codex (initial UI, Omega orchestration, Sonar integration, reporting, CI, and verification), Antigravity / Gemini (first SonarQube triage engine, isolated verification, morning review queue, coverage fixes, and documentation) and Claude Code / Claude Opus (Night Shift supervisor, Tirion router, reviewer agent, Mutation Hunter, watchdog, crew console view, architecture diagram and tests). At runtime, every agent request goes through Tirion. Omega Core 1.9.0 runs the workflow through AgentWorkflowRunner, registered model providers, tools, checkpoint resume and a file journal. The provider adapter invokes Tirion directly. See [Omega cookbook 39](https://github.com/future-agi/omega/tree/main/examples/cookbook/39-crash-safe-workflow).

The verifier interprets a restricted expression grammar and rejects unsupported constructs, including calls and mutations. It checks equivalence on finite sets. It cannot establish that the original policy was correct or prove equivalence for arbitrary JavaScript. A separate shipping policy test checks the published sample. See [the demo plan](docs/demo.md).

Check a finished patrol with `node src/evidence.mjs runs/overnight/night-shift.jsonl`. It flags interruptions, gaps over six minutes, missing batches and insufficient active duration. This is a consistency check on local logs, not independent attestation.
