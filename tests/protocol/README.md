# Protocol verification

Run `tests/protocol/run-local.sh` after installing root dependencies. The wire suite and pinned official client start the actual Worker handler on loopback with the seven fixture skills under `tests/fixtures/skills`. They cover both protocol eras, Skills extension delivery, fallback parity, Origin policy, pagination and invalid input. The catalog runtime and Workerd tests also exercise the generated release catalog.

To use an already-running personal Worker, set `MCP_TEST_URL` to its `/mcp` URL. Set `ALLOWED_ORIGIN` to an explicitly configured origin to exercise the allowlist. Both clients connect anonymously.
