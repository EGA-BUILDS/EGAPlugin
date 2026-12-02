import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import packageInfo from "../package.json";
import { CATALOG } from "../generated/skills";
import { buildCatalog, type CatalogSkill, verifyThreeWayIntegrity } from "../scripts/build-skills";
import { createStaticCatalog } from "../src/catalog";
import { createMcpRuntime } from "../src/mcp";

function client(runtime: ReturnType<typeof createMcpRuntime>) {
  return async function rpc<T>(method: string, params: object = {}, legacy = false): Promise<T> {
    const version = legacy ? "2025-11-25" : "2026-07-28";
    const name = "uri" in params ? params.uri : "name" in params ? params.name : undefined;
    const response = await runtime.fetch(
      new Request("https://ega-plugin.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": version,
          ...(!legacy && { "mcp-method": method }),
          ...(!legacy && typeof name === "string" && { "mcp-name": name }),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            ...params,
            ...(!legacy && {
              _meta: {
                "io.modelcontextprotocol/clientInfo": {
                  name: "catalog-integrity",
                  version: "1.0.0",
                },
                "io.modelcontextprotocol/clientCapabilities": {},
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              },
            }),
          },
        }),
      })
    );
    const raw = await response.text();
    expect(response.status, `${method}: ${raw}`).toBe(200);
    const payload = response.headers.get("content-type")?.includes("text/event-stream")
      ? raw
          .split("\n")
          .find((line) => line.startsWith("data: "))
          ?.slice(6)
      : raw;
    const body = JSON.parse(payload!) as { result?: T; error?: unknown };
    expect(body.error).toBeUndefined();
    expect(body.result).toBeDefined();
    return body.result!;
  };
}

it("serves every canonical catalog entry and resource through the release MCP runtime", async () => {
  const rpc = client(createMcpRuntime(createStaticCatalog(CATALOG)));
  const capabilities = {
    resources: expect.any(Object),
    extensions: { "io.modelcontextprotocol/skills": expect.any(Object) },
  };
  expect(await rpc("server/discover")).toMatchObject({
    capabilities,
    _meta: { "io.modelcontextprotocol/serverInfo": { version: packageInfo.version } },
  });
  expect(
    await rpc(
      "initialize",
      {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "catalog-integrity", version: "1.0.0" },
      },
      true
    )
  ).toMatchObject({
    protocolVersion: "2025-11-25",
    capabilities,
    serverInfo: { version: packageInfo.version },
  });

  async function tool(name: string, args: object, legacy: boolean): Promise<unknown> {
    const result = await rpc<{ content: { text: string }[]; isError?: boolean }>(
      "tools/call",
      { name, arguments: args },
      legacy
    );
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return JSON.parse(result.content[0]!.text);
  }

  const skills: CatalogSkill[] = [];
  let cursor: string | undefined;
  do {
    const page: { skills: CatalogSkill[]; nextCursor?: string } = await rpc(
      "skills/list",
      cursor ? { cursor } : {}
    );
    skills.push(...page.skills);
    cursor = page.nextCursor;
  } while (cursor);
  expect(skills).toHaveLength(CATALOG.skills.length);
  for (const skill of skills) {
    expect(await rpc("skills/get", { uri: skill.uri })).toMatchObject({ skill });
  }
  const resources = [];
  for (const { uri } of skills.flatMap((skill) => skill.resources)) {
    const result = await rpc<{ contents: { uri: string; text: string }[] }>("resources/read", {
      uri,
    });
    expect(result.contents).toEqual([{ uri, text: expect.any(String) }]);
    resources.push({ uri, bytes: new TextEncoder().encode(result.contents[0]!.text) });
  }
  for (const legacy of [false, true]) {
    expect(await rpc("resources/list", {}, legacy)).toMatchObject({ resources: [] });
    expect(await rpc("resources/templates/list", {}, legacy)).toMatchObject({
      resourceTemplates: expect.any(Array),
    });
    expect(await tool("search_skills", { limit: 10 }, legacy)).toEqual({
      skills: skills.slice(0, 10).map(({ uri, frontmatter: { name, description } }) => ({
        uri,
        name,
        description,
      })),
    });
    for (const skill of skills) {
      const name = skill.frontmatter.name;
      expect(await tool("get_skill", { name }, legacy)).toEqual({
        name,
        uri: skill.uri,
        instructions: CATALOG.files[skill.uri],
        files: skill.resources.map(({ uri, digest, size }) => ({ uri, digest, size })),
      });
      for (const { uri, digest, size } of skill.resources) {
        const path = decodeURIComponent(uri.slice(`skill://${name}/`.length));
        expect(await tool("get_skill_file", { name, path }, legacy)).toEqual({
          uri,
          text: CATALOG.files[uri],
          digest,
          size,
        });
      }
    }
  }
  const report = await verifyThreeWayIntegrity({
    catalog: {
      ...CATALOG,
      totalBytes: Object.values(CATALOG.files).reduce(
        (total, file) => total + Buffer.byteLength(file),
        0
      ),
    },
    observed: { skills, resources },
  });
  expect(report.issues).toEqual([]);
  expect(report.checked).toEqual({
    skills: CATALOG.skills.length,
    resources: Object.keys(CATALOG.files).length,
    bytes: Object.values(CATALOG.files).reduce((total, file) => total + Buffer.byteLength(file), 0),
  });
});

