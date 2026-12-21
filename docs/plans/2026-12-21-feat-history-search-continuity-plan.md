# History Search & Continuity Improvements

Date: 2026-12-21

## Problem

`history_search` and `history_read` had silent blind spots that broke continuity across compactions, `/clear` resets, harness switches, and archived chats:

- Pasted/dropped screenshots lost their filenames on send, `[image]` markers were stripped from `row.text`, and `history_tools` ignored `row.images` and `row.files`.
- Tool-result image blocks, event `detail` / `command` / `subagent_chat` fields, and full failed tool output (beyond the 1-line `error`) were omitted.
- Long tool outputs past `TOOL_TEXT_MAX` (4,000 chars) could not be read back from SQLite.
- `history_search` required a contiguous exact substring, capped at 10 hits with no pagination or filters, and searched only one chat at a time (while `chat_list` hid archived chats).
- `/clear` (`pi.reset`) did not activate the `historyExtension` prompt reminder when prior rows existed.

## Decisions

1. **Images & attachments + per-agent read-only image gate**: Surface `[image: <name> (<path>)]` / `[image: <path>]` (for user and tool-result images) and `[file: <name> (<path>)]` in `history_search` / `history_read` and structured output. Preserve filenames on future dropped/picked images using `<loki-image index="…" name="…"/>` tags in user text (keeping provider image blocks unchanged and stripping the tag from UI bubbles). Allow read-only subagents to `read` `~/.loki/chat-images/<hash>.<ext>` only when the symlink-resolved file belongs to the calling agent's own chats (`ChatProjection.ownsChatImage`).
2. **Event details, failed tool output, and uncapped reads**: Include event `detail`, `command`, and `subagent_chat`, full `output` alongside `error` on failed tool calls, and tool-result images. Keep `ChatProjection` capped at 4,000 chars in RAM for fast search, and add `full: true` + `char_offset` on `history_read` for on-demand uncapped SQLite reads (32,000-char budget).
3. **Multi-word queries, filters, and pagination**: Support all-words AND matching (any order, case-insensitive, `"quoted phrases"`), optional `query` when filters are provided (`role`, `has_images`, `has_files`, `after`, `before`), and `limit` (1–50, default 10) / `offset` pagination.
4. **Cross-chat & archived discovery**: Add `all_chats: true` to `history_search` (searching all non-hidden open and archived chats of the calling agent newest-first, returning `conversation_id`, `chat_title`, and `archived`). Add `include_archived?: boolean` (default `false`) to `chat_list` while keeping `suggestion_create` and `chat_message` open-chat-only.
5. **`/clear` prompt continuity**: Track `pi.reset` boundaries in `ChatProjection.hasReset` so `historyExtension` shows the `"outside your active context"` reminder after `/clear` whenever earlier rows exist.

## Verification

- Unit and integration tests in `test/history-tools.test.ts`, `test/harness.test.ts`, `test/thread-model.test.ts`, `test/approvals.test.ts`, `test/tools.test.ts`, and `test/scripts-prompt.test.ts`.
- Full CI check: `bun run format:check && bun run lint && bun run typecheck && bun run test && bun run test:node && bun run build:app && bun run build:mod && bun run smoke`.
