# TNM.ai · The night manager

**A team of nine AI agents that takes a codebase overnight, builds features, proves and fixes real bugs, and has one draft pull request ready in the morning.** It never merges. You decide.

Built for the WeMakeDevs [Night Shift](https://www.wemakedevs.org/hackathons/nightshift) hackathon with **Tirion** (every agent), **Future AGI Omega** (durable workflows and memory) and **SonarQube Cloud** (findings and the quality gate).

![How the nine agents hand work to each other](docs/night-manager-flow.svg)

## The chore

Every team has a list nobody gets to: small features, code that no longer matches its spec, tests that would not notice a bug, SonarQube findings. The night manager works through that list while you sleep, and shows its proof for everything it did.

## The team

| Agent | What it delivers | How it is proved |
|---|---|---|
| **Scout** | The next job, chosen from bugs, SonarQube findings, the backlog and weak tests | SonarQube findings are used only when its scan matches the current commit |
| **Builder** | A backlog feature with tests | At least 60% of the bugs planted in the new code must be caught by its tests |
| **Bug Hunter** | A failing test for each place where code breaks its spec | The test must fail by assertion while every other test passes. Finding nothing is a valid result |
| **Fixer** | The fix for a proven bug | The hunter's test and all other tests pass |
| **Contract Keeper** | A rule that stops that kind of bug, for you to approve once | The rule's test must fail on the code from before the fix |
| **Sonar Fixer** | Fixes for real SonarQube findings | Tests pass, nothing is suppressed, and SonarQube scans it again |
| **Mutation Hunter** | Tests for bugs the suite would miss | At least 40% of the listed surviving planted bugs must now be caught |
| **Reviewer** | An attempt to break every change, in its own copy | It runs its own experiments, and must give the exact failing input to send work back |
| **Sentinel** | A tested commit on the night branch | The suite runs again after each commit, and a failure rolls it back. GitHub Actions and SonarQube then check the push |

## How a job works

1. Scout picks a job. The agent gets its own copy of the app and works there with real tools: it reads, edits and runs tests.
2. Independent checks run in a fresh, sandboxed copy. The agent never grades its own work.
3. The Reviewer reads the change. If the checks or the Reviewer say no, the agent gets the exact reason and continues in the same copy, for up to three rounds.
4. Accepted work becomes a commit on `night/<run>` and is pushed to one draft pull request. Rejected work goes in the morning report with its reason.

**Work flows between agents.** A bug the Builder notices goes to the Bug Hunter. A proven bug goes to the Fixer. A fix goes to the Contract Keeper. A push leads to a new SonarQube scan, and its findings go back to Scout.

### Contracts: approve once, protected from then on

After a bug is fixed, the Contract Keeper drafts a rule in plain words with a real test. It waits on the **Contracts** page. Until you approve it, it stays in Omega's memory quarantine, where no agent can recall it. Once you approve it, its test joins the suite, every later change has to pass it, agents cannot edit it, and it carries over to later nights.

### Safety

- Agents run in Tirion's required macOS sandbox with permission requests refused: no writes outside their copy and no network for their commands.
- Checks run under `sandbox-exec` with no network and no access to keys. Without macOS, that second layer is missing, so use a container there.
- Agents may change only `shop/*.mjs` and `test/shop-*.test.mjs`. The spec, the backlog, the checks and CI are out of reach.
- `main` is never pushed to, and nothing is merged.

## How we use the tools

- **Tirion** does all the agent work: each job is one or more headless sessions (`src/worker.mjs`). Quota, rate limits, timeouts and refused commands are told apart. When the allowance runs out, the shift waits for the reset and continues the same job. Tirion also wrote most of the current version; its prompts are in [docs/tirion](docs/tirion).
- **Omega** runs each job as a durable workflow with a checkpoint after every step (`src/job.mjs`). `@future-agi/omega-memory` keeps lessons from rejected tries, and holds proposed contracts in quarantine until a person approves them (`src/contracts.mjs`).
- **SonarQube Cloud** scans the night pull request after each push. Its findings become jobs, and the next scan shows whether the fix worked (`src/remote.mjs`). The same gate protects this repository.

## The app the agents work on

`shop/` is **Corner Shop, a sample app** made for this project. A person wrote [the spec](shop/SPEC.md) and the backlog. Tirion wrote the first draft in one short session. **No bugs were added to it on purpose.** The only planted bugs are temporary ones, in throwaway copies, used to test the tests.

## Run it

You need Node 24, Git, the GitHub CLI signed in, and [Tirion](https://www.tirioncode.com/) signed in (`tirion auth login --setup`).

```sh
npm ci --ignore-scripts
npm run web                                             # the console, http://127.0.0.1:4173
caffeinate -dimsu scripts/night-crew.sh tonight --hours 6
```

Options: `--base REF` (default `origin/main`), `--hours`, `--pace-ms` (the shortest time between job starts, to spread model use over the night), `--no-push` to stay local. Keep the lid open and the charger in.

Everything is in `runs/<name>/`: `night-shift.log` with timestamps, `morning-report.md`, `morning-digest.txt`, and each job's change in `jobs/<id>/accepted.patch`. Check a finished log with `node src/evidence.mjs runs/<name>/night-shift.jsonl`. It flags silences over 6 minutes, restarts and runs under six hours.

### Pull the plug

```sh
kill -9 $(pgrep -f "node src/night-crew.mjs tonight")
```

The watchdog starts it again within seconds. Omega continues the interrupted job at its last finished step, in the same working copy. If the whole machine stops, run the same command again.

## Honest notes

- Runs before `nightshift-main` used an earlier design where agents had no tools. The last of them ran for six hours and had nothing accepted. That failure is why the agents now have tools, three rounds and exact feedback. Those modes are described in [docs/earlier-modes.md](docs/earlier-modes.md).
- Tests that pass, a planted-bug score and an AI review are good evidence, not proof that code is correct. That is why a person merges.
- **AI tools used to build this besides Tirion:** Claude Code (planner, supervisor, contracts, reviews of Tirion's work, integration, this README), Codex (first interface, first Omega workflows, CI) and Antigravity with Gemini (first SonarQube triage). At run time every agent is Tirion.