it("preserves standard YAML frontmatter and boundary-length files across the MCP runtime", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "egaplugin-frontmatter-"));
  const uri = "skill://alpha/SKILL.md";
  const relativePath = `${"a".repeat(149)}/${"b".repeat(150)}`;
  const fileUri = `skill://alpha/${relativePath}`;
  const markdown = `---
name: alpha
description: >
  A folded
  description.
license: MIT
compatibility: |-
  First line.
  Second line.
metadata:
  owner: test
  version: "2"
allowed-tools: Read
disable-model-invocation: true
examples:
  - one
  - two
---

# Instructions
`;
  try {
    await mkdir(path.join(root, "alpha", path.dirname(relativePath)), { recursive: true });
    await writeFile(path.join(root, "alpha", "SKILL.md"), markdown);
    await writeFile(path.join(root, "alpha", relativePath), "at limit");
    const catalog = await buildCatalog({ skillsDir: root });
    const rpc = client(createMcpRuntime(createStaticCatalog(catalog)));
    const { skills } = await rpc<{ skills: CatalogSkill[] }>("skills/list");
    expect(skills[0]?.frontmatter).toEqual({
      name: "alpha",
      description: "A folded description.\n",
      license: "MIT",
      compatibility: "First line.\nSecond line.",
      metadata: { owner: "test", version: "2" },
      "allowed-tools": "Read",
      "disable-model-invocation": true,
      examples: ["one", "two"],
    });
    expect(await rpc("skills/get", { uri })).toEqual(expect.objectContaining({ skill: skills[0] }));
    const resources = await Promise.all(
      [uri, fileUri].map(async (uri) => {
        const { contents } = await rpc<{ contents: { text: string }[] }>("resources/read", { uri });
        expect(contents.map(({ text }) => text)).toEqual([catalog.files[uri]]);
        return { uri, bytes: new TextEncoder().encode(contents[0]!.text) };
      })
    );
    const read = await rpc<{ content: { text: string }[] }>("tools/call", {
      name: "get_skill_file",
      arguments: { name: "alpha", path: relativePath },
    });
    expect(JSON.parse(read.content[0]!.text)).toMatchObject({ uri: fileUri, text: "at limit" });

    const observed = { skills, resources };
    const report = await verifyThreeWayIntegrity({ skillsDir: root, catalog, observed });
    expect(report.issues).toEqual([]);

    const tampered = skills.map((skill) => ({
      ...skill,
      frontmatter: { ...skill.frontmatter, metadata: { owner: "changed", version: "2" } },
    }));
    const mismatch = await verifyThreeWayIntegrity({
      skillsDir: root,
      catalog,
      observed: { ...observed, skills: tampered },
    });
    expect(mismatch.issues).toEqual([expect.objectContaining({ kind: "skill-mismatch", uri })]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
