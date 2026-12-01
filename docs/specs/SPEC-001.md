# SPEC-001 — EGAPlugin personal public MCP

**Revision 8 · Owner-adopted for v0.3.0 · 2026-12-01**

This revision supersedes Revision 7. Earlier feasibility reports describe prior designs and historical evidence.

## 1. Decision

EGAPlugin serves the owner's reviewed, public, non-sensitive Agent Skills over MCP. The source of truth is the single public repository `EGA-BUILDS/EGAPlugin`. Anyone who can reach its Streamable HTTP `/mcp` endpoint can read the same catalog.

## 2. Scope and infrastructure budget

### 2.1 Scope

Public skill discovery and retrieval, Git-managed provenance, offline imports and updates, a weekly upstream report, and a manual release workflow.

### 2.2 Exclusions

Private skills and sensitive content are prohibited in the public repository and on the anonymous Worker. The release has no server-side skill execution, writes through MCP, account system, OAuth provider, GitHub OAuth app, or KV namespace.

### 2.3 Infrastructure budget

One stateless Cloudflare Worker on Workers Free and GitHub Actions in the existing repository. Use the Workers development subdomain and disable preview URLs. Provisioning and deployment require explicit owner authorization.

## 3. Repository and architecture

- `skills/<id>/` contains the approved public distribution. Each skill starts at `SKILL.md` and may include public supporting files.
- `upstream/<id>/` contains the reviewed external baseline. It exists on disk when there are external skills.
- `sources.json` records every skill's provenance. `upstreams.json` records discovery watches.
- The build generates one immutable catalog module from approved files. The Worker bundles that module and serves its contents without any runtime network or storage lookup for catalog data.

## 4. MCP contract

Use the pinned `@modelcontextprotocol/server@2.4.0`, `createMcpHandler`, and the official SEP-2640 `SkillsExtension` from `@modelcontextprotocol/server/ext/skills`. Keep modern 2026-07-28 and legacy 2025-11-25 Streamable HTTP negotiation covered by the pinned official client and wire tests.

Expose deterministic, bounded paginated `skills/list`, direct `skills/get`, and manifest-addressed `resources/read` through the extension. A skill entry contains its URI, frontmatter, and exact manifest of file URIs, SHA-256 digests and byte lengths. Resources return the approved bytes. Preserve the public Agent Skills file layout for local use.

The same catalog backs the read-only compatibility tools `search_skills` for metadata, `get_skill` for instructions and manifest, and `get_skill_file` for one exact manifest file. Hosts verify the requested URI and digest before use. Hosts control any subsequent skill execution through their own approval and sandbox mechanisms.

## 5. Git-based management and provenance

An owned source records `id` and `mode`. A tracked or customized source additionally records `repository` (HTTPS on an approved public Git host: `github.com`, `gitlab.com`, `codeberg.org`, `bitbucket.org`, or `git.sr.ht`), `path` (repository-relative, or `.`), full `commit`, reviewed `license`, skill-relative `notices` and `baselineDigest`. Tracked distributions match their baseline byte-for-byte. Customized distributions keep local edits while preserving required notices byte-for-byte in both trees.

Run `pnpm skills:check` for path-scoped commit ranges, subjects and GitHub compare links, removed skills, and discoveries. Watch entries take `name`, `repository`, optional `branch`, and optional `skillsRoot` defaulting to `.`. The check uses the default upstream branch for recorded skills and the configured watch branch for discovery. It does not change checked-out files.

Use `pnpm skills:find-base` to compare a local copy against upstream history, `pnpm skills:import` to stage a reviewed explicit commit SHA, and `pnpm skills:update --dry-run` to inspect the upstream patch, proposed approved-tree diff, merge conflicts and candidate validation before applying a reviewed explicit SHA. Customized updates merge current approved files and the incoming snapshot against the previous baseline and report conflicts before writing. The PR establishes upstream correspondence, redistribution rights, public suitability and approval.

## 6. Security and execution

Validate `Origin` before dispatching `/mcp` to the SDK. Reject malformed or disallowed values with HTTP 403. Allow requests with no Origin header, requests from the endpoint's own origin, and explicitly configured origins or bare hostnames in `ALLOWED_ORIGINS`. Return 404 for unknown routes. Set `Cache-Control: no-store` on Worker responses. Use `preview_urls: false`.

Apply strict build-time checks to source metadata, frontmatter, paths, file types, size, baselines, notices and manifest integrity. Review all published skill files for sensitive content and redistribution rights. Treat upstream content as untrusted data. Fetch into disposable bare repositories with hooks disabled and inspect Git trees and blobs. Never execute upstream scripts, hooks, filters or build commands. The Worker only returns catalog data and never executes skill scripts.

## 7. Deployment, configuration, and rollback

### 7.1 Worker

Keep `workers_dev: true`, `preview_urls: false`, the verified compatibility flags and the generated catalog alias in `wrangler.jsonc`. `ALLOWED_ORIGINS` is the only optional application setting.

### 7.2 CI and manual deployment

