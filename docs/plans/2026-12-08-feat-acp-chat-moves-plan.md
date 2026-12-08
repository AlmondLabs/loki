# Support Direct Paired-Mac Moves for ACP Chats

Date: 2026-12-08

## Goals

1. Allow idle chats running on ACP engines to move directly between paired Macs via both manual **Move to \<Mac\>** and automatic agent-home handovers.
2. Preserve ACP engine selection (`kind: "acp"`, `agent`, `model`, `effort`), permission mode, folder, labels, schedules, cursors, and thread history across moves while stripping host-local `session_id` and `cost_so_far`.
3. Clean up source ACP sessions on move, safely fall back to `homeDir` when the source folder is absent on the destination Mac, and give the fresh ACP session a one-shot handoff note pointing to prior rows via `history_search` and `history_read`.

## Scope

- **Move Export & Import (`daemon/chat-move.ts`)**: Carry `MovedChat.info.engine` sanitized through `portableEngine` (`session_id: null`, no `cost_so_far`), and remove the ACP export refusal.
- **Move Orchestration (`daemon/chat-backend.ts`, `daemon/acp/chats.ts`)**: Include ACP chats in `moveCandidates`, flush staged `pending_switch` entries (preserving `mode_level` when `mode` is unset) in `AcpChats.flushPendingSwitch` before export, and close/forget ACP sessions on `finishMove` and `importChat`.
- **Moved ACP Turn-1 Handling (`daemon/acp/chats.ts`)**: Fall back to `this.deps.homeDir` in `session()` when `settings.cwd` does not exist on the destination Mac, and extend `movedNote()` with the fallback folder note and one-shot `history_search` / `history_read` (or no-HTTP-MCP) fresh-session handoff.
- **Docs & Tests (`docs/manual.md`, `docs/architecture.md`, `test/chat-move.test.ts`, `test/acp-chats.test.ts`)**: Document direct ACP chat moves and cover export/import, `moveCandidates`, `flushPendingSwitch`, `finishMove`, missing-folder fallback, and one-shot `movedNote` history handoff.
