# Expose loki as a Read-Only MCP Server

Date: 2026-12-26

## Problem

External MCP clients (Claude Code, Cursor, VS Code, and similar tools) cannot read loki's agents, chats, transcripts, or memory.

loki already bundles `@modelcontextprotocol/server` and runs an internal Streamable HTTP MCP server (`daemon/acp/loki-tools.ts` via `LoopbackMcpHttp` in `daemon/mcp/proxy.ts`), but it binds to an ephemeral port with per-chat, in-memory UUID tokens strictly for ACP child sessions. There is no stable, user-facing MCP endpoint on the daemon.

## Decisions

1. **Transport (`http://127.0.0.1:41414/mcp`)**: Mount a Streamable HTTP route (`MCP_SERVER_PATH = "/mcp"` in `mod/paths.ts`) directly on the daemon's existing loopback server in `mod/index.ts` (`startServer`). Extract the Streamable HTTP request handling from `daemon/mcp/proxy.ts` into a shared helper so both `LoopbackMcpHttp` (internal ACP) and the external `/mcp` route share the same 4 MB body cap, JSON-RPC `notifications/cancelled` abort handling, SSE streaming, and `createMcpHandler(..., { responseMode: "json" })` plumbing. Never mount `/mcp` on the LAN listener (`0.0.0.0:41415`).
2. **Opt-in & Authentication**: Off by default. Persist `{ enabled: boolean }` in `~/.loki/state/mcp-server.json` (`paths.mcpServer`). Store a dedicated 32-byte random hex Bearer token in the OS keychain via `host.secrets` (separate from `~/.loki/token`, with timing-safe `sameSecret` comparison on `Authorization: Bearer <token>`). Return `404` when disabled and `401` when enabled without a valid Bearer token. Rotating the token immediately invalidates the old one without affecting desktop or phone sessions.
3. **Read-Only Tool Surface (v1)**: Register 7 read-only tools (`annotations: { readOnlyHint: true }`) in a new `mod/mcp-server.ts` module:
   - `agent_list` — list agents (`id`, `name`, `description`, `home_mac`, `reachable`) across this Mac and reachable paired Macs.
   - `chat_list` — list open (and optionally archived via `include_archived`) visible chats with optional `agent_id`, `filter`, and `label` filters across this Mac and reachable paired Macs, using `ChatListing` visibility rules (excluding hidden, pass, advisor, and helper chats).
   - `chat_read` — read transcript rows (`conversation_id`, optional `agent_id`, `from`, `to`, `full`, `char_offset`), reusing `readRows` from `daemon/history-tools.ts` and `ChatProjection.fullThread` for local chats (returning a clear error for remote chats on paired Macs if not locally mirrored).
   - `chat_search` — search transcripts (`query`, optional `agent_id`, `conversation_id`, `role`, `has_images`, `has_files`, `after`, `before`, `include_archived`, `limit`, `offset`), reusing `searchRows` from `daemon/history-tools.ts` across visible chats.
   - `memory_list` — list non-binary files in `shared/` and/or a specific `agent_id`'s memory repo (`path`, `bytes`, `modified_at`), reusing `memoryTree` / `walkMemoryFiles` and `isBinaryFile`.
   - `memory_read` — read a text file from `shared/<path>` or `<agent_id>/<path>` with `offset`/`limit` line pagination, enforcing `containedFile` symlink/path-traversal containment and rejecting binary files.
   - `memory_search` — BM25 + exact-phrase search across `shared/` and one or all local agents' memory repos (`query`, optional `agent_id`, `path_prefix`, `max_hits`), reusing `searchMemory` from `daemon/memory-search.ts`.
4. **Settings UI & Frames**: Add an "Expose loki over MCP" block in **Preferences › MCP servers** (`app/src/settings/mcp.tsx`) with an enable/disable toggle, endpoint URL, masked token with Reveal, Copy Config (`mcpServers` JSON snippet), and Rotate Token actions, backed by frames (`mcp_server_get`, `mcp_server_set`, `mcp_server_rotate`) in `core/frames/` and `mod/frames/`.
5. **Documentation**: Update `docs/manual.md` (under MCP servers), `docs/architecture.md` (ports table and mod section), and `docs/SECURITY.md` (loopback `/mcp` endpoint and token lifecycle) in the implementation PR.

## Verification

- Automated tests in `test/mcp-server.test.ts` covering:
  - Disabled `404`, missing/invalid Bearer `401`, valid Bearer `200`, and token rotation.
  - 4 MB body limit and JSON-RPC `notifications/cancelled` request cancellation.
  - Visibility exclusion of hidden, pass, advisor, and helper chats.
  - Path-traversal and binary file refusal in `memory_read`.
  - Pagination and filtering across all 7 tools.
- Frame and Settings UI tests for enable/disable and token rotation.
- Full CI check: `bun run format:check && bun run lint && bun run typecheck && bun run test && bun run test:node && bun run build:app && bun run build:mod && bun run smoke`.