Run `pnpm install --frozen-lockfile`, `pnpm build:skills`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test` and `pnpm exec wrangler deploy --dry-run` on the release candidate. Record the versions, commands, outcomes and open items and obtain independent review of the actual diff before merge.

After merge and explicit owner approval, manually dispatch Deploy on `main` for the reviewed main SHA. Deploy repeats the checks before invoking Wrangler with workflow credentials. The weekly GitHub workflow only reports actionable upstream findings in one labeled issue. It never merges or deploys content.

### 7.3 Rollback

If the deployed release fails verification, use the previous reviewed Worker version or ship a reviewed revert from `main`. Withdraw any improperly published content promptly with owner authorization.

## 8. Operational limits

Keep the existing build limits for each file, skill, and complete catalog. Keep the bundle within the Workers Free limits and verify it with the Wrangler dry run. Investigate concrete failures or regressions during personal use.

## 9. Release roadmap

| Release | Scope                                                                                                                                  |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| v0.1.0  | Historical MCP runtime and local protocol verification                                                                                 |
| v0.2.0  | Historical build-time provenance and Git skill lifecycle                                                                               |
| v0.3.0  | Live personal public MCP, upstream discovery and reporting, catalog lifecycle commands, manual deploy and personal-client verification |

The v0.3.0 release acceptance is practical personal use. Verify the candidate offline, deploy with owner authorization, and connect anonymously from the owner's MCP client. Confirm discovery and retrieval of the released skill and compare its content and digests with the reviewed commit. Exercise fallback tools if the client uses them. Record the deployed SHA, endpoint, client and result.

## 10. Relationship to other projects

EGAPlugin is the public distribution surface for these skills. Private or legacy skill systems remain outside its repository and runtime.

## 11. Official references and version boundaries

Verify SDK behavior against the pinned server and client v2.4.0 releases before changes. The Skills extension is based on the [reviewed SEP-2640 beta snapshot](https://github.com/modelcontextprotocol/ext-skills/blob/c0705f9071caa539eeb2c9f5f2f77ac16b048ca6/specification/beta/skills.mdx).

### Normative specifications

- [MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28) and [Streamable HTTP security requirements](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http#security-%26-endpoint)
- [MCP Skills extension beta](https://skills.extensions.modelcontextprotocol.io/specification/beta/skills) and [SEP-2640 design record](https://modelcontextprotocol.io/seps/2640-skills-extension)
- [Skills extension reference repository](https://github.com/modelcontextprotocol/ext-skills)
- [Agent Skills file format](https://agentskills.io/specification)

### SDK v2 implementation guidance

- [Official TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) and [v2.4.0 source](https://github.com/modelcontextprotocol/typescript-sdk/tree/v2.4.0)
- [SDK v2 documentation](https://ts.sdk.modelcontextprotocol.io/v2/)
- [Protocol versions](https://ts.sdk.modelcontextprotocol.io/v2/protocol-versions)
- [Upgrade to v2](https://ts.sdk.modelcontextprotocol.io/v2/migration/upgrade-to-v2)
- [Support for 2026-07-28](https://ts.sdk.modelcontextprotocol.io/v2/migration/support-2026-07-28)
- [Sessions, state and scaling](https://ts.sdk.modelcontextprotocol.io/v2/serving/sessions-state-scaling)
- [Web-standard runtimes](https://ts.sdk.modelcontextprotocol.io/v2/serving/web-standard.html)
- [Serving Skills](https://ts.sdk.modelcontextprotocol.io/v2/servers/skills.html)
- [Official coding-agent skills](https://github.com/modelcontextprotocol/typescript-sdk/tree/main/skills) and [Skills implementation skill](https://github.com/modelcontextprotocol/typescript-sdk/tree/main/skills/mcp-typescript-sdk-skills)

### Verification and product context

- [Official MCP conformance suite](https://github.com/modelcontextprotocol/conformance)
- [Skills extension implementation tracker](https://github.com/modelcontextprotocol/ext-skills/blob/main/docs/implementations.md)
- [Anthropic product announcement](https://claude.com/resources/articles/skills-over-mcp-tasks-and-more)
- [Codex filesystem skills](https://learn.chatgpt.com/docs/build-skills) and [OpenCode filesystem skills](https://opencode.ai/docs/skills/)

Use the announcement and implementation tracker to choose candidates for real-client testing. Record compatibility only after observing the client in the relevant workflow.

### Cloudflare runtime and security

- [Worker platform limits](https://developers.cloudflare.com/workers/platform/limits/)
- [Official Workers Vitest integration](https://developers.cloudflare.com/workers/testing/vitest-integration/)
- [Worker TypeScript and generated types](https://developers.cloudflare.com/workers/languages/typescript/)
- [Worker versions and deployments](https://developers.cloudflare.com/workers/versions-and-deployments/)
- [Worker preview and version URLs](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/)

---

## 12. Verification

- Validate the real catalog and provenance at build time. Test malformed inputs, symlinks, notice preservation, baseline tampering and catalog limits using offline fixtures.
- Verify three-way integrity between canonical files, the generated catalog and observed MCP manifests and file bytes. Exercise discovery, resource reads, fallback parity, pagination and modern and legacy protocol negotiation.
- Exercise the actual Worker in Workerd without bindings or credentials. Verify Origin filtering, unknown-route behavior, and cache headers.
- Exercise upstream checks, import, base matching, and both update modes using temporary local Git repositories. Confirm conflict handling leaves approved files, provenance and baselines unchanged.
- Record the personal-client acceptance in §9 during authorized rollout.
