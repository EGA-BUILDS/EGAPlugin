import { originValidationResponse } from "@modelcontextprotocol/server";
import { createMcpRuntime, type McpRuntimeOptions } from "./mcp.ts";
import type { RuntimeCatalog } from "./catalog.ts";

export interface Env {
  ALLOWED_ORIGINS?: string;
}

function parseOrigin(value: string): URL | undefined {
  if (!/^https?:\/\/(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::[0-9]+)?$/iu.test(value)) return;
  try {
    return new URL(value);
  } catch {
    return;
  }
}

export function createWorker(catalog: RuntimeCatalog, options: McpRuntimeOptions = {}) {
  const runtime = createMcpRuntime(catalog, options);
  return {
    async fetch(request: Request, env: Env = {}): Promise<Response> {
      const url = new URL(request.url);
      const originHeader = request.headers.get("origin");
      let response: Response;
      if (url.pathname !== "/mcp") {
        response = new Response("Not found", { status: 404 });
      } else if (originHeader === null) {
        response = await runtime.fetch(request);
      } else {
        const origin = parseOrigin(originHeader);
        const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map((entry) => entry.trim());
        const allowedHosts =
          origin &&
          (origin.origin === url.origin ||
            allowed.some(
              (entry) =>
                entry.toLowerCase() === origin.hostname ||
                parseOrigin(entry)?.origin === origin.origin
            ))
            ? [origin.hostname]
            : [];
        response =
          originValidationResponse(request, allowedHosts) ??
          (origin && allowedHosts.length
            ? await runtime.fetch(request)
            : new Response("Forbidden", { status: 403 }));
      }
      const headers = new Headers(response.headers);
      headers.set("cache-control", "no-store");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    },
  };
}
