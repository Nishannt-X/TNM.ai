# TNM.ai · The night manager

**A team of nine AI agents that takes a codebase overnight, builds features, proves and fixes real bugs, and has one draft pull request ready in the morning.** It never merges. You decide.

Built for the WeMakeDevs [Night Shift](https://www.wemakedevs.org/hackathons/nightshift) hackathon with **Tirion** (every agent), **Future AGI Omega** (durable workflows and memory) and **SonarQube Cloud** (findings and the quality gate).

![The crew map in the console: Plan, Make, Check, Repair, Rules and Save](docs/crew-map.png)

## The chore

Every team has a list nobody gets to: small features, code that no longer matches its spec, tests that would not notice a bug, SonarQube findings. The night manager works through that list while you sleep, and shows its proof for everything it did.

## The team

| Agent | What it delivers | How it is proved |
|---|---|---|
| **Scout** | Jobs for the three makers, chosen from the backlog, SonarQube findings and weak or unchecked modules | SonarQube findings are used only when its scan matches the current commit |
| **Builder** | A backlog feature with tests | At least 60% of the bugs planted in the new code must be caught by its tests |
| **Bug Hunter** | An input that makes the code break its spec, for new work and for old modules | The Reviewer has to reproduce it before it counts. Finding nothing is a valid result |
| **Fixer** | The fix for a confirmed bug, with a test | The test must fail without the fix and pass with it |
| **Contract Keeper** | A rule that stops that kind of bug, for you to approve once | The rule's test must fail on the code from before the fix |
| **Sonar Fixer** | Fixes for real SonarQube findings | Tests pass, nothing is suppressed, and SonarQube scans it again |
| **Mutation Hunter** | Tests for bugs the suite would miss | At least 40% of the listed surviving planted bugs must now be caught |
| **Reviewer** | A verdict on every change and every reported bug, from its own copy | It runs its own experiments, and must give the exact failing input to send work back |
| **Sentinel** | The first check on every change, and the tested commit at the end | The full suite runs in a clean copy, and again after the commit. A failure rolls the commit back. GitHub Actions and SonarQube then check the push |

## How a job works

Packages of work travel between rooms, several at the same time. What each agent finds decides where a package goes next, so two jobs rarely take the same way.

**Every agent has its own line.** It handles one package at a time. If the next agent is busy, the package waits in front of it while all the others keep moving. Nothing waits for a person: a rule you have not decided on yet does not stop the crew.

1. **Plan.** Scout reads the bugs, SonarQube findings, backlog and weak tests, and gives a job to a maker who is free. It says why. It can only give work to the three makers, so nothing skips the make room.
2. **Make.** The Builder, Sonar Fixer or Mutation Hunter works in its own copy of the app with real tools. They help each other: if the Builder's tests miss too many planted bugs, the Mutation Hunter strengthens them before the work moves on.
3. **Check.** Sentinel runs the tests in a clean, sandboxed copy. The Bug Hunter tries to break the change. The Reviewer judges it. Nothing skips this room, and nobody grades their own work.
4. **Repair.** A confirmed bug goes to the Fixer, and the fix goes back to Sentinel to be checked again. Work that is simply not good enough goes back to its maker with the exact reason, up to three tries.
5. **Save.** Accepted work becomes a commit on `night/<run>`, pushed to one draft pull request. Packages are saved one after the other, each tested together with what was saved before it. If two do not fit together, the later one starts once more from the new branch. Rejected work goes in the morning report with its reason.
6. **Rules.** After a fixed bug, the Contract Keeper drafts a rule against it for you to approve. Then Scout looks at the changed code again.

### Contracts: approve once, protected from then on

After a bug is fixed, the Contract Keeper drafts a rule in plain words with a real test. It waits on the **Contracts** page. Until you approve it, it stays in Omega's memory quarantine, where no agent can recall it. Once you approve it, its test joins the suite, every later change has to pass it, agents cannot edit it, and it carries over to later nights.

### Safety

- Agents run in Tirion's required macOS sandbox with permission requests refused: no writes outside their copy and no network for their commands.
- Checks run under `sandbox-exec` with no network and no access to keys. Without macOS, that second layer is missing, so use a container there.
- Agents may change only `shop/*.mjs` and `test/shop-*.test.mjs`. The spec, the backlog, the checks and CI are out of reach.
- `main` is never pushed to, and nothing is merged.

## The console

`npm run web` opens it on your own machine only.

- **Night Shift** shows the map above live: who is working, where the package is, and the way every job really went. A chip at the top of each page says what is running, or that nothing is.
- **Replay**: every past run in **History** can be played back from its log. Follow the whole run or one bug, from where it was found to its fix and its rule. Nothing in a replay is scripted.
- **Morning report** gives the result in one paragraph, then the proof.
- **Contracts** is where you approve or reject rules.

![A past run played back from its log](docs/replay.png)

## How we use the tools

- **Tirion** does all the agent work: each stop of a job is a headless session (`src/worker.mjs`). Quota, rate limits, timeouts and refused commands are told apart. When the allowance runs out, the shift waits for the reset and continues the same job. Tirion also wrote most of the current version; its prompts are in [docs/tirion](docs/tirion).
- **Omega** runs each job as a durable workflow with a checkpoint after every stop (`src/package.mjs`). `@future-agi/omega-memory` keeps lessons from rejected tries, and holds proposed contracts in quarantine until a person approves them (`src/contracts.mjs`).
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

Options: `--base REF` (default `origin/main`), `--hours`, `--lanes` (how many makers' packages move at once, default 3), `--pace-ms` (the shortest time between job starts, to spread model use over the night), `--no-push` to stay local. Keep the lid open and the charger in.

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
