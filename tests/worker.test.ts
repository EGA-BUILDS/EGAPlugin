import { expect, it } from "vitest";
import releaseWorker from "../src/index";

const base = "https://ega-plugin.test";
const fetchWorker = (path: string, init?: RequestInit, allowed?: string) =>
  releaseWorker.fetch(new Request(base + path, init), { ALLOWED_ORIGINS: allowed });

it.each([
  "/missing",
  "/authorize",
  "/oauth/callback",
  "/oauth/token",
  "/register",
  "/.well-known/oauth-protected-resource/mcp",
])("returns a non-cacheable 404 for %s", async (path) => {
  const response = await fetchWorker(path);
  expect(response.status).toBe(404);
  expect(response.headers.get("cache-control")).toBe("no-store");
});

it.each([
  "null",
  "",
  "https://evil.example",
  "https://ega-plugin.test/path",
  "https://ega-plugin.test:",
  "https://%65ga-plugin.test",
  "https://ega-plugin.test:123",
  "https://ega-plugin.test@evil.example",
  "https://ega-plugin.test, https://evil.example",
  "https://allowed.example:444",
])("rejects Origin %j before processing MCP", async (origin) => {
  const response = await fetchWorker(
    "/mcp",
    { method: "POST", headers: { origin }, body: "broken" },
    "https://allowed.example"
  );
  expect(response.status).toBe(403);
  expect(response.headers.get("cache-control")).toBe("no-store");
});

it.each([undefined, base, "https://allowed.example", "https://hostname.example:444"])(
  "allows MCP dispatch for Origin %j",
  async (origin) => {
    const response = await fetchWorker(
      "/mcp",
      { method: "GET", headers: origin === undefined ? {} : { origin } },
      "https://allowed.example, hostname.example"
    );
    expect(response.status).toBe(405);
    expect(response.headers.get("cache-control")).toBe("no-store");
  }
);

it("serves the generated catalog anonymously in both protocol versions", async () => {
  for (const modern of [true, false]) {
    const version = modern ? "2026-07-28" : "2025-11-25";
    const clientInfo = { name: "local-worker-test", version: "1.0.0" };
    async function rpc(method: string, params: Record<string, unknown> = {}) {
      const response = await fetchWorker("/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": version,
          ...(modern && { "mcp-method": method }),
          ...(modern && typeof params.name === "string" && { "mcp-name": params.name }),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: modern
            ? {
                ...params,
                _meta: {
                  "io.modelcontextprotocol/clientInfo": clientInfo,
                  "io.modelcontextprotocol/clientCapabilities": {},
                  "io.modelcontextprotocol/protocolVersion": version,
                },
              }
            : params,
        }),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const raw = await response.text();
      const data = response.headers.get("content-type")?.includes("text/event-stream")
        ? raw
            .split("\n")
            .find((line) => line.startsWith("data: "))
            ?.slice(6)
        : raw;
      return JSON.parse(data!) as unknown;
    }
    const discovery = modern
      ? await rpc("server/discover")
      : await rpc("initialize", { protocolVersion: version, clientInfo, capabilities: {} });
    expect(discovery).toMatchObject({
      result: {
        capabilities: { extensions: { "io.modelcontextprotocol/skills": expect.any(Object) } },
      },
    });
    if (modern) {
      expect(await rpc("skills/list")).toMatchObject({ result: { skills: expect.any(Array) } });
    }
    const retrieved = await rpc("tools/call", {
      name: "get_skill_file",
      arguments: { name: "egaplugin-rollout", path: "SKILL.md" },
    });
    expect(retrieved).toMatchObject({
      result: { content: [{ type: "text", text: expect.stringContaining("sha256:") }] },
    });
  }
});
