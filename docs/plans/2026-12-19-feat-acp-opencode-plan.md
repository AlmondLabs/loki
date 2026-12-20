# Add Built-in ACP Support for OpenCode (`opencode acp`)

Date: 2026-12-19

## Goals

1. Add OpenCode CLI (`opencode acp`) as a built-in ACP engine (`id: "opencode"`, `name: "OpenCode"`, `command: "opencode"`, `args: ["acp"]`, `login: "opencode auth login"`).
2. Normalize OpenCode's unprefixed `<server>_<tool>` MCP names behind `OPENCODE_ADAPTER` in `daemon/acp/adapter.ts` so loki's permission policies, read-only auto-allows, `NEVER_ALWAYS_TOOLS`, and tool-step labels work cleanly.
3. Support OpenCode's `SessionModelState` (`models` / `session/set_model`) as a fallback alongside `configOptions` for model listing and switching.
4. Map OpenCode's `build` mode conservatively to `"acceptEdits"` (and ensure background passes step down from modes looser than `"standard"` to `"plan"`), and recognize OpenCode's built-in tool names and argument shapes.

## Scope

- **Built-in Engine (`daemon/acp/agents.ts`)**: Export `OPENCODE` without `auth_method` (OpenCode authenticates from `opencode auth login`, `opencode.json`, or provider env vars without forcing `authenticate`) and add it to `BUILT_IN_AGENTS`.
- **Adapter (`daemon/acp/adapter.ts`)**: Add `OPENCODE_ADAPTER` with strict-spec capabilities, `normalizeOpenCodeMcpToolName` for `<server>_<tool>` / sanitized server prefixes (leaving OpenCode built-ins untouched), and single-word built-in title preservation so prose `tool_call_update` titles do not erase tool identity.
- **Model State Fallback (`daemon/acp/process.ts`, `daemon/acp/stream.ts`, `daemon/acp/chats.ts`)**: Add `AcpProcess.setModel`, store `live.models`, read `availableModels` / `currentModelId` when `configOptions` lacks a model option, and switch models via `session/set_model`.
- **Modes & Pass Safety (`core/chat-links.ts`, `daemon/acp/chats.ts`)**: Map `build` to `"acceptEdits"` (not `"unrestricted"`, because OpenCode's `build` still asks for `external_directory`, `doom_loop`, and user `opencode.json` ask rules) and tighten `runPass`'s mode check to `looserThan(passCurrent, "standard")` so passes step down from `build` to `plan`.
- **Tool Metadata (`core/harness.ts`, `app/src/shared/tool-steps.ts`)**: Add `filePath` to `ARG_KEYS`/`PATH_KEYS`, `skill: ["name"]` to `TITLED_BY`, `question` to `QUESTION_TOOLS`, `todowrite` to `PLAN_TOOLS`, and OpenCode built-in tools (including `execute` for OpenCode 2.5.1's code-mode tool) to `CATALOGUE`.
- **Large ACP Model Catalogs (`app/src/chat/model-picker.tsx`)**: Fold ACP harnesses with more than 12 models (`ACP_FLAT_MAX = 12`, e.g., OpenCode 2.5.1's 419 models) into the compact list + **More models** search view with provider headings (`providerHeading()`), while keeping smaller ACP harnesses flat.
- **Settings & Docs (`app/src/settings/pages.ts`, `app/src/settings/reflection.tsx`, `docs/manual.md`, `docs/architecture.md`, `docs/SECURITY.md`)**: Include OpenCode in Settings search words, reflection help text, manual, architecture, and security documentation.
- **Tests (`test/fixtures/fake-acp.mjs`, `test/acp-adapter.test.ts`, `test/acp-chats.test.ts`, `test/chat-links.test.ts`, `test/tool-steps.test.ts`, `test/acp-engine-view.test.ts`, `test/composer.test.ts`)**: Cover adapter normalization, `execute` code-mode tool mapping, mode mapping, tool-step formatting, `loki_*` auto-allow / `loki_script` refusal of `Always Allow`, pass step-down, `todowrite` title preservation, `SessionModelState` fallback, and large ACP model catalog folding.
