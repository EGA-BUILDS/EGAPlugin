# EGAPlugin

EGAPlugin is a personal, authenticated Skills over MCP provider. The `v0.2.0` release adds a reviewed Git workflow and build-time provenance checks. The included catalog contains fixture skills for local verification.

The Worker serves one authenticated Streamable HTTP MCP endpoint at `/mcp` through the MCP SDK v2 `createMcpHandler` and the SEP-2640 Skills extension, backed by the immutable build-generated catalog. Authorization uses the Workers OAuth provider, GitHub owner identity and one KV namespace. The Worker fails closed when the protected-resource configuration is missing, and it is not deployed permanently. The [live spike evidence](docs/feasibility/V010-002-live-evidence.md) records measured results, failed checks and open gates. The [original feasibility report](docs/feasibility/V1-001-report.md) preserves the earlier local research.

## Planned V1 architecture

[**SPEC-001 Revision 7**](docs/specs/SPEC-001.md) governs this implementation. V1 targets Cloudflare Workers Free with a native MCP TypeScript SDK v2 `createMcpHandler`, the official SEP-2640 Skills extension, and one immutable skill catalog generated from approved Git files. The authentication design uses the Workers OAuth provider, GitHub owner identity, and one KV namespace. The [archived Revision 5](docs/specs/archive/SPEC-001-rev5.md) is a historical reference.

## Local development

```bash
pnpm install --frozen-lockfile
pnpm build:skills
pnpm dev
```

`pnpm build:skills` renders `generated/skills.ts` from the approved files under `skills/`. The module is gitignored and required before bundling, Worker-runtime tests or a deployment dry run.

## Manage skills in Git

Use one PR for the canonical skill, its provenance, and any upstream baseline. Each skill requires one entry in `sources.json`.

| Mode         | Approved files                                           | Upstream baseline                                      |
| ------------ | -------------------------------------------------------- | ------------------------------------------------------ |
| `owned`      | Create or edit `skills/<id>/`                            | None                                                   |
| `tracked`    | Copy the exact reviewed upstream files to `skills/<id>/` | Keep the same files in `upstream/<id>/`                |
| `customized` | Keep local edits in `skills/<id>/`                       | Keep the unmodified reviewed files in `upstream/<id>/` |

1. For external content, fetch the reviewed public repository at a full commit SHA in a disposable Git directory. Inspect the tree and read blobs with Git. Review redistribution terms, scripts, and notices before copying anything. Keep upstream files as data and avoid running any of their code.
2. Record `id`, `mode`, the public HTTPS `repository`, repository-relative `path` (or `.` for the root), full `commit`, reviewed `license`, and skill-relative `notices`. Preserve every required license and notice byte-for-byte in both trees. Use a self-contained upstream distribution when required notices live outside the skill tree. Compute `baselineDigest` with `pnpm build:skills --baseline-digest upstream/<id>`. Owned entries contain only `id` and `mode`.
3. To update a tracked skill, compare the old and new upstream trees with `git diff --no-index`, then replace both trees with reviewed bytes. For a customized skill, compare the current approved tree and incoming snapshot against the previously accepted baseline. Use Git's three-way merge with that baseline and explicitly review additions, deletions, and conflicts before replacing the baseline and updating its provenance.
4. To remove a skill, delete the canonical folder, any baseline folder, and its entry together.
5. Run the verification commands below. In the PR, include the upstream commit and the evidence used to verify the snapshot, license, and notices. The offline builder confirms local consistency. The PR review establishes correspondence to upstream and approval to redistribute. The production rollout remains subject to SPEC-001.

Only approved content in `skills/` enters the Worker bundle. The builder reads provenance and upstream snapshots locally for verification. Its catalog output contains approved resource bytes and manifests.

## Verification

```bash
pnpm build:skills
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm exec wrangler deploy --dry-run
```

These checks cover catalog integrity, provenance, and the local Worker runtime. They require no Cloudflare or OAuth credentials.
