#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
if [[ -z "${MCP_TEST_URL:-}" ]]; then
  exec pnpm exec vitest run tests/protocol/protocol.test.ts
fi

ORIGIN_ARGS=()
if [[ -n "${ALLOWED_ORIGIN:-}" ]]; then
  ORIGIN_ARGS+=(--allowed-origin "$ALLOWED_ORIGIN")
fi
node tests/protocol/mcp-suite.mjs --url "$MCP_TEST_URL" "${ORIGIN_ARGS[@]}"
node tests/protocol/official-client.mjs --url "$MCP_TEST_URL" --sdk-root "$ROOT"
