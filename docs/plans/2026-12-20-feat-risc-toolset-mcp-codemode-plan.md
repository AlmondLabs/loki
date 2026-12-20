# RISC Direct Toolset and MCP in Code Mode

Date: 2026-12-20

## Goals

1. Trim Loki's direct model toolset down to a lean RISC core so every turn pays only for essential primitives (`read`, `write`, `edit`, `bash`, `background_watch`, `codemode`, `subagent`, `user_ask`, `plan`, `chat_message`, plus account proposal tools on account-owning agents).
2. Remove `find` and `grep` from normal chats and `codemode`, keeping them only inside read-only subagents (`loki.read-only`, `followLinks: false`) because read-only workers have no `codemode` and forbid shell wildcards and symlink traversal.
3. Move `web_*`, `memory_*`, `goal_*`, `suggestion_create`, `subagent_status`, and `subagent_stop` behind `codemode` (`callers: ["tools"]`) with concise namespaces, while keeping native background passes (`reflection`, `/doctor`) direct through an added-only `loki.pass-tools` extension.
4. Route all MCP tools through `codemode` (natively) and Loki's `script` tool (on ACP chats), eliminating `mcp_search`, `ChatDoc.mcpKnown`, `McpTools.prepare()`, `McpTools.forget()`, `alwaysLoad`, `McpProxy`, and live-state system prompt churn.
5. Keep script execution safe and ergonomic: save image blocks returned by MCP calls to `tool-results/` for `read`, bypass the 50 KB text spill inside scripts so QuickJS can filter full payloads in RAM, preserve `structuredContent` when an MCP tool declares an `outputSchema`, fence `mcp__*` outputs as untrusted text, enforce per-agent server disablement at execution and approval time, and highlight `destructive: true` calls on the script approval card.

## Architecture Changes

### Direct vs Script-Only Tool Split
- **Direct model tools**: `read`, `write`, `edit`, `bash`, `background_watch`, `codemode`, `subagent`, `user_ask`, `plan`, `chat_message` (and `reply_propose`, `message_propose`, `ticket_propose` on account-owning agents).
- **Removed from normal chats and `codemode`**: `find`, `grep` (registered directly on `loki.read-only` with `followLinks: false`).
- **Script-only (`callers: ["tools"]`)**:
  - Built-in namespaces: `web` (`web_*`), `memory` (`memory_*`), `goals` (`goal_*`), `suggestions` (`suggestion_*`), `subagents` (`subagent_*`), alongside existing `google`, `slack`, `jira`, `flow`, `history`, `schedule`, and `chat`.
  - MCP namespaces: one stable namespace per enabled configured server (`mcp_<server>` matching prefix `mcp__<server>__`), without live `starting`/`down`/`signin` status or flat 60-tool dumps in the system prompt.
- **Read-only subagents (`loki.read-only`)**: Register `find` and `grep` (`followLinks: false`) directly and wrap `history_search`, `history_read`, `web_search`, `web_fetch`, `memory_read`, `memory_search`, and `goal_list` to `callers: ["model", "tools"]`.
- **Native background passes (`loki.pass-tools`)**: An added-only extension attached to `reflection` and `/doctor` pass chats that wraps `MEMORY_TOOLS` and `GOALS_TOOLS` to `callers: ["model", "tools"]` so passes keep direct tool access.

### MCP in Code Mode (Native)
- Remove `mcp_search`, `alwaysLoad` (ignoring legacy `alwaysLoad` keys in `mcp.json`), `ChatDoc.mcpKnown`, `McpTools.prepare()`, `McpTools.forget()`, and `section("mcp")`.
- Register each connected MCP tool with `callers: ["tools"]`, raised `outputLimits` (16 MB / 500k lines) so `pi-durable` does not clip script payloads at 50 KB, and `structuredOutputSchema` when the MCP tool declares an `outputSchema`.
- Add `mapScriptResult()` in `daemon/mcp/results.ts`: save image blocks to `tool-results/` and return their file paths for `read`; keep full text output for QuickJS; keep `trimError()` for errors.
- Pass per-agent `extraNamespaces` and `allowTool` callbacks from `McpTools` into `scriptExtensions()`, enforce `mcp.isEnabledFor(agentId, name)` in `Approvals.beforeTool` and `serverTool.execute`, and fix `ModRegistry.isScriptCallable()` cache staleness when `McpTools` reinstalls tools on `mods.registry`.
- Treat `mcp__*` as untrusted stranger text in `fencedIfRead()`.

### Destructive Script Call Highlighting
- Pass `isDestructive` into `Approvals`, attaching `destructive: true` on `first_call` when a script pauses for a destructive MCP or mod tool.
- Render a negative dot, a `Destructive` callout naming the tool, and a destructive `Allow` button in `ApprovalProposal` (`app/src/item/proposal.tsx`).

### MCP in `script` (ACP)
- Remove `McpProxy` (keeping `LoopbackMcpHttp`) and `McpTools.acpServers()` / `acpReadOnly()`.
- Include `...mcp.chatTools()` in `LokiTools` so ACP chats reach MCP tools through `mcp__loki__script`.
- When `chat.only` is set (ACP `reflection` / `/doctor` passes), serve those tools directly instead of wrapping them in `script`.
- Upgrade `daemon/acp/scripts.ts` with a compact namespace description and a `searchTools(query)` global backed by BM25 search (`daemon/mcp/search.ts`), surfacing `down` / `signin` MCP server notes dynamically inside `searchTools`.
- Update `daemon/acp/prompt.ts` to describe the `mcp__loki__script` workflow.

## Verification
- `bun run format:check`
- `bun run lint`
- `bun run typecheck`
- `bun run test`
- `bun run test:node`
- `bun run build:app && bun run build:mod && bun run smoke`
