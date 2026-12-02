---
name: council
description: Trigger this if the user says 'council'.
---

# Council

Before an audit, address outstanding PR comments, fix known issues, and run
relevant checks. Give council the updated implementation; do not defer known
fixes until reviews return. If the user wants to discard the implementation
and explore new ideas, skip fixes to code being replaced.

Bring in three delegates to help with the user's request, usually for review
or feedback. Use one strong model from each of three different available
providers, at high reasoning effort. If the user's instructions name council
members, use those. Otherwise inspect available providers and pick the
strongest enabled model from three distinct providers.

In T3 Code, use `orchestrator_capabilities` to resolve enabled providers and
models, then `delegate_task` to start one delegate per model in parallel.
Elsewhere, use the harness's subagent tools. If a user-named member is
unavailable, report it instead of substituting. If no members were named and
fewer than three providers are available or within quota, proceed with the
available distinct providers (at least two for cross-provider review) and
report which provider was unavailable. If fewer than two distinct providers are
usable, report the blocker and ask whether to proceed with a single reviewer or
wait.

Give each delegate the request and relevant context. For review or feedback,
keep their work read-only. Collect their responses and summarize the useful
findings, disagreements, and recommended next steps.

Do not wait idle. When a result arrives, check its findings against the code
at once and decide what to fix while the other delegates run. Do not edit
files while a delegate still reviews the same checkout. If the user's
instructions mark a delegate as non-blocking, do not wait for it; treat a
late result as feedback and do not record its score.

For a code review, ask each delegate for a score out of 10.
Count each full review pass as one round.
A fresh review after fixes starts a new round.

If the work ends in a pull request, put the results in the PR description.
Put this section before the model and harness line at the end:

```markdown
## Council review

Rounds: 2

| Delegate | Round 1 | Round 2 |
| --- | --- | --- |
| Provider A (Model 1) | 7/10 | 9/10 |
| Provider B (Model 2) | 8/10 | 10/10 |
| Provider C (Model 3) | 7/10 | 9/10 |
```

If a delegate gives no score, write `no score`. Do not invent one.
If the PR is open, edit the description. Do not post a comment for this.
If there is no PR, put the same results in the final reply only.

If you agree with their recommendations, make the changes and request a fresh
review after. Continue this process until all delegates are satisfied with the
outcome.

Do not let repeated reviews result in scope creep. It is your job to fight to
keep scope limited.
