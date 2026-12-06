---
name: be-delusional
description: "Break past incremental 5-15% limits on ambitious engineering tasks: performance, latency, payload or bundle cuts, CI speedups, architectural rewrites, dead-code or flaky test purges, and plateaued optimizations. Apply whenever the user asks to be bold or delusional, pushes for step-function speed or size reductions, wants to delete bloated tests or code, or when a conservative approach stalls."
---

# Be delusional

Default coding habits anchor on pre-agent economics: small patches, timid 10% gains, and untouched legacy constraints. Activate this workflow for ambitious optimization, latency or payload reduction, CI speedups, first-principles rewrites, large-scale test or dead-code purges, stalled problems, or any direct "be delusional" invocation. Skip it for tiny localized bugfixes or copy edits where a minimal patch is already optimal.

This workflow expands exploration ambition and grants no extra approval authority. Follow repository, host, and approval boundaries throughout. [Full-send](../full-send/SKILL.md) governs unattended merge delivery when requested. Resolve companion skills by name through the active skill catalog when using a remote client.

Choose the mode that fits the goal and run all four phases:

- **Breakthrough mode (spike and distill).** Chase a step change in latency, payload or bundle size, query count, CI runtime, or architecture against a real measured outcome.
- **Subtraction mode (Thanos Snap).** Purge redundant or flaky tests, dead code, or excess surface area while preserving every invariant and behavior that matters.

## Phase 0 — Lucid sanity check and frozen truth

1. **Challenge sacred assumptions.** Before editing code, list three to five assumptions constraining the current design and estimate the physical or architectural ceiling from unavoidable work. If a real trade-off invalidates the premise, say so plainly and narrow scope; otherwise push forward without timid check-ins.
2. **Build and freeze the exact measurement.** Apply [benchmark-checklist](../benchmark-checklist/SKILL.md) to the exact user pain point (warm resume if warm resume is slow, real-sized data or snapshots over synthetic mocks). If no reproducible benchmark or test-runtime baseline exists yet, build the tightest real harness first. Record baseline revision, command, workload, environment, run-to-run variance, and target. For subtraction, freeze counts, runtime, flake signals, and required behaviors.
3. **Lock protected invariants.** Name what cannot weaken or break (auth, billing and payments, migrations, tenant isolation, data integrity, public contracts) and the exact checks proving them.

**Gate:** Do not enter Phase 1 until the baseline reproduces reliably and protected invariant checks run green.

## Phase 1 — Unshackled ceiling-breaker (disposable spike)

1. **Set an aggressive numeric target.** Aim for 3–5× faster, 50–80% smaller, CI under target minutes, or 50% fewer low-signal tests. Treat a 5–15% gain as diagnostic proof that you only tuned the old shape; keep hunting the real limiter.
2. **Isolate and protect the host.** Check disk headroom before creating a disposable branch in an isolated worktree. Cap heavy local concurrency and serialize browser, Playwright, or large build runs so the machine never stalls or fills disk.
3. **Suspend minimal-diff conservatism.** Inside the disposable spike, suspend [principle-laziness-protocol](../principle-laziness-protocol/SKILL.md). Test structural rewrites, data-flow eliminations, or sweeping deletions freely. In subtraction mode, verify callers, dynamic entry points, and supported configs before deleting code, and map removed tests to retained coverage of the same behaviors and failure modes.
4. **Refuse early plateaus (attack and escalate).** Do not accept "architecture makes this impossible." When stuck well below target, apply [principle-attack-the-premise](../principle-attack-the-premise/SKILL.md) to test the blocking assumption directly, or throw away the tangled spike and try a fresh architecture. Where delegation is permitted, hand the frozen benchmark, target, and invariants to a different enabled model family or consult [council](../council/SKILL.md) to challenge the premise. Discover enabled providers dynamically via `orchestrator_capabilities` in T3 Code or the active harness in Codex, OpenCode, or Antigravity; respect quota and approval limits.

**Gate:** Record the best reproducible spike result that passes all protected invariant checks, or document the measured physical floor with evidence.

## Phase 2 — Ruthless distillation ("36,000 lines to 300 lines")

1. **Treat breakthrough spikes as existence proofs, never final PRs.** Start from the clean base branch and inspect the spike strictly as read-only reference. Re-implement only the one to three structural levers responsible for most of the win as small, reviewable PRs. Clean, bounded subtraction purges may land directly on the delivery branch.
2. **Switch back to surgical discipline.** Apply [principle-laziness-protocol](../principle-laziness-protocol/SKILL.md) to keep diffs tight, [unslop](../unslop/SKILL.md) on changed prose, and [sol-loop](../sol-loop/SKILL.md) for review when authorized.
3. **Verify retention and clean up.** Re-run the frozen benchmark and invariant checks. A distilled breakthrough should retain at least 80% of the spike's improvement over baseline; if it drops short, isolate the missing lever or report the exact gap. Once verified, delete the disposable spike worktree and branch immediately.

**Gate:** Delivery candidate passes frozen benchmark and invariants, and the disposable spike worktree/branch is deleted.

## Phase 3 — Lock the new floor and ship

1. **Prevent regression structurally.** Add the lightest enforceable guardrail that holds the gain (a perf budget check, test-hygiene lint, CI threshold, or concise `AGENTS.md` rule).
2. **Match delivery ceremony to the repository contract.** Follow full review, CI, and merge gates on strict production repos; where a repo documents a fast-ship contract, verify with the frozen benchmark and diff checks without stalling on unrelated external gates.

Report: frozen metric before and after, best spike ceiling versus distilled PR result, diff size, confirmation that the disposable spike worktree and branch were deleted, guardrail added, and remaining trade-offs.
