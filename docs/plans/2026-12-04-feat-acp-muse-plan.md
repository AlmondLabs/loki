# Add Built-in ACP Support for Muse CLI (`muse acp`)

Date: 2026-12-04

## Goals

1. Add Muse CLI (`muse acp`) as a built-in ACP engine (`id: "muse"`, `name: "Muse Code"`, `command: "muse"`, `args: ["acp"]`, `login: "muse login"`).
2. Map Muse's ACP permission modes (`allowAll`, `promptUnmatched`, `onRequest`, `denyUnmatched`) in `core/chat-links.ts` and mark `allowAll` as an open-door mode in `ModeChip`.

## Scope

- **Built-in Engine (`daemon/acp/agents.ts`)**: Export `MUSE` without `auth_method` (signed-in users open sessions without calling `authenticate`, while `muse-login` would launch a browser device flow if forced) and add it to `BUILT_IN_AGENTS`.
- **Modes & Search (`core/chat-links.ts`, `app/src/chat/permission-mode.tsx`, `app/src/settings/pages.ts`)**: Map Muse's four ACP modes to loki's permission levels (`allowAll` -> `unrestricted`, `promptUnmatched`/`onRequest` -> `standard`, `denyUnmatched` -> `strict`), warn on `allowAll` in `isOpenDoor`, and include Muse/Cursor/Antigravity in `PAGE_WORDS.engines`.
- **Docs & Tests (`docs/manual.md`, `docs/architecture.md`, `test/acp-chats.test.ts`, `test/chat-links.test.ts`, `test/acp-engine-view.test.ts`)**: Document Muse Code alongside Claude Code, Cursor, and Antigravity, and verify agent registration, handle parsing, and mode mapping.
