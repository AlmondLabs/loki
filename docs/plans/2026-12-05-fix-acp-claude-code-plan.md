# Fix ACP Implementations and Claude Code Support

Date: 2026-12-05

## Goals

1. Fix session resume, permission mode mapping, lifecycle, cancellation, abort propagation, streaming persistence, and permission UX gaps across loki's ACP subsystem, especially for Claude Code (`claude-agent-acp`).
2. Bump the pinned Claude Code ACP adapter to `0.114.0` and harden subprocess and loopback MCP handling.

## Scope

- **Permission Modes (`core/chat-links.ts`, `app/src/chat/permission-mode.tsx`)**: Map Claude Code's `dontAsk` mode to `"strict"` instead of `"unrestricted"` (and remove it from `isOpenDoor` and `unrestricted` preferences) so auto-deny semantics never silently escalate.
- **Adapter & Subprocess (`daemon/acp/agents.ts`, `daemon/acp/process.ts`)**: Bump `CLAUDE_ADAPTER_VERSION` to `"0.114.0"`, strip `CLAUDECODE` from inherited child env, replace `shell: true` on Windows `.cmd`/`.bat` with `ComSpec` + `quoteWinCmd`, kill un-exited children when `connection.closed` fires, and track per-turn stderr cursors (`stderrCursor()` / `failure(err, sinceCursor)`).
- **HTTP MCP Abort Propagation (`daemon/mcp/proxy.ts`)**: Wire client connection `close` on `LoopbackMcpHttp` requests to `AbortController` passed into `new Request(..., { signal })` so cancelled MCP calls abort pending approvals.
- **Stream & Persistence (`daemon/acp/stream.ts`)**: Gate `config_option_update` / `current_mode_update` side effects during initial session configuration (`live.configuring`), keep `live.modes` and `configOptions` synced, persist model/effort updates to the store, calibrate baseline `usage_update` cost outside turns, flush completed parallel tool calls in insertion order, surface zero-arg `in_progress` calls live, and persist thought-only turns.
- **Session Lifecycle & Engine (`daemon/acp/chats.ts`, `daemon/acp/engine.ts`)**: Forward `opening` (`systemPrompt`, `_meta.claudeCode.options.allowedTools`) to `resumeSession`, register `live` during `resumeSession` so elicitation never deadlocks, clean up failed `loadSession`/`resumeSession` entries in `bySession`, close `runPass` sessions and force `permissionMode: "default"` + `"standard"` floor on open-door defaults, enforce fail-closed permission modes on resumed sessions, avoid clobbering concurrent `setMode` or cached catalog models/modes, handle `STOP_WAIT_MS` (10s) and `-32800` cancellations cleanly, defer mid-turn `setModel`, allow `folder()` on warmed unstarted chats, and preserve `preamble` after restarts before the first user turn.
- **Permission UX & Scripts (`core/attention/model.ts`, `core/frames/chat.ts`, `daemon/approvals.ts`, `daemon/chat-backend.ts`, `app/src/item/proposal.tsx`, `daemon/acp/scripts.ts`, `daemon/acp/loki-tools.ts`)**: Forward denial messages (`_meta.claudeCode.denyMessage`), surface multi-option ACP permission choices (`option_id`) such as `ExitPlanMode`, and evaluate ACP `script` approvals against the chat's effective permission mode.
- **Settings & Docs (`app/src/settings/engines.tsx`, `app/src/settings/reflection.tsx`, `docs/manual.md`)**: Update outdated copy for model switching, fallback ACP engines, and the 10-second stop wait.
