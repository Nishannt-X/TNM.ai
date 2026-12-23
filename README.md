<div align="center">

# 🌙 TNM.ai · The night manager

### Nine AI agents work on your code all night. In the morning you get one draft pull request, with proof for every change.

[![Tests](https://github.com/Nishannt-X/TNM.ai/actions/workflows/quality.yml/badge.svg?branch=main)](https://github.com/Nishannt-X/TNM.ai/actions/workflows/quality.yml)
[![SonarQube quality gate](https://sonarcloud.io/api/project_badges/measure?project=Nishannt-X_TNM.ai&metric=alert_status)](https://sonarcloud.io/summary/overall?id=Nishannt-X_TNM.ai)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=Nishannt-X_TNM.ai&metric=coverage)](https://sonarcloud.io/component_measures?id=Nishannt-X_TNM.ai&metric=coverage)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**[Results](#final-6-hour-run-results)** · **[How it works](#how-it-works)** · **[The team](#the-team)** · **[The console](#the-console)** · **[Run it](#run-it)** · **[Pull the plug](#pull-the-plug)** · **[Honest notes](#honest-notes)** · **[Credits](#credits)**

<img src="docs/crew-map.png" alt="The live map: packages move between the Plan, Make, Check, Repair, Rules and Save rooms while one waits in line" width="100%">

<sub>The live map during a real practice run. Four agents are at work and one package waits in Bug Hunter's line.</sub>

</div>

Built for the WeMakeDevs [Night Shift](https://www.wemakedevs.org/hackathons/nightshift) hackathon with **Tirion** (every agent), **Future AGI Omega** (durable workflows and memory) and **SonarQube Cloud** (findings and the quality gate).

## Final 6-hour run results

Completed **23 December 2026** (`12:12:55Z` → `18:14:46Z`, **6.0 hours**, **417 cycles**) on branch `night/night-shift-6h` — **[draft PR #14](https://github.com/Nishannt-X/TNM.ai/pull/14)**, never merged to `main`.

| Metric | Start | End |
|---|---:|---:|
| **Changes accepted / held** | — | **31 accepted · 5 held** |
| **Backlog features built** | 0 | **6** |
| **Bugs found & fixed** | 0 | **45** |
| **Tests passing** | 141 | **681** |
| **Line coverage** | 99.6% | **100.0%** |
| **Planted bugs caught (mutation score)** | 98% | **99%** |
| **Open SonarQube findings** | 0 | **0** |
| **SonarQube Quality Gate** | Passed | **Passed** |

- **Full timestamped log:** [`runs/night-shift-6h/night-shift.log`](runs/night-shift-6h/night-shift.log) (2,053 lines)
- **Morning report:** [`runs/night-shift-6h/morning-report.md`](runs/night-shift-6h/morning-report.md)
- **Short digest:** [`runs/night-shift-6h/morning-digest.txt`](runs/night-shift-6h/morning-digest.txt)
- **Automatic quota recovery:** When Claude Pro hit its 5-hour quota at `19:25 IST`, the router parked `tirion-claude-sonnet` on disk and **auto-resumed at `21:20 IST`** with zero human intervention, finishing the remaining 2 h 24 m cleanly.

## The chore

Every team has a list nobody gets to: small features, code that no longer matches its spec, tests that would not notice a bug, SonarQube findings. The night manager works through that list while you sleep. It never merges. **You decide.**

## One bug, from found to never again

This happened in a practice run on 23 December, with nobody touching it until the last step:

| Time | Who | What happened |
|---|---|---|
| 12:57 | **Scout** | Picks `coupons.mjs`, because coupons handle money and nobody had checked it |
| 12:58 | **Bug Hunter** | Two "buy one, get one" coupons on the same product give away too much |
| 12:59 | **Reviewer** | Runs the same input again and confirms that the bug is real |
| 12:59 | **Fixer** | Repairs it, with a test that fails without the fix |
| 13:00 | **Sentinel, Reviewer** | Check the fix, and it is saved |
| 13:01 | **Contract Keeper** | Drafts a rule: *Stacked coupons never over-discount* |
| Later | **You** | Approve the rule once |

The next practice run started from the old code again. The approved rule caught the same bug **within 20 seconds of the start**, before any agent was asked to look for it.

<sub>The first run used the version just before "makers first", so Scout could still send Bug Hunter directly.</sub>

## How it works

> **Plan** → **Make** → **Check** → **Save** → back to Plan, because the code has changed
>
> A real bug: **Check** → **Repair** → **Check** again → a new **Rule** for you to approve

- **Many packages, one line per agent.** Several jobs move at the same time. An agent handles one at a time, and the next package waits in front of it while everyone else keeps going.
- **The route is not scripted.** What each agent finds decides where a package goes next, so two jobs rarely take the same way.
- **Makers first.** Scout can only give work to Builder, Sonar Fixer and Mutation Hunter. Nothing reaches the check room without passing them.
- **Nobody grades their own work.** Tests run in a clean copy, one agent tries to break the change, and another judges it.
- **Nothing waits for you.** A rule you have not decided on yet does not stop the crew.
- **Clashes are handled.** Packages are saved one after the other. If two do not fit together, the later one starts once more from the new code.

<details>
<summary><b>The six rooms in detail</b></summary>

1. **Plan.** Scout reads the backlog, SonarQube findings and weak or unchecked modules, gives a job to a maker who is free, and says why.
2. **Make.** The maker works in its own copy of the app with real tools. If the Builder's tests miss too many planted bugs, the Mutation Hunter strengthens them before the work moves on.
3. **Check.** Sentinel runs every test. The Bug Hunter attacks the change and the older code around it. The Reviewer runs each reported bug again and judges the change.
4. **Repair.** A confirmed bug goes to the Fixer, then back to Sentinel. A bug in a module the package is not about becomes a repair of its own. Work that is not good enough goes back to its maker with the exact reason, up to three tries.
5. **Save.** Accepted work becomes a commit on `night/<run>` in one draft pull request. Rejected work goes in the morning report with its reason.
6. **Rules.** After a fixed bug, the Contract Keeper drafts a rule against it. Then Scout looks at the changed code again.

</details>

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

### Contracts: approve once, protected from then on

A drafted rule is written in plain words and comes with a real test. It waits on the **Contracts** page, in Omega's memory quarantine, where no agent can recall it. Once you approve it, its test joins the suite. Every later change has to pass it, agents cannot edit it, and it carries over to later nights.

## The console

| Page | What it is for |
|---|---|
| **Night Shift** | The live map, who is working, who waits in line, and the way every job really went |
| **Morning report** | The result in one paragraph, then the proof |
| **Contracts** | Approve or reject rules |
| **History** | Every past run, each with a **Replay** button |

A chip at the top of every page says what is running, or that nothing is.

**Replay** plays a past run from its own log. Follow the whole run or a single bug, from where it was found to its fix and its rule. Nothing in it is scripted.

<img src="docs/replay.png" alt="A past run played back from its log" width="100%">

## How we use the tools

| Tool | Its part | Where |
|---|---|---|
| **Tirion** | Every agent stop is a headless Tirion session with real tools in a sandbox. When the allowance runs out, the shift waits for the reset and continues the same jobs | [`src/worker.mjs`](src/worker.mjs) |
| **Omega** | Each package is a durable workflow with a checkpoint after every stop. `omega-memory` keeps lessons from rejected tries and holds unapproved rules in quarantine | [`src/package.mjs`](src/package.mjs), [`src/contracts.mjs`](src/contracts.mjs) |
| **SonarQube Cloud** | Scans the night pull request after each push. Its findings become jobs, and the next scan shows whether the fix worked. The same gate protects this repository | [`src/remote.mjs`](src/remote.mjs) |

## Safety

- Agents run in Tirion's required macOS sandbox with permission requests refused: no writes outside their copy and no network for their commands.
- Checks run under `sandbox-exec` with no network and no access to keys. Without macOS, that second layer is missing, so use a container there.
- Agents may change only `shop/*.mjs` and `test/shop-*.test.mjs`. The spec, the backlog, the checks and CI are out of reach.
- `main` is never pushed to, and nothing is merged.

## The app the agents work on

**Corner Shop is a sample app** made for this project. It lives on the [`feat/shop-draft`](https://github.com/Nishannt-X/TNM.ai/tree/feat/shop-draft/shop) branch, and each night branch starts from there. A person wrote [the spec](https://github.com/Nishannt-X/TNM.ai/blob/feat/shop-draft/shop/SPEC.md) and the backlog. Tirion wrote the first draft in one short session. **No bugs were added to it on purpose.** The only planted bugs are temporary ones, in throwaway copies, used to test the tests.

## Run it

You need Node 24, Git, the GitHub CLI signed in, and [Tirion](https://www.tirioncode.com/) signed in (`tirion auth login --setup`).

```sh
npm ci --ignore-scripts
npm run web                                    # the console, http://127.0.0.1:4173 (only on your machine)
caffeinate -dimsu scripts/night-crew.sh tonight --base origin/feat/shop-draft --hours 6
```

Keep the lid open and the charger in.

<details>
<summary><b>Options and results</b></summary>

| Option | Meaning |
|---|---|
| `--base REF` | Where the night branch starts (default `origin/main`) |
| `--hours N` | How long to work (default 6) |
| `--lanes N` | How many makers' packages move at once (default 3) |
| `--pace-ms N` | The shortest time between new jobs, to spread the model allowance over the night |
| `--no-push` | Stay local |

Everything is in `runs/<name>/`: `night-shift.log` with timestamps, `morning-report.md`, `morning-digest.txt`, and each job's change in `jobs/<id>/accepted.patch`.

`node src/evidence.mjs runs/<name>/night-shift.jsonl` checks a finished log. It flags silences over 6 minutes and runs under six hours, and counts restarts.

</details>

## Pull the plug

```sh
kill -9 $(pgrep -f "node src/night-crew.mjs tonight")
```

The watchdog starts it again within seconds, and Omega continues **every** package at its last finished stop. In a practice run it was killed with three packages on the way, and all three carried on where they were. If the whole machine stops, run the same command again.

## Honest notes

- An earlier design gave the agents no tools. It ran for six hours and had nothing accepted. That failure is why the agents now have tools, three tries and exact feedback. The old modes are described in [docs/earlier-modes.md](docs/earlier-modes.md).
- During `night-shift-6h`, `tirion-claude-sonnet` parked on Claude Pro quota (`19:25` → `21:20 IST`) and resumed automatically; 5 jobs were held honestly and listed with reasons in the morning report.
- Passing tests, a planted-bug score and an AI review are good evidence, not proof that code is correct. That is why a person merges.

## Credits

**Created by [Nishannt-X](https://github.com/Nishannt-X)**: the idea, the way the crew works together, the look of the console and every product decision.

**AI tools used to build it.** The hackathon asks for this list.

- **Tirion** is every agent at run time. It also wrote the sample app's first draft, the sandboxed agents and independent checks, and the first console views ([its prompts](docs/tirion)).
- **Claude Code** wrote the supervisor, the contracts, the current engine, the map, the replay and the docs.
- **Codex** made the first interface, the first Omega workflows and CI.
- **Antigravity with Gemini** made the first SonarQube triage.

<div align="center"><sub>MIT license · More detail in <a href="docs/crew-contract.md">docs/crew-contract.md</a></sub></div>
