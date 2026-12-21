# 2026-12-21 · Isolate the submission

The parent directory had no Git history. A new feature branch in omega/ holds only the Node submission. Existing Python and voice tools remain untouched. Local-only approval excludes publishing.

Use the sponsor packages @future-agi/omega-core, omega-memory and omega-sdk 1.9.0 from Future AGI (Apache-2.0, approximately 38, 9 and 1 MB unpacked). Core supplies execution and depends on memory. The SDK is the companion facade. The lockfile records exact versions. TypeScript supplies the AST and type checker, with Node declarations for development. No generated JavaScript runs during comparison. Tirion uses a subscription-backed CLI with tools denied.

Use sync checkpoints and journaled deterministic checks. Keep the baseline gate distinct from the PR gate. Only the PR scan can approve the proposed revision. A separate patrol checks distinct baskets over time while the replay command makes the full grid available immediately.

Review was local. The configured Flash model was unavailable in the T3 catalog. Independent cross-family review and a hosted gate remain outstanding.

## 2026-12-21 · Local console

The approved web app uses the Node HTTP server, browser modules and canvas. This keeps the standalone project independent of the legacy AWS console. Same-origin writes are restricted to loopback. The local approval receipt covers the specific run and patch. Neither the browser nor the approval API has an apply or publish action. New contract grants are scoped by mode and expiration. The lab uses the existing restricted interpreter. Local browser and API tests cover the review flow. No independent cross-family review was available.
