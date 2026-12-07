# Permission Mode Switching Across Harnesses & Mid-Turn

Date: 2026-12-07

## Problem
1. **Mid-turn ACP `setMode` blocks or drops changes**: Unlike `setModel` (which defers during an active turn), [`AcpChats.setMode`](../../daemon/acp/chats.ts) immediately awaits `applyMode` while `session/prompt` is in flight, timing out after 15s (or blocking the per-chat queue) if an adapter queues/blocks `session/set_mode`, or dropping the change if it rejects while busy.
2. **Permission mode edge cases across harnesses**:
   - Unstarted `unrestricted` chats touching a cold ACP agent collapse to `strict` (`UNKNOWN_CAP`) when `info.mode` is `null`.
   - `AcpChats.session()` mid-open mode reconciliation (`afterInfo.mode`) swallows `applyMode` errors and skips fail-closed verification.
   - `applyMode` silently succeeds on unknown modes and overwrites `live.modes.currentModeId` blindly on `config_option_update`.
   - `switchStarted` does not reject unsafe warm ACP targets upfront.
   - `LokiEngine.open(c, mode)` / `chat_open` does not push/broadcast mode changes; `chat_meta`, `workspace-conversation`, and `ChatStore.setMode` can leak stale modes or overwrite server-returned state; `scriptMode` ignores `pending_switch.mode_level`; mode toast prints raw ACP IDs.

## Plan
1. Implement **Option B** mid-turn ACP `setMode` (`pendingModeSync` + short `MODE_WAIT_MS` timeout with fallback to turn-end flush and stale-update guard), validate mode IDs, and extract `enforceMode` in `session()` so mid-open updates also fail closed.
2. Fix `switchUnstarted` (`DEFAULT_MODE` for unset `unrestricted` ACP transitions), `switchStarted` upfront safe-mode check, `LokiEngine` push + `chat_changed` broadcast on `chat_open`, and `scriptMode` `pending_switch.mode_level` check.
3. Clean up client mode state sync (`ChatStore.setMode`, `workspace-pushes` `withMode`, `deskConversation`, and human-readable mode names in `Shell` toasts).
4. Update `docs/manual.md` and add regression tests in `test/acp-chats.test.ts`, `test/chat-backend.test.ts`, and unit tests.
