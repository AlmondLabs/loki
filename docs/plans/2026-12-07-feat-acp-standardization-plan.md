# Standardize ACP Harness Behavior in Loki

Date: 2026-12-07

## Goals

1. Isolate harness-specific ACP wire quirks behind one `AcpAdapter` boundary (`daemon/acp/adapter.ts`) instead of scattering vendor checks across process startup, stream parsing, and permission handling.
2. Enforce Loki's own permission policies (read-only `allowedTools`, `NEVER_ASK` Loki tools, `unrestricted` mode, and a local `Always Allow` fallback when an ACP engine does not offer `allow_always`) inside `AcpChats.permission()` for every ACP harness.
3. Normalize programmatic MCP and tool names (`mcp_<server>_<tool>`, `Run <tool>`, `mcp_loki_<tool>`) consistently across `core/harness.ts`, `core/attention/model.ts`, `daemon/acp/`, and `app/src/shared/tool-steps.ts`.

## Scope

- **Core Tool Normalization & Approvals (`core/harness.ts`, `core/attention/model.ts`, `daemon/approvals.ts`)**: Strip `"Run "` before unprefixing `mcp__loki__` / `mcp_loki_`, support hyphenated underscore tool IDs in `extractProgrammaticTitle`, forbid `Always Allow` on `script` / `mcp__loki__script`, export `NEVER_ASK`, and expose `Approvals.isAlways()`.
- **ACP Harness Adapter (`daemon/acp/adapter.ts`, `daemon/acp/process.ts`, `daemon/acp/stream.ts`)**: Move `_meta.claudeCode`, `_meta["_claude/model"]`, and Antigravity capability quirks behind `adapterFor(agentId)`, and normalize `mcp_<server>_<tool>` / `mcp__loki__<tool>` tool names uniformly across harnesses.
- **Loki-side ACP Permission Enforcement (`daemon/acp/chats.ts`)**: Evaluate `shouldAutoAllow`, `NEVER_ASK`, and `approvals.isAlways()` inside `AcpChats.permission()`, offer and persist local `Always Allow` for identifiable tools when an ACP agent omits `allow_always`, and match pass tools by normalized name.
- **UI & Docs (`app/src/shared/tool-steps.ts`, `docs/architecture.md`, `docs/manual.md`)**: Use `acp_tool` in `untitledOf` so normalized ACP MCP calls format consistently, and update architecture and manual docs.
