# EGAPlugin Skill Operations Guide

This runbook defines the exact, repeatable procedures for adding owned skills, importing external public skills, updating existing skills, and releasing EGAPlugin to Cloudflare Workers. Follow it alongside [AGENTS.md](../AGENTS.md) and [SPEC-001 Revision 8](specs/SPEC-001.md).

## Repository Layout

| Path                  | Purpose                                                                                               | Edit rules                                                                                                                                                                                            |
| --------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skills/<id>/`        | Approved public skill files served over MCP                                                           | Edit directly for `owned` and `customized` skills; never diverge from `upstream/<id>/` for `tracked` skills.                                                                                          |
| `upstream/<id>/`      | Exact upstream baseline snapshot + required notices                                                   | Managed only by `pnpm skills:import` / `pnpm skills:update`. Never hand-edit.                                                                                                                         |
| `sources.json`        | Provenance, pinned full commit SHA (40 or 64 hex chars), SPDX license, notices, baseline digest, mode | Updated by CLI for external skills; add `{ "id": "<id>", "mode": "owned" }` for owned skills.                                                                                                         |
| `upstreams.json`      | Public Git discovery watches for `pnpm skills:check` and weekly CI                                    | Add a valid JSON entry such as `{"name": "example", "repository": "https://github.com/owner/repo", "branch": "main", "skillsRoot": "skills"}` (`branch` is optional; `skillsRoot` defaults to `"."`). |
| `generated/skills.ts` | Deterministic build output (gitignored)                                                               | Rebuilt via `pnpm build:skills`. Never commit.                                                                                                                                                        |

## Core Invariants (Build Enforcement & Repo Policy)

- **Skill ID & frontmatter (builder-enforced):** Folder `<id>` must match frontmatter `name` (`1-64` chars, `^[a-z0-9]+(?:-[a-z0-9]+)*$`). `description` is `1-1024` chars. Optional non-core fields support strings, string arrays, plain YAML booleans (no YAML tags or anchors), and a string-to-string `metadata` map.
- **Files (builder-enforced + repo policy):** The builder enforces regular UTF-8 files with no dotfiles, symlinks, NUL bytes, or path traversal, within `256 KiB` per file, `512` files per skill, and `16 MiB` per skill/catalog. Repo hygiene policy additionally requires storing all published skill files as non-executable (`100644`) Git blobs.
- **Notices & provenance (builder-enforced):**
  - External skills in `sources.json` must pin a full lowercase hex commit SHA (40 or 64 chars) on an approved public Git host. The Deploy workflow (`.github/workflows/deploy.yml`) specifically requires an exact 40-char Git commit SHA.
  - Every target (`to`) in `rootNotices` must also appear in `notices`.
  - `SKILL.md` must exist inside the upstream skill folder and is forbidden as a root notice.
  - Required notice files (`LICENSE`, `NOTICE`, `CREDITS.md`, etc.) must remain byte-identical between `upstream/<id>/` and `skills/<id>/`.
- **Security:** Never commit secrets, tokens, private skills, or local/personal paths. Never execute untrusted upstream scripts, hooks, filters, or build commands. For static Python syntax verification, run AST parsing only:
  ```bash
  python3 -c 'import ast, pathlib; ast.parse(pathlib.Path("skills/<id>/scripts/<file>").read_text(encoding="utf-8"))'
  ```

---

## 1. Adding a New Owned (First-Party) Skill

Use this when authoring a brand-new skill directly in EGAPlugin (no external upstream).

1. Create a feature branch from `main`:
   ```bash
   git checkout -b feat/add-<id>-skill main
   ```
2. Check that `<id>` does not collide with an existing folder in `skills/` or overlap ambiguously with an existing skill's trigger description.
3. Create `skills/<id>/SKILL.md` (and any supporting `references/` UTF-8 files) with valid frontmatter:
   ```markdown
   ---
   name: <id>
   description: Clear, specific trigger description (1-1024 chars).
   ---
   ```
4. Add an owned entry to `sources.json` (no `upstream/<id>/` folder):
   ```json
   {
     "id": "<id>",
     "mode": "owned"
   }
   ```
5. Run the full verification suite (Section 4), open a PR, get an independent review, and wait for owner authorization before merging and deploying.

---

## 2. Importing External Public Skills

Use this when adding one or more skills from a public Git repository.

### 2.1 Audit Upstream First (Read-Only)

1. Inspect repository visibility (must be public), SPDX license, notice files, default branch, and exact 40-char `HEAD` SHA via `gh api` or a disposable bare clone with hooks disabled (`git -c core.hooksPath=/dev/null`). Never execute upstream scripts or hooks.
2. If you already have an unpinned local copy, run `skills:find-base` to locate an exact match or scored candidate commit, then inspect the match classification and diff to upstream `HEAD` before treating the SHA as provenance:
   ```bash
   pnpm skills:find-base --local <DIR> --repo <URL> --path <PATH> [--branch <BRANCH>]
   ```
3. Audit every candidate skill file for:
   - Secrets, tokens, private paths, or personal data (reject or strip before import).
   - Name collisions with existing skills in `skills/`. Note that `pnpm skills:import` validates the unchanged upstream `SKILL.md` under `--id` before local edits can run, so `--id` must match the upstream frontmatter `name`. If a collision requires renaming, either skip the colliding skill or stage the unmodified baseline under `upstream/<new-id>/`, update `skills/<new-id>/SKILL.md` frontmatter `name` to `<new-id>`, and record `mode: "customized"` with the computed `baselineDigest` in `sources.json` in a reviewed edit.
   - Direct dependencies and companion skills (check relative links like `../other-skill/SKILL.md`).
   - Tool/harness coupling incompatible with the owner's stack (**T3 Code, Codex, Antigravity, OpenCode** over remote HTTPS MCP — no Cursor, Grok Bot, or Claude Code).
4. Decide `tracked` vs `customized` per skill:
   - **`tracked`:** Skill works cleanly as-is on the owner's stack. Keep `skills/<id>/` byte-identical to `upstream/<id>/`.
   - **`customized`:** Skill requires local edits (e.g. stripping Cursor/Grok/Claude Code wording, renaming to avoid a collision, fixing remote-MCP script invocation/digest checks, fixing approval-boundary overrides, or generalizing multi-model provider discovery).

### 2.2 Import via CLI

Create a branch (`git checkout -b feat/import-<name>-skills main`) and run `pnpm skills:import` sequentially (avoid parallel runs against `sources.json`):

- **Skill already contains its own notice (e.g. `LICENSE` inside `<PATH>`):**
  ```bash
  pnpm skills:import \
    --id <id> \
    --repo https://github.com/<owner>/<repo> \
    --path <path-in-repo> \
    --mode tracked \
    --license <SPDX> \
    --notices LICENSE \
    --commit <40-char-SHA>
  ```
- **Notice lives at the upstream repo root (e.g. `LICENSE`):**
  ```bash
  pnpm skills:import \
    --id <id> \
    --repo https://github.com/<owner>/<repo> \
    --path <path-in-repo> \
    --mode tracked \
    --license <SPDX> \
    --notices LICENSE \
    --root-notices LICENSE \
    --commit <40-char-SHA>
  ```
- **Monorepo / nested notice path (e.g. `plugin/LICENSE` mapped to `LICENSE`):**
  ```bash
  pnpm skills:import \
    --id <id> \
    --repo https://github.com/<owner>/<repo> \
    --path <path-in-repo> \
    --mode tracked \
    --license <SPDX> \
    --notices LICENSE \
    --root-notices plugin/LICENSE:LICENSE \
    --commit <40-char-SHA>
  ```
- **Additional in-skill attribution files (e.g. `CREDITS.md`):** include them in `--notices LICENSE,CREDITS.md`.

### 2.3 Apply Customizations & Register Watch

1. For every `customized` skill, edit only `skills/<id>/` (never edit `upstream/<id>/` or required notice files). Verify that:
   - Zero Cursor / Grok Bot / Claude Code-only references remain in approved `SKILL.md` files.
   - Any bundled script stays `100644` in Git, documents `python3 /absolute/path/...` for local installs, and requires manifest URI + SHA-256 verification and host approval rules before execution.
   - Workflow triggers require explicit user intent and preserve project and host approval rules.
   - Relative sibling links resolve and overlapping skill descriptions are disambiguated.
2. Add the upstream root to `upstreams.json` if ongoing update discovery is desired.

---

## 3. Updating Existing External Skills

1. Check all watched upstreams for new commits, removed skills, or new candidates:
   ```bash
   pnpm skills:check
   ```
2. Create a feature branch (`git checkout -b feat/update-<id> main`).
3. Preview the path-scoped commit log and patch at the candidate 40-char SHA (read-only):
   ```bash
   pnpm skills:update --id <id> --commit <40-char-SHA> --dry-run
   ```
4. Review every changed file in the diff for license changes, new scripts, harness coupling, secrets, or breaking behavior. Never execute upstream scripts or hooks.
5. Apply the reviewed update:
   ```bash
   pnpm skills:update --id <id> --commit <40-char-SHA>
   ```
   - For `tracked` skills, both `upstream/<id>/` and `skills/<id>/` update atomically.
   - For `customized` skills, a three-way merge applies upstream changes onto `skills/<id>/`. If conflicts occur, the catalog is left untouched (and simply editing the same conflicting line in `skills/<id>/` will conflict again because `updateSkill()` replays the merge against the old baseline). To recover cleanly: save your desired merged `skills/<id>/` files outside the conflicting path, temporarily reset the conflicting file(s) in `skills/<id>/` to match `upstream/<id>/` so `pnpm skills:update` advances `upstream/<id>/` and `sources.json` cleanly, then reapply your reviewed local customizations in `skills/<id>/` (keeping required notices byte-identical) and run the full verification suite.
   - If a previously `tracked` skill now requires local edits, update `skills/<id>/` and change `"mode"` to `"customized"` in `sources.json`.

---

## 4. Validation, PR, Independent Review & Live Rollout

### 4.1 Local Baseline Checks (Required on Every PR)

Run all baseline checks and confirm zero failures:

```bash
pnpm install --frozen-lockfile
pnpm format
pnpm build:skills
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm exec wrangler deploy --dry-run
```

Note: `eslint.config.mjs` and `.prettierignore` intentionally ignore `skills/**` and `upstream/**` so upstream files remain byte-exact.

### 4.2 PR & Independent Review

1. Commit and push the branch, then open a PR against `main` recording:
   - Pinned upstream commit SHA(s), SPDX license(s), and preserved notice files.
   - Summary of `tracked` vs `customized` skills and every local customization.
   - Exact command outcomes (skill count, total bytes, catalog SHA-256, test counts, dry-run upload size).
2. Request an **independent read-only review** of the actual PR diff (separate reviewer model/thread that does not modify files or execute upstream scripts).
3. Fix all blocking findings, re-run the Section 4.1 checks, push, and run a fresh re-check on the new HEAD SHA until the reviewer returns **APPROVE**.
4. Confirm hosted `CI/Verify` passes on the exact approved HEAD SHA.

### 4.3 Owner Authorization, Merge & Live Deploy

1. **Stop and obtain explicit owner authorization** before merging for release or deploying live (unless explicitly authorized in the current request).
2. Merge the approved PR guarded by its exact reviewed head SHA (`--match-head-commit`), verify that this PR's recorded `mergeCommit.oid` is a 40-character lowercase hex commit reachable from `origin/main`, and only then dispatch the GitHub Actions **Deploy** workflow:
   ```bash
   set -euo pipefail
   gh pr merge <PR_NUMBER> --repo EGA-BUILDS/EGAPlugin --merge --delete-branch --match-head-commit <APPROVED_HEAD_SHA>
   MERGE_SHA=$(gh pr view <PR_NUMBER> --repo EGA-BUILDS/EGAPlugin --json mergeCommit --jq .mergeCommit.oid)
   [[ "$MERGE_SHA" =~ ^[0-9a-f]{40}$ ]]
   git fetch origin main
   test "$(git cat-file -t "$MERGE_SHA")" = "commit"
   git merge-base --is-ancestor "$MERGE_SHA" origin/main
   git checkout main
   git pull --ff-only origin main
   gh workflow run deploy.yml --repo EGA-BUILDS/EGAPlugin --ref main -f ref="$MERGE_SHA"
   ```
3. Watch the Deploy run to completion and record the Run URL, deployed Worker URL, Cloudflare Worker Version ID, and bundle size.

### 4.4 Live Production & Owner-Client Acceptance Verification

1. Run the full 56-check live acceptance suite (**39 wire checks + 17 official `@modelcontextprotocol/client` checks**) against the deployed endpoint:
   ```bash
   MCP_TEST_URL="https://<deployed-worker-host>/mcp" \
   ALLOWED_ORIGIN="https://<deployed-worker-host>" \
   bash tests/protocol/run-local.sh
   ```
   Confirm:
   - Wire suite: **39/39 PASS** (modern `2026-07-28`, legacy `2025-11-25`, pagination, `Origin` checks, `Cache-Control: no-store`, malformed cursors/JSON, and byte-exact SHA-256 verification of every published skill file).
   - Official MCP client suite: **17/17 PASS** (native SEP-2640 resources and fallback tools `search_skills`, `get_skill`, `get_skill_file` byte-identical across all skills).
2. Complete SPEC-001 §9 owner-client acceptance: from the owner's MCP client, connect anonymously to the deployed `/mcp` URL, discover and retrieve the changed skill(s), confirm that the instructions and file digests match the reviewed release commit, verify fallback tools (`search_skills`, `get_skill`, `get_skill_file`) when applicable, and record the client result.

Report the PR URL, recorded merge commit SHA, independent review verdict link, Deploy run URL, Cloudflare Worker Version ID, live suite results, and owner-client verification result.
