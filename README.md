# EGAPlugin

EGAPlugin v0.3.0 is a personal catalog of public, non-sensitive skills served through an anonymous, read-only Streamable HTTP endpoint at `/mcp`. Connect using the deployed Worker URL with no credentials. MCP SDK v2 serves SEP-2640 Skills and the three compatibility tools `search_skills`, `get_skill` and `get_skill_file` from the same immutable catalog. [SPEC-001 Revision 8](docs/specs/SPEC-001.md) governs the release; see [docs/SKILL-OPERATIONS.md](docs/SKILL-OPERATIONS.md) for the complete skill lifecycle and rollout runbook.

## Give a coding agent one prompt

> Read `skills/egaplugin-rollout/SKILL.md`. Check upstreams, find the base of any existing copy, and import or update the public skill I specify at a reviewed commit. Validate and prepare the PR. After I authorize deployment, dispatch the Deploy workflow and verify the skill in my MCP client.

| Operation                   | Command                                                                                                          |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Check upstreams             | `pnpm skills:check` or `pnpm skills:check --json`                                                                |
| Find a local copy's base    | `pnpm skills:find-base --local DIR --repo URL --path PATH [--branch BRANCH]`                                     |
| Import a reviewed commit    | `pnpm skills:import --id ID --repo URL --path PATH --mode tracked --license SPDX --notices LICENSE --commit SHA` |
| Inspect an update           | `pnpm skills:update --id ID --commit SHA --dry-run`                                                              |
| Apply a reviewed update     | `pnpm skills:update --id ID --commit SHA`                                                                        |
| Deploy the reviewed release | After merge and owner authorization, dispatch **Deploy** from `main` with the reviewed main SHA.                 |

`skills/` holds the approved distribution, `upstream/` holds external baselines, `sources.json` records provenance and `upstreams.json` holds discovery watches. Owned skills have no baseline. Tracked skills match their baseline byte-for-byte. Customized skills retain local edits and merge against the old baseline. Every external skill preserves its required license and notices in both trees. The weekly check reports findings in a single labeled issue for human review.

## Local development and verification

```bash
pnpm install --frozen-lockfile
pnpm build:skills
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm exec wrangler deploy --dry-run
```

Run `pnpm dev` after building to use the local endpoint. `ALLOWED_ORIGINS` optionally lists additional browser origins or bare hostnames. The generated catalog is ignored by Git. It contains only approved files from `skills/`. Keep private skills and sensitive material out of this repository and the Worker.
