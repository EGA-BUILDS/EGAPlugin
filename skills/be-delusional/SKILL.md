---
name: be-delusional
description: Use only when the user explicitly invokes be-delusional or requests a ceiling-breaking spike and distill or a deliberate subtraction purge. Freeze the outcome, test a step change in isolation, then ship a verified, bounded diff.
disable-model-invocation: true
---

# Be delusional

Use this workflow when the user explicitly asks to break the ceiling of incremental improvements and a 5–15% gain would fall short. Accept direct invocations such as "be delusional", "/be-delusional", and "delusional mode", or a clear request for this workflow. Casual emphasis, an ambitious target alone, and requests for ordinary optimization or cleanup leave it inactive. [Full-send](../full-send/SKILL.md) governs authorized delivery when invoked. This workflow changes how far you explore and grants no additional authority. Follow repository, host, and approval rules throughout.

Pick one mode and follow the same four phases.

- **Breakthrough mode (spike and distill).** Test a structural change to latency, payload or bundle size, CI runtime, or architecture against a measurable outcome.
- **Subtraction mode (Thanos Snap).** Remove redundant tests, dead code, or unnecessary surface area while preserving the distinct behaviors, coverage, and contracts that still matter.

Resolve companion skills by name through the active skill catalog when using a remote client.

## Phase 0 — Freeze the baseline

1. Before editing code, list three to five assumptions that constrain the current design. Estimate the best physically or architecturally possible outcome from the measured bottleneck and unavoidable work. If a hard trade-off invalidates the premise, narrow the scope within the user's intent or ask which trade-off the user accepts.
2. Use [benchmark-checklist](../benchmark-checklist/SKILL.md) to measure the exact outcome the user cares about. Measure warm resume when warm resume is the complaint. Record the baseline revision, command, workload, environment, success criteria, and run-to-run variation where applicable. For subtraction, freeze the count or size to reduce, the counting method, and the behaviors that must remain covered. Keep this protocol fixed for the spike and final comparison.
3. Write down the **protected invariants** and how to verify them. Include applicable auth, billing and payments, migrations, tenant isolation, data integrity, and public contracts. Protect the tests or equivalent evidence that prove these behaviors.

Start Phase 1 only after you can reproduce the baseline and have defined how to check the protected invariants.

## Phase 1 — Run a disposable spike

1. Set an aggressive numeric target against the frozen baseline. Examples include a 3–5× speedup, an 80% bundle reduction, or 50% fewer redundant tests. Test the assumptions with the biggest possible effect first.
2. Check disk headroom before creating a disposable branch in an isolated worktree. Cap heavy local concurrency using the host's controls and serialize browser, Playwright, or build runs when resources are tight. Proceed on reversible decisions within the approved scope.
3. Suspend the minimal-diff constraint of [principle-laziness-protocol](../principle-laziness-protocol/SKILL.md) inside the spike. Try architecture changes or broad deletions there. In subtraction mode, check callers, dynamic entry points, and supported configurations before treating code as dead. For duplicate tests, map the removed assertions to retained coverage of the same behavior and failure modes.
4. If progress stalls well below target, use [principle-attack-the-premise](../principle-attack-the-premise/SKILL.md) to test the shared assumption directly. Where delegation is permitted, hand the frozen benchmark, target, and invariants to a different available model family or consult [council](../council/SKILL.md) to challenge the premise. Discover enabled providers and models with `orchestrator_capabilities` in T3 Code or the active harness in Codex, OpenCode, or Antigravity. Respect quota and approval limits. If escalation is unavailable, run the premise test yourself and record the constraint. Allow a fresh experiment that discards the previous approach.

Record the best reproducible spike result that passes the invariant checks. If you miss the target, report the measured limit and the evidence behind it.

## Phase 2 — Distill the result

Treat the breakthrough spike as an existence proof. Start from the clean base and implement only the one to three structural changes that account for most of the gain. Use [principle-laziness-protocol](../principle-laziness-protocol/SKILL.md) to keep the diff surgical, [unslop](../unslop/SKILL.md) to tighten changed prose, and [sol-loop](../sol-loop/SKILL.md) for review when authorized. A clean, bounded subtraction diff may go directly onto the delivery branch for verification.

Verify the candidate with the frozen benchmark and invariant checks. Count a breakthrough as distilled when small, reviewable PRs retain at least 80% of the spike's measured improvement over baseline. If the clean candidate falls short, isolate the missing contribution or report the residual gap. Save the evidence, then delete the owned disposable worktree and branch once the delivery candidate is verified.

## Phase 3 — Add a guardrail and ship

Encode the new floor with the lightest enforceable guardrail that fits the regression, such as a performance budget, test-hygiene check, lint rule, or repository guidance in `AGENTS.md`. Use the repository's documented review, CI, and merge gates. Where the documented fast-ship contract permits it, verify with the frozen benchmark and diff checks and proceed without waiting on unrelated external gates.

Report the frozen metric before and after, the best spike result versus the distilled result, diff size, confirmation that the disposable worktree and branch were deleted, the guardrail, and open trade-offs.
