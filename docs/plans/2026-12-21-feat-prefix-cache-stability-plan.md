# Prefix-Cache Stability and Hit-Rate Telemetry

Date: 2026-12-21

## Goals

1. Keep the system prompt prefix byte-for-byte stable for the life of each chat window (until `/clear`, compaction, or an engine switch) so both mid-conversation-capable models and models that collapse `pi.system` patches into the leading system prompt avoid mid-chat prefix-cache busts.
2. Remove live connection status (`connected` / `disconnected (...)`) from `<accounts>` so transient OAuth or network hiccups never mutate the prompt prefix.
3. Deliver genuine mid-chat updates to frozen sections (`policies`, `memory`, `goals`, `skills`, `project`) as compact `<system-reminder>` deltas on the next user turn instead of rewriting full sections.
4. Keep the default 5-minute `cacheRetention` (`"short"`) for now so we measure baseline cache hit rate first before changing TTL policy.
5. Surface prompt cache hit rate % across Desktop and Phone Usage pages (overall and per origin / agent / model) from the raw token counts already recorded in `UsageRow`.

## Architecture

### Per-Window Section Freeze (`daemon/prompt-freeze.ts`)
- `hasBaselinePrompt(shown)` and `frozenSectionBody(key, shown)` inspect `pi-durable`'s `PromptInput.shown`. Once a chat has a baseline prompt, `memory`, `goals`, `skills`, `project`, and `policies` return their exact previously rendered bodies so `planSystemEntry()` emits zero `pi.system` patches.
- `daemon/read-only-gate.ts` freezes `memory` the same way for short-lived read-only workers.
- Because `pi-durable` writes a fresh baseline after a `pi.compaction` entry even if an older `pi.system` entry remains in `keptEntries`, `PromptDeltaTracker` also tracks explicit `pendingRefresh` flags per chat and section (`markNeedsBaseline` / `consumeRefresh`).
  - `chats.onEntry` triggers `markNeedsBaseline` on `compaction`.
  - `LokiEngine` triggers `markNeedsBaseline` on `/clear` and engine switches that call `chat.reset()`.
  - Both clear `PolicyTracker`'s chat state so fresh baselines re-evaluate situational policies cleanly.

### Compact `<system-reminder>` Deltas (`PromptDeltaTracker`)
- On baseline render (and lazily if a chat resumes after daemon restart), `PromptDeltaTracker` records lightweight fingerprints:
  - `memory`: `displayPath -> mtimeMs:size` across agent memory (excluding `.git` and `skills/`) and `shared/` (excluding `.git`).
  - `goals`: deterministic JSON of active goals' mutable fields plus suggested count (no wall-clock `now`, `goalHealth()`, or `weeklyHabitProgress()` so midnight/staleness drift never triggers spurious deltas).
  - `skills`: `name -> own|global:mtimeMs:size` via `skillsOf()`.
  - `project`: `AGENTS.md` / `CLAUDE.md` path and `mtimeMs:size` for `cwd`.
  - `policies`: `revision` and `id -> directive` map for active policies shown in the chat.
- Before submitting a user message (`LokiEngine.submit`, `deliver`, `command("remember")`), `takeReminder()` diffs current state against the recorded snapshot, updates the snapshot in place so every change is reported once, and returns a compact `<system-reminder>` (newly active/updated policy directives, retired policy IDs, up to 5 changed memory/skill names, a one-line goals notice, or changed/removed project instructions path). Skips reminders when an engine switch just reset context.

### Static `<accounts>` Section
- `mod/account-ops/script-tools.ts` lists `- <account_id>: <label>` without live connection state; connection errors surface when a script calls an account tool.

### Cache Hit-Rate Telemetry (`core/usage.ts`, Desktop & Phone Usage)
- Prompt cache hit rate is `cache_read / (input + cache_read + cache_write)` (`null` when prompt tokens equal 0).
- Export `cacheHitRate()` in `core/usage.ts` and attach `cache_hit_rate: number | null` to `UsageSummary` and every `UsageLine` (`by_origin`, `by_agent`, `by_model`).
- Export `hitRateText()` in `app/src/shared/usage-words.ts` (`"—"` for `null`, otherwise `shareText()`).
- Display overall hit rate and per-row hit rates in `app/src/settings/usage.tsx` and `app/src/phone/usage.tsx`.

## Files Touched
- `daemon/prompt-freeze.ts` (new)
- `daemon/memory.ts`, `daemon/goals.ts`, `daemon/skills.ts`, `daemon/policies.ts`, `daemon/read-only-gate.ts`
- `daemon/extensions.ts`, `daemon/loki-engine.ts`, `daemon/chat-backend.ts`, `daemon/main.ts`
- `mod/account-ops/script-tools.ts`
- `core/usage.ts`, `app/src/shared/usage-words.ts`, `app/src/settings/usage.tsx`, `app/src/phone/usage.tsx`
- `docs/manual.md`, `docs/architecture.md`
- `test/prompt-freeze.test.ts` (new), `test/usage-summary.test.ts`, `test/account-script-tools.test.ts`

## Verification
- `bun fmt --no-script --check`
- `bun check --no-script -p tsconfig.json`
- `node --experimental-strip-types scripts/lint.ts`
- `bun x vitest run --reporter=dot`
- `node --experimental-strip-types --disable-warning=ExperimentalWarning --test test-node/*.node-test.ts`
- `bun run build:app && bun run build:mod`
- `node --experimental-strip-types scripts/smoke.ts`
