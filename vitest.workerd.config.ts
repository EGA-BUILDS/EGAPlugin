import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
    }),
  ],
  resolve: {
    alias: {
      "ega-plugin/generated-catalog": new URL("./generated/skills.ts", import.meta.url).pathname,
    },
  },
  test: {
    include: ["tests/worker.test.ts"],
  },
});
