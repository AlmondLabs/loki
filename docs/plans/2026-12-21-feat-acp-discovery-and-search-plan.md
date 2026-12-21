# ACP CLI Discovery, Probe Refresh, and Search Labels

Date: 2026-12-21

## Goals

1. Ensure packaged GUI builds pass standard user and Homebrew CLI directories (including `~/.opencode/bin`) to the daemon so built-in ACP CLIs are found even when they live outside Node's directory.
2. Probe ACP agents that support `session/close` during **Preferences › Engines → Try** so models, modes, and commands cache immediately, and push `models_changed` so desktop and phone model pickers refresh automatically.
3. Show the harness name on ACP model rows inside `⌘K` global search so identically named models across harnesses can be told apart.

## Scope

- **GUI `PATH` Discovery (`desktop/node-search.ts`, `desktop/daemon.ts`)**: Add optional `isDir` to `NodeHost`, export `cliBinDirs(h)` combining `binDirs(h)` with `~/.opencode/bin` (and `~/.local/bin` on Windows) filtered to existing directories, extend `daemonEnv()` with a deduplicated `back` list (case-insensitive on Windows), and forward `extraPath: () => cliBinDirs(nodeHost())` from `machineDaemon()`.
- **Probe on Try & Live Model Refresh (`core/frames/types.ts`, `core/frames/misc.ts`, `daemon/acp/catalog.ts`, `daemon/acp/chats.ts`, `daemon/chat-backend.ts`, `mod/frames/chat.ts`, `mod/index.ts`, `app/src/workspace/workspace-pushes.ts`, `app/src/workspace/use-workspace.ts`, `app/src/shell/use-model-list.ts`, `app/src/shell/shell.tsx`, `app/src/phone/phone.tsx`, `app/src/settings/engines.tsx`, `app/src/settings/settings.tsx`)**:
  - Add `models_changed` push frame emitted on ACP catalog changes (`offer()` / `edit()`) and provider connect/disconnect/sign-in completion.
  - When `checkEngine(id)` probes an agent without `auth_method` that advertises `sessionCapabilities.close`, open a short-lived probe session (`probeWaitMs`, default 10s), cache offered models/modes/commands via `rememberOffered()`, mark the engine `ready`, and close the session; detect signed-out errors and fall back to `started` on non-auth errors or timeouts.
  - Track `modelsVersion` in `DeskSocketState`, bump it on `models_changed`, trigger `useModelList` background reload on `version` or `forget()` changes once initially loaded, and wire `onModelsChanged` into **Preferences › Engines**.
- **`⌘K` Search Harness Labels (`app/src/shell/search-sheet.tsx`)**: Add `withHarnessLine()` in `matchModels()` so ACP rows in `⌘K`'s flat **Models** group display their harness name (e.g. `OpenCode` or `OpenCode · ...`) without duplicating it when already present, leaving `loki` provider lines and `⌘M` unchanged.
- **Docs (`docs/manual.md`)**: Update **Preferences › Engines** to list all five built-in engines and document that **try** caches models and modes when supported.
