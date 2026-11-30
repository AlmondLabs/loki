# Plan: Halve the Codebase Without Losing Functionality

Reduce loki's production codebase by ~50% (~58,300 of ~116,984 lines) while preserving all user-facing functionality, dev tools (`app/src/dev/workbench.tsx`, `scripts/phone-preview.ts`), and `docs/archive/`. Wire-protocol cleanup is permitted without backwards compatibility for older paired Macs.

## Phased Roadmap

1. **Prune dead `app/src/ui/` components and exports** — Remove unreachable vendored shadcn / AI Elements files and unused exported symbols in the remaining `app/src/ui/` modules.
2. **Single-source TypeBox RPC & wire protocol cleanup** — Replace parallel manual `frame-types.ts`, `core/frames/*.ts`, `mod/frames/*.ts`, and `chat-client.ts` boilerplate with single-source TypeBox endpoint definitions and a generated typed router/client.
3. **Dissolve internal `daemon/` ↔ `mod/` boundary** — Merge built-in product features directly into `daemon/` so they access stores and engines directly, removing the `ChatBackend` / `Host` seam and keeping `~/.loki/mods` as a minimal extension loader.
4. **Replace ad-hoc JSON file stores with one SQLite state DB** — Consolidate `~/.loki/state/*.json` stores behind a typed SQLite table layer and generic LWW + tombstone sync for paired Macs.
5. **Unify Gmail/Slack/Jira sync, normalization, and proposal state machines** — Replace three parallel sync engines and duplicate provider/proposal layers with one generic sync engine, canonical thread/message normalization at ingest, and one proposal state machine.
6. **Deduplicate HTTP/WS servers, OAuth, and background runners** — Share one HTTP/WS router between loopback and LAN listeners, unify OAuth2 clients, and extract a shared background/child-turn runner.
7. **Flatten timeline pipeline & client cache (`core/attention/`)** — Emit canonical timeline rows from the daemon and replace multi-stage transcript transforms and hand-rolled client cache/reconciliation with one reactive store.
8. **Unify Desktop/Phone UI + collapse legacy CSS into Tailwind** — Replace the parallel `app/src/phone/` UI and legacy `app/src/chat/` duplicates with one responsive `item/` + shadcn/Tailwind app and a thin mobile navigation/deck shell.

## Verification

Every phase is verified on branch `refactor/halve-codebase` with `bun run verify` (`format:check`, `lint`, `typecheck`, `test`, `test:node`, `build:app`, `build:mod`, `smoke`) and committed as an atomic checkpoint.
