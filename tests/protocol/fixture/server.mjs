// Loopback HTTP adapter for the production Worker handler and offline fixture catalog.
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { buildCatalog } from "../../../scripts/build-skills.ts";
import { createStaticCatalog } from "../../../src/catalog.ts";
import { createWorker } from "../../../src/worker.ts";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "0" },
    "allowed-origin": { type: "string", default: "https://allowed.example" },
    canonical: { type: "boolean" },
  },
});
const fixtureRoot = fileURLToPath(new URL("../../fixtures/", import.meta.url));
const catalog = await buildCatalog(
  values.canonical ? {} : { skillsDir: fixtureRoot + "skills", provenanceRoot: fixtureRoot }
);
const worker = createWorker(createStaticCatalog(catalog));

const server = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method,
      headers: Object.entries(req.headers).flatMap(([key, value]) =>
        value === undefined ? [] : [[key, Array.isArray(value) ? value.join(", ") : value]]
      ),
      body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks),
    });
    const response = await worker.fetch(request, { ALLOWED_ORIGINS: values["allowed-origin"] });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error(error);
    res.writeHead(500, { "cache-control": "no-store" });
    res.end();
  }
});

server.listen(Number(values.port), "127.0.0.1", () => {
  console.log(`LISTENING http://127.0.0.1:${server.address().port}`);
});
