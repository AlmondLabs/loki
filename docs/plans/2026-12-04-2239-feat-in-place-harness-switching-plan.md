---
title: In-Place Chat Harness Switching - Plan
type: feat
date: 2026-12-04
topic: in-place-harness-switching
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
---

# In-Place Chat Harness Switching - Plan

## Goal Capsule

- **Objective:** Users rotating provider subscriptions can continue any started chat on another harness (loki's own engine or any configured ACP agent) without restarting from scratch or losing thread history, Flow state, or agent configuration.
- **Means:** In-place engine switching on the existing chat with deferred commit-on-send, conservative permission mapping, and minimal history-tool handoff (KTD1, KTD2, KTD3).
- **Authority hierarchy:** Product Contract requirements (`R1`–`R12`) govern user-facing behavior; Planning Contract decisions (`KTD1`–`KTD6`) govern implementation mechanisms within those constraints; Implementation Units (`U1`–`U6`) execute without overriding either.
- **Execution profile:** Standard multi-layer TypeScript change across `core/`, `daemon/`, `mod/`, `app/`, `test/`, and `docs/` following `docs/style.md`.
- **Stop conditions:** Stop and escalate if `pi-durable` cannot round-trip `pi.reset` entries across `exportChat` / `importChat`, or if a verified requirement conflicts with live provider or ACP SDK behavior.
- **Completion owner:** `ce-work` implements `U1`–`U6` and verifies the Verification Contract and Definition of Done locally; commits and PR creation happen only when requested.

---

## Product Contract

### Summary

Unlock instant, in-place harness switching for any idle started chat across loki's engine and its ACP agents on desktop and paired phone. Switching stages a live inline divider and pending handoff immediately, commits the fresh session and permanent divider on the first post-switch turn, and hands off a minimal one-shot notice pointing the new harness to the full thread via loki's history tools.

### Problem Frame

People using loki frequently hold subscriptions across multiple providers and harnesses — such as Claude Code, Codex, Muse, Antigravity, Cursor, and loki's direct provider models — and want to rotate between them as rate limits, quotas, or task needs shift. Today, loki locks a chat to its initial harness after the first message, forcing users to abandon the active thread and start a new chat whenever they want another provider.

That lock is most painful on long-running work chats and on each agent's permanent main chat, which cannot be archived or replaced and stays permanently bound to whichever harness sent its very first message. Starting a new chat fragments Flow triage, labels, purpose lines, schedules, chat links, and conversation history even though loki already stores every turn from every harness in one unified thread.

### Key Decisions

- **In-place switching over forking.** Keeps one continuous chat, Flow item, and thread history rather than splitting work across linked chats. (session-settled: user-directed — chosen over forking into a new linked chat: preserves the existing conversation, Flow item, and history in one thread) Governs R1, R2, R10.
- **Minimal handoff via history tools.** Avoids injecting compaction summaries that may be stale or running extra LLM summarization calls when rotating off a rate-limited harness. (session-settled: user-directed — chosen over deterministic compaction-summary digest, LLM-summarized handoff, and hybrid handoff: avoids confusing the next model with outdated summaries after things changed) Governs R4, R5, R6.
- **Fresh session on every cross-harness switch.** Every switch across harnesses starts a clean model context instead of resuming stale ACP sessions on return or replaying raw ACP entries into loki's engine. (session-settled: user-approved — chosen over resuming an earlier ACP session when returning A -> B -> A: stays uniform and avoids stale-session or cross-provider replay failures) Governs R3, R5.
- **Instant switch with quiet thread divider.** Keeps subscription rotation low-friction while making harness boundaries transparent in the thread, matching Mac chat moves. (session-settled: user-approved — chosen over a confirmation dialog or silent switch: gives immediate feedback without modal friction) Governs R7, R8.
- **Require idle before switching.** Prevents half-written tool calls and orphaned approvals by disallowing harness changes while a turn or prompt is active. (session-settled: user-approved — chosen over auto-aborting active turns: avoids interrupting in-flight work unexpectedly) Governs R9.
- **Conservative permission-mode mapping.** Preserves user safety expectations across harnesses with different mode vocabularies by never silently loosening permissions. Governs R11.

### Requirements

**Switching and chat lifecycle**

- R1. Any idle started regular chat can switch in place between loki's engine and any configured ACP agent, or between two ACP agents, while preserving its chat ID, full thread history, Flow state, labels, purpose, suggestions, chat links, advisor chat, schedules, working folder, and agent memory.
- R2. Each agent's main chat supports in-place harness switching like a regular chat; switching a main chat to a loki model updates the agent's stored default loki model, while switching it to an ACP agent leaves that loki fallback model intact and still updates the agent's usual model for new chats.
- R3. Every cross-harness switch closes the previous engine session if one is active and starts a fresh model context on the target harness, including when returning to a harness used earlier in the same chat; changing models within the same harness continues keeping the existing session and context intact.

**Context handoff and history access**

- R4. On the first message sent after a cross-harness switch, loki delivers a one-shot minimal switch notice identifying the previous harness and the stored prior row range available through `history_search` and `history_read`, without injecting prior compaction summaries or running an LLM summarization call.
- R5. When switching from an ACP agent to loki's engine, loki resets its active model context so raw ACP tool calls and unsigned thinking blocks are never replayed to the next provider, keeps all prior rows visible and searchable via history tools, and ensures its history-tool prompt guidance is active even without prior compaction.
- R6. When switching to a custom ACP harness that cannot attach loki's HTTP MCP tools, the switch still succeeds and surfaces an honest notice in the thread and handoff stating that earlier turns are not tool-searchable by that harness.

**Thread visibility and picker experience**

- R7. Switching harnesses displays a quiet, UI-only inline divider in the thread naming the previous and target harnesses (excluded from model input, styled like a Mac chat move) and updates the chat's active engine, available permission modes, and slash commands across desktop and paired phone.
- R8. Consecutive harness switches made before sending a message coalesce into one switch from the last active harness to the final target harness, and switching back to the last active harness before sending cancels the pending switch without leaving a divider.
- R9. While a chat is running a turn or waiting on a pending approval or question, switching to another harness is disabled in the picker and rejected by the daemon with a plain message telling the user to stop the turn or answer the prompt first.

**Compatibility, safety, and portability**

- R10. Per-model token and cost usage continues attributing each turn to the harness and model that produced it on the same chat, and background passes (Reflection, Learn, Doctor) continue reading the unified thread across switches without losing their cursors.
- R11. Switching harnesses maps the chat's current permission level to the closest equivalent mode offered by the target harness without silently loosening permissions, falling back to a safe non-escalating default when no exact match exists.
- R12. Moving a chat between paired Macs remains unavailable while the chat runs on an ACP harness and becomes available again once switched back to loki's engine.

### Key Flows

```mermaid
flowchart TB
  A["User opens model picker in started chat"] --> B{"Chat idle?"}
  B -->|No| C["Other harness tabs disabled; daemon rejects cross-harness switch"]
  B -->|Yes| D["User picks model on target harness"]
  D --> E{"Same harness?"}
  E -->|Yes| F["Switch model in place; keep active session and context"]
  E -->|No| G["Stage pending switch; map permission mode safely; push live preview divider"]
  G --> H{"Switched again before sending?"}
  H -->|Back to origin| I["Cancel pending switch; restore origin session; remove pending divider"]
  H -->|To another harness| G
  H -->|First post-switch turn| J["Close old session; commit branch divider; reset loki or open fresh ACP; deliver one-shot handoff"]
  J --> K["Target harness answers and calls history_search / history_read if needed"]
```

- F1. Switch harness mid-chat while idle
  - **Trigger:** User selects a model belonging to a different harness in a started, idle chat on desktop or paired phone.
  - **Steps:** Daemon verifies the chat is idle, updates the chat's active engine and mapped permission mode, stages the pending switch state, and pushes the live pending divider and engine view. On the first post-switch message or delivery, daemon closes the previous session, commits the permanent divider, opens a fresh session on the new harness, and delivers the one-shot minimal switch notice with stored row bounds.
  - **Outcome:** The conversation continues in the same chat on the new harness, with full prior history preserved in the thread and discoverable through history tools.
  - **Covered by:** R1, R3, R4, R6, R7, R10, R11.

- F2. Switch back to loki's engine (ACP to loki)
  - **Trigger:** User selects a loki model in a started, idle chat currently running on an ACP agent.
  - **Steps:** Daemon maps the ACP permission mode conservatively into loki's permission scale, clears the ACP engine assignment, stages the pending switch, and pushes the updated view. On the first post-switch turn (or before a paired-Mac export), daemon closes the prior ACP session, resets loki's active model context and MCP tool filter without removing stored entries, commits the branch divider, enables history-tool prompt guidance, and delivers the one-shot switch notice.
  - **Outcome:** Loki answers the next turn from a clean provider request without replaying raw ACP entries, can read earlier rows via history tools, and the chat becomes eligible for paired-Mac moves again.
  - **Covered by:** R1, R2, R3, R5, R11, R12.

- F3. Re-pick harnesses before sending a message
  - **Trigger:** User switches from harness A to harness B and then picks harness C (or returns to harness A) before sending any message on B.
  - **Steps:** Daemon updates or clears the mutable pending switch state and pushes the updated or cleared pending divider without appending throwaway entries to SQLite.
  - **Outcome:** Switching A -> B -> C produces a single A -> C transition and divider; switching A -> B -> A cancels cleanly, restores A's session, and leaves no divider or handoff notice.
  - **Covered by:** R8.

- F4. Attempt harness switch while busy
  - **Trigger:** User opens the model picker or sends a cross-harness model change while a turn is running or an approval or question is pending.
  - **Steps:** The UI shows other harnesses disabled with an idle-required reason; if a request reaches the daemon anyway, the daemon rejects it with a plain error.
  - **Outcome:** Active turns and pending prompts are undisturbed; same-harness controls behave normally.
  - **Covered by:** R9.

### Acceptance Examples

- AE1. **Covers R1, R3, R4, R7.**
  - **Given:** A started, idle chat on Claude Code with 12 prior thread rows, labels, a purpose line, and a working folder.
  - **When:** The user picks a Muse model and sends "Continue with step 2".
  - **Then:** A quiet inline divider noting the switch from Claude Code to Muse appears in the thread, Muse opens a fresh session in the same working folder, Muse receives a one-shot minimal handoff naming Claude Code and rows `#0`–`#11` (with no compaction summary), all 12 prior rows remain visible and searchable via `history_search` and `history_read`, and the chat retains its ID, labels, purpose, and Flow state.

- AE2. **Covers R3, R4.**
  - **Given:** A chat that started on Claude Code, switched to Muse for several turns, and is now idle.
  - **When:** The user switches back to Claude Code and sends a message.
  - **Then:** Loki opens a brand-new Claude Code session rather than resuming the pre-Muse session, and delivers a one-shot minimal handoff pointing to the full updated row range including the Muse turns.

- AE3. **Covers R5, R12.**
  - **Given:** An idle chat that ran on Antigravity with tool calls, thinking blocks, and no loki compaction entry.
  - **When:** The user switches to a loki provider model and sends a follow-up message.
  - **Then:** Loki sends a clean provider request containing no raw Antigravity tool calls or unsigned thinking blocks, includes history-tool guidance in its prompt so the model knows it can call `history_search` and `history_read`, keeps all Antigravity rows in the visible thread, and allows the chat to be moved between paired Macs.

- AE4. **Covers R2.**
  - **Given:** An agent whose stored default loki model is `anthropic/claude-sonnet-4-5` and whose main chat has started on loki.
  - **When:** The user switches the main chat to Cursor while idle, and later switches the main chat back to `openai/gpt-5` on loki.
  - **Then:** Switching to Cursor succeeds without overwriting the agent's stored loki fallback model (while updating the agent's usual model for new chats), and switching back to `openai/gpt-5` updates the agent's stored default loki model.

- AE5. **Covers R8.**
  - **Given:** An idle started chat on Claude Code.
  - **When:** The user picks Muse, immediately picks Antigravity before sending any message, and then sends a message; in a second trial, the user picks Muse and immediately picks Claude Code before sending.
  - **Then:** The first trial shows one divider from Claude Code to Antigravity and hands off from Claude Code; the second trial leaves no switch divider, preserves Claude Code's session, and delivers no handoff notice.

- AE6. **Covers R9.**
  - **Given:** A started chat currently streaming a reply or waiting on a tool approval or `user_ask` question.
  - **When:** The user opens the model picker or sends a cross-harness `chat_model` request.
  - **Then:** Other harnesses are disabled with a plain reason explaining that the chat must be idle first, and the daemon rejects any cross-harness switch request while leaving the running turn or pending prompt intact.

- AE7. **Covers R11.**
  - **Given:** An idle started chat in `strict` permission mode on loki (or `plan` mode on Claude Code).
  - **When:** The user switches to an ACP harness offering `default` and `bypassPermissions` modes.
  - **Then:** The chat selects the non-escalating equivalent (`default` or stricter) and never silently escalates to `bypassPermissions` or `unrestricted`.

- AE8. **Covers R6.**
  - **Given:** A custom ACP agent whose capabilities do not advertise HTTP MCP support.
  - **When:** The user switches an idle started chat to that custom ACP agent and sends a message.
  - **Then:** The switch succeeds and displays an honest notice that earlier turns are not reachable via loki's history tools on that harness.

### Scope Boundaries

- Forking or branching an existing chat into a separate linked chat on another harness.
- Resuming an earlier ACP session when rotating back to a previously used harness (per R3).
- Generating LLM handoff summaries or forwarding prior compaction summaries across harness switches (per R4).
- Auto-aborting a running turn or cancelling pending approvals or questions when switching harnesses (per R9).
- Harness switching on hidden background-pass chats (Reflection, Learn, Doctor), legacy advisor chats, `read_only` chats, or helper subagent chats.
- Exposing harness switching as an agent-callable tool — considered and not built because switching crosses provider billing, CLI authentication, and permission boundaries and conflicts with the idle invariant (R9); would revisit only as a human-approved proposal card if users ask agents to recommend harness switches.
- Detaching or suppressing already-running loki background bash tasks on switch — considered and not built because tasks already report completion via `<task-notification>` through `deliver()`, which commits any pending switch cleanly; would revisit if users want automatic task cancellation on switch.
- Transferring harness-private ephemeral state across engines, including prompt caches and internal harness shells or todo lists.
- Pre-send caching of `mcpCapabilities.http` in `AcpCatalog` (`Offered.mcpHttp`) — considered and not built because `AcpChats.session()` already checks live `caps.mcpCapabilities?.http` before `proc.prompt()` and R6/AE8 surface the notice on send; would revisit only if users want a pre-send warning badge before typing.
- Moving a chat between paired Macs while it is actively running on an ACP harness (per R12).

#### Deferred to Follow-Up Work

- Routing `chat_models` to a remote paired Mac so viewing a remote Mac's chat lists that Mac's installed ACP harnesses instead of the local Mac's.

### Sources / Research

- `daemon/engine.ts` (`engineMoveRefused`) and `daemon/chat-backend.ts` (`DaemonChats.model`, `started`, `busy`, `moveCandidates`) — existing engine lock, busy detection, and main-chat model propagation.
- `core/models.ts` (`harnesses`), `app/src/chat/engine-controls.ts`, `app/src/chat/model-picker.tsx`, `app/src/chat/model-switcher.tsx`, and `app/src/phone/conversation-screen.tsx` — shared desktop and paired-phone harness tabs and locking behavior.
- `daemon/kernel/index.ts` (`ChatInfo`, `ChatEngine`, `BRANCH_KIND`, `AgentStore.appendEntries`), `daemon/chats.ts` (`ChatProjection`), `daemon/chat-events.ts` (`ChatEventConverter`), and `daemon/usage.ts` — unified per-agent SQLite entry log, branch markers, thread folding, and per-model usage tracking.
- `daemon/acp/chats.ts`, `daemon/acp/engine.ts`, `daemon/acp/catalog.ts`, `daemon/acp/stream.ts`, and `daemon/acp/prompt.ts` — ACP session lifecycle, entry persistence format, HTTP MCP capability gating, and history-tool instructions.
- `daemon/loki-engine.ts` (`movedNote`, `/clear` reset), `daemon/chat-move.ts` (`exportChat`, `<loki-moved/>`), `daemon/history-tools.ts` (`history_search`, `history_read`, `historyExtension`), `daemon/approvals.ts`, and `core/chat-links.ts` (`PERMISSION_MODES`, `lokiModeOf`) — reusable transition, reset, history-tool, and permission-mode primitives.
- `PRODUCT.md` and `glossary.md` — loki product voice and canonical terminology (`engine`, `ACP agent`, `chat`, `thread`, `ChatProjection`).

---

## Planning Contract

**Product Contract preservation:** Product Contract unchanged (F1 wording refined to align with deferred commit-on-send, brainstorm deferred questions resolved into KTD1–KTD6, and remote-Mac `chat_models` discovery recorded under `Deferred to Follow-Up Work`).

### Key Technical Decisions

- KTD1. **Stage `pending_switch` on mutable `ChatDoc` and commit teardown, divider, and reset on first post-switch turn.** Because `pi-durable`'s entry log is strictly append-only and eagerly closing `A`'s ACP session on `A -> B` causes silent amnesia if `A -> B -> A` cancels before sending, staging `{ from_agent, from_name, from_engine, from_mode, to_agent, to_name, mode_level, at, divider_committed }` on `ChatInfo` is the single mechanism that satisfies R3, R7, R8, restart survival, lossless mode cancellation, retry safety, and exact `#0`–`#(N-1)` row bounds without a competing design (no Bake-off warranted). (session-settled: user-approved — chosen over eager session close and eager `loki.branch` append at picker time: prevents `A -> B -> A` amnesia and append-only divider clutter) Governs R3, R7, R8, R12.
- KTD2. **Bidirectional conservative permission-mode mapping with cold-ACP deferral and fail-closed enforcement.** Fixes silent permission escalation in `AcpEngine.leave()` and `daemon/approvals.ts` (where `modeOf()` falls back to `"unrestricted"` for ACP strings such as `"plan"`) by translating source modes via a fail-closed `effectivePermissionMode(mode, fromAcp)` helper (reserving `DEFAULT_MODE` only for `null`/`undefined` on loki), adding a pure `acpModeFor(level, offered)` mapper in `core/chat-links.ts` (exact rank -> closest stricter -> strictest known non-open-door mode), carrying `mode_level` on `pending_switch` when a cold ACP agent's cached `modes` list is empty so `AcpChats.session()` resolves and enforces it fail-closed before `proc.prompt()` (while honoring any explicit user `info.mode` change in `offered.modes`), guarding `sendHeld` while cold modes are unresolved, and clearing stale `turn_cap` on verified-idle human switches. (session-settled: user-approved — chosen over resetting loki's default `unrestricted` mode to ACP `"default"`: preserves loki's effective mode while never loosening stricter modes) Governs R11.
- KTD3. **Harness-aware turn-1 handoff across all message entry points with persisted `switched` flag.** Runs switch commit and one-shot handoff across `submit`, `deliver`, `sendHeld`, and `/remember`, awaits `chats.ensureLoaded()` before snapshotting `#0`–`#(N-1)`, names the target script wrapper (`codemode` on loki vs. `mcp__loki__script` on ACP) with direct `history_read` tail guidance, composes alongside any `p.context` or `ChatInfo.moved` note, persists `ChatInfo.switched = true` so `historyExtension` activates without touching `compactedSince` (used by `PassRunner`), uses live `caps.mcpCapabilities?.http` inside `AcpChats.session()` as the single source of truth for R6, and clears `pending_switch` only after `proc.prompt()` or loki submission completes while tracking `divider_committed` so retries neither lose the handoff nor double-append `loki.branch`. Governs R4, R5, R6, R10.
- KTD4. **Per-chat serialization, async ACP busy hardening, and eligibility guards.** Serializes `model`, `open` (when `mode !== null`), `send`, `sendHeld`, `deliver`, `command`, `folder`, and `exportChat` on one per-chat `keyedQueue` resolving `{ c, engine }` inside the lock, tracks queued ACP runs (`pendingRuns`) inside `AcpChats.busy()`, verifies `info.engine.agent === live.agent` inside `AcpChats.run()` and all deferred-session callbacks (`update`, `saveMode`, `saveCost`, `elicit`, `setModel`, `setMode`, `state`), scopes `LokiTools` bearer tokens by `(agentId, conversationId, acpAgentId)` so revoking the origin ACP agent never disrupts the target agent, skips `AcpChats.warm()` on started-chat switches while threading `stop.signal` into `warm()`, and rejects cross-harness switches on hidden, subagent/helper, `read_only`, pass, legacy advisor, and Mac-move-blocked chats. Governs R1, R2, R9.
- KTD5. **Live cross-device state sync and busy-aware picker UX across desktop and phone.** Carries `pending_switch` in `ChatState` and `{ kind: "device" }` events for transient live divider rendering in `ThreadModel`, teaches `ChatEventConverter` to emit `loki.branch` steps, includes `summary` and `event` in `ThreadModel.pairKey()`, clears `ChatStore.envNotes` when engine changes, broadcasts `chat_changed` on `chat_model`, swaps the `started` lock for `busy` (`running || approval || question`) in `harnesses()` and `engineControls`, renders disabled harness groups with an idle-required reason in desktop `ModelSwitcher` (while filtering them out of global `⌘K` search), and adds a touch-visible caption in phone `ModelPicker`. Governs R7, R8, R9.
- KTD6. **Flush pending `ACP -> loki` switch before paired-Mac export and preserve `pi.reset` entries.** When `exportChat` exports a loki chat carrying an uncommitted `pending_switch`, flushes `chat.reset()`, `mcp.forget()`, and the `loki.branch` divider (setting `switched: true`) first, and adds `"pi.reset"` to `ImportedEntry["kind"]` and `MovedChat` switch metadata so destination Macs never replay pre-switch ACP entries. Governs R5, R12.

### High-Level Technical Design

#### Switch State Machine and Commit Lifecycle

```mermaid
stateDiagram-v2
  [*] --> ActiveA: Chat started on harness A
  ActiveA --> ActiveA: Same-harness model change (keep session)
  ActiveA --> Pending: Idle switch A -> B (stage ChatInfo.pending_switch; keep from_engine & from_mode)
  Pending --> Pending: Idle switch to C before send (update target; keep from=A)
  Pending --> ActiveA: Idle switch back to A before send (clear pending_switch; restore A & capped from_mode)
  Pending --> Committing: First send / deliver / sendHeld / remember / exportChat
  Committing --> Pending: ACP session open or prompt fails (preserve pending_switch & divider_committed for retry)
  Committing --> ActiveNew: Reset loki or open fresh ACP -> close old session & revoke old token -> append loki.branch -> clear pending_switch
```

#### Cross-Layer Component and Message Flow

```mermaid
flowchart TB
  UI["Desktop ModelSwitcher / Phone ModelPicker"] -->|chat_model| Mod["mod/frames/chat.ts (chatBlocked + chat_changed)"]
  Mod --> Backend["DaemonChats (per-chat mutex + eligibility + busy check)"]
  Backend --> ModeMap["core/chat-links.ts (effectivePermissionMode + acpModeFor)"]
  Backend --> Store["AgentStore SQLite (ChatDoc.pending_switch + engine + mode)"]
  Store --> Push["chat_event { kind: device, engine, mode, pending_switch }"]
  Push --> Client["ChatStore + ThreadModel (transient pending divider + envNotes reset)"]
  UI -->|first chat_send / deliver / remember| Backend
  Backend --> Commit["Commit: ensureLoaded -> reset loki or open newSession ACP -> close old session -> appendBranch"]
  Commit --> Handoff["One-shot minimal notice (codemode / mcp__loki__script + #0..#N-1) or R6 no-tools notice"]
```

Directional data shape for `ChatInfo` additions in `daemon/kernel/index.ts` (directional guidance, not implementation specification):

```text
ChatInfo {
  ...existing fields,
  pending_switch?: {
    from_agent: string | null      // null = loki
    from_name: string
    from_engine: ChatEngine | null // saved ACP session_id + cost_so_far for A->B->A restore
    from_mode: string | null       // exact prior mode string for lossless A->B->A restore
    to_agent: string | null
    to_name: string
    mode_level: PermissionMode | null // canonical ceiling when cold ACP offered.modes is empty
    at: string
    divider_committed?: boolean    // prevents double-appending loki.branch on post-open prompt retry
  } | null,
  switched?: boolean               // persisted signal so historyExtension fires before hydration
}
```

### System-Wide Impact

- **Storage & backward compatibility:** Adding optional `pending_switch` and `switched` fields to `ChatInfo` (`loki.chat` JSON doc) requires no SQLite schema migration and leaves existing stores readable unchanged. Adding `"pi.reset"` to `ImportedEntry["kind"]` keeps `exportChat` / `importChat` backwards-compatible with existing peers.
- **Permission & trust boundaries:** Fixing `AcpEngine.leave()` and `daemon/approvals.ts` closes an existing silent privilege-escalation bug where ACP modes like `"plan"` or `"read-only"` mapped to `"unrestricted"` on loki and helper subagents.
- **Cross-device consistency:** Broadcasting `chat_changed` on `chat_model` and including `pending_switch` in `ChatState` and `device` events keeps desktop windows, browser tabs, and paired phones aligned in real time and across reconnects.
- **Background passes & usage ledger:** Append-only `pi-durable` entries keep `PassRunner` cursors monotonic without touching `compactedSince`, and `UsageDoc.models` already keys counters by model handle (`provider/modelId` vs. `acp:<agent>/<model>`).
- **Documentation:** `docs/manual.md` and `docs/architecture.md` currently document the old post-first-message lock and must be updated in the same PR per `AGENTS.md`.

### Risks & Dependencies

| Risk | Mitigation |
|---|---|
| First post-switch ACP turn fails (signed out, CLI error, timeout) after clearing `pending_switch`, losing handoff on retry | Clear `pending_switch` only after `session()` opens and prompt/submission succeeds; if `loki.branch` already appended before a prompt failure, track committed divider state so retry does not double-append `loki.branch`. |
| Cold ACP agent has neither cached `modes` nor cached `mcpHttp` at switch time | Carry `mode_level` in `pending_switch` and resolve `acpModeFor` + `caps.mcpCapabilities?.http` inside `AcpChats.session()` before `proc.prompt()`, surfacing any R6 notice live when discovered. |
| Lazy startup hydration (`eagerEntries: false`, tail 20 entries) yields truncated `#0`–`#19` row bounds or misses prior switches | Await `chats.ensureLoaded()` before computing row count for handoff, and gate `historyExtension` on persisted `ChatInfo.switched` in addition to `compactedSince`. |
| Concurrent `chat_model`, `chat_send`, `deliver`, and `warm()` interleave and corrupt engine/session state | Route all mutating chat operations through one per-chat `keyedQueue`, track `pendingRuns` in `AcpChats.busy()`, verify `info.engine.agent === live.agent` in `AcpChats.run()`, and skip `warm()` on started-chat switches. |
| Existing unit tests assert the legacy `started` lock | Update `test/engine-rules.test.ts`, `test/acp-engine-view.test.ts`, `test/composer.test.ts`, and `test/native-menu.test.ts` to test `busy` locking and unlocked idle switching. |

### Deferred Implementation Notes

- Exact helper naming for `switchedMark`, `acpModeFor`, `appendBranch`, and the shared turn-1 switch-commit routine can be finalized during implementation to match surrounding module style.

---

## Implementation Units

### U1. Core Switch Primitives, Permission Mapping, and Client Thread State

- **Goal:** Establish shared pure types and logic across `core/` for switch markers, conservative permission-mode mapping, busy-based harness locking, transient pending dividers, and client state synchronization.
- **Requirements:** R7, R8, R9, R11; F3, F4; AE5, AE6, AE7.
- **Dependencies:** None.
- **Files:**
  - Modify: `core/chat-links.ts`, `core/harness.ts`, `core/models.ts`, `core/frames/types.ts`, `core/attention/transcript.ts`, `core/attention/model.ts`, `core/attention/thread.ts`, `core/attention/chat-client.ts`, `core/attention/chat-store.ts`
  - Test: `test/chat-links.test.ts`, `test/harness.test.ts`, `test/acp-engine-view.test.ts`, `test/thread-model.test.ts`, `test/chat-store.test.ts`
- **Approach:**
  1. In `core/chat-links.ts`, add pure reverse-mapping helper `acpModeFor(level, offered)` implementing KTD2's non-escalating ladder (exact rank with deterministic tie-breaks -> closest stricter -> strictest known non-open-door mode from `ACP_MODES`, returning `null` when only unrecognized custom modes exist for non-unrestricted levels) alongside a fail-closed `effectivePermissionMode(mode, isAcp)` helper that returns `UNKNOWN_CAP` (`"strict"`) for any unrecognized non-empty string (reserving `DEFAULT_MODE` strictly for `null`/`undefined` on loki).
  2. In `core/harness.ts`, add `switchedMark(from, to, noHistoryTools?)` producing `<loki-switched .../>`, strip it in `stripHarnessMarkup`, and parse it in `extractHarnessEvents` into a quiet separator event (`event: "switched"`, with `text` naming both harnesses so `history_read` sees both names per KTD3 and `summary` carrying any R6 no-history-tools note).
  3. In `core/models.ts`, update `harnesses(entries, chatHarness, busy)` so other harnesses lock on `busy` rather than `started` (KTD5).
  4. In `core/frames/types.ts`, `core/attention/model.ts`, `core/attention/thread.ts`, and `core/attention/chat-client.ts`, add `PendingSwitchView` (`{ from, to, at }`) to `ChatState`, `{ kind: "device" }`, and `ThreadModel` so an unsent switch renders as a live transient divider that updates on re-pick and disappears on cancel/commit (KTD1, KTD5). Anchor both the transient `pending_switch` row in `draw()` and arriving committed `event: "switched"` steps in `user()` before the earliest un-echoed optimistic user row tracked in `this.echoes` (via `shownSend()` / `insertBefore()`), and suppress the transient row while `this.history === null && this.tail.length === 0` so initial history loading is not masked.
  5. In `core/attention/thread.ts`, include `summary` and `event` in `pairKey()` so repeated switches to the same harness never mis-deduplicate during history load; in `core/attention/chat-store.ts`, clear `envNotes` for a chat when a `device` event changes its harness (KTD5).
- **Patterns to follow:** `<loki-moved/>` in `core/harness.ts`, `lokiModeOf` / `stricterMode` in `core/chat-links.ts`, `ThreadModel.draw()` in `core/attention/thread.ts`.
- **Test scenarios:**
  - `acpModeFor` exact-match and tie-break cases across Claude Code, Cursor, Muse, and Antigravity mode lists.
  - Covers AE7. `acpModeFor("strict", [{ id: "default" }, { id: "bypassPermissions" }])` selects `"default"` and never returns `"bypassPermissions"`; `effectivePermissionMode("plan", true)` returns `"strict"` rather than `"unrestricted"`.
  - `acpModeFor` on cold empty `offered: []` returns `null`, and for non-unrestricted levels returns `null` when only unrecognized custom mode IDs are offered; `effectivePermissionMode("plan", false)` fails closed to `"strict"`.
  - `switchedMark` round-trips through `stripHarnessMarkup` (stripped to empty string) and `extractHarnessEvents` (with and without `no_history_tools`).
  - `harnesses(entries, current, false)` leaves all harnesses unlocked; `harnesses(entries, current, true)` locks only non-current harnesses.
  - Covers AE5. `ThreadModel` displays a single transient pending divider when `pending_switch` is set, anchors both transient and arriving committed `event: "switched"` dividers before any un-echoed optimistic `own()` user message, updates in place on `A -> B -> C`, removes on `A -> B -> A`, and deduplicates cleanly on history load.
  - `ChatStore` clears `envNotes` when a `device` event transitions between harnesses so the next send re-attaches desk/label context.
- **Verification:** All unit tests in the modified `core/` test files pass with strict types and no lint errors.

### U2. Kernel Persistence, Branch Events, History Extension, and Paired-Mac Export

- **Goal:** Add SQLite persistence for pending and completed switches, emit `loki.branch` events live on loki watches, trigger `historyExtension` after harness switches without touching `compactedSince`, and preserve `pi.reset` boundaries across paired-Mac chat moves.
- **Requirements:** R4, R5, R7, R10, R12; F2; AE3.
- **Dependencies:** U1.
- **Files:**
  - Modify: `daemon/kernel/index.ts`, `daemon/chat-events.ts`, `daemon/history-tools.ts`, `daemon/chat-move.ts`
  - Test: `test/kernel.test.ts`, `test/chat-events.test.ts`, `test/history-tools.test.ts`, `test/chat-move.test.ts`
- **Approach:**
  1. In `daemon/kernel/index.ts`, extend `ChatInfo` (and `AgentStore.updateChat`) with optional `pending_switch` and `switched?: boolean`, add `"pi.reset"` to `ImportedEntry["kind"]`, and add `AgentStore.appendBranch(conversation, message, context)` that appends a `BRANCH_KIND` entry with `data: { message }` and no `model` array (KTD1, KTD6).
  2. In `daemon/chat-events.ts`, handle `entry.kind === BRANCH_KIND` in `ChatEventConverter.convert()` by emitting `entrySteps(entry)` so committed switch dividers appear live in watched loki chats (KTD5).
  3. In `daemon/history-tools.ts`, read `ChatDoc.switched` alongside `history.compactedSince` so `historyExtension` activates after `ACP -> loki` even before lazy hydration finishes and without affecting `PassRunner`'s `compactedSince` check (KTD3); update uncompacted prompt copy so it states earlier turns are outside active context and stored in full rather than claiming they were summarized; include `summary` when `body()` formats `event` rows so `history_read` preserves any R6 note.
  4. In `daemon/chat-move.ts`, include `switched` in `MovedChat.info` and preserve `"pi.reset"` entries in `movedEntries` / `importEntries` so a chat switched `ACP -> loki` exports and imports cleanly without replaying pre-switch ACP entries (KTD6).
- **Patterns to follow:** `ChatInfo.moved` in `daemon/kernel/index.ts`, `importChat`'s `BRANCH_KIND` write in `daemon/chat-move.ts`, `historyExtension` in `daemon/history-tools.ts`.
- **Test scenarios:**
  - `AgentStore.appendBranch` writes a `loki.branch` entry that appears in `entrySteps` / `ChatProjection.thread()` while never being sent to the model on subsequent `chat.submit()` turns, and `chat.reset()` leaves all prior entries readable.
  - `ChatEventConverter.convert()` emits the switch divider `step` when a `loki.branch` entry arrives live.
  - Covers AE3. `historyExtension` injects its `"history"` prompt section on a chat with `switched: true` and zero `pi.compaction` entries, using non-summary wording, while `ChatProjection.compactedSince` remains `false`.
  - Covers R12. `exportChat` -> `importChat` on a chat with prior ACP entries, a `loki.branch` switch divider, a `pi.reset` boundary, and `switched: true` preserves the full visible thread on the destination store and sends only post-reset messages to the model.
- **Verification:** Kernel, chat-events, history-tools, and chat-move tests pass with no regressions to `PassRunner` compaction detection.

### U3. Daemon Engine Lifecycle, Switch Orchestration, Concurrency, and Loki Turn-1 Commit

- **Goal:** Replace the `started` engine lock with idle/eligibility validation, serialize per-chat transitions, fix permission-mode bugs on `LokiEngine` / `approvals`, broadcast cross-device model updates, and commit pending switches atomically on loki's turn-1 entry points and paired-Mac export.
- **Requirements:** R1, R2, R3, R4, R5, R7, R8, R9, R10, R11, R12; F1, F2, F3, F4; AE3, AE4, AE5, AE6, AE7.
- **Dependencies:** U1, U2.
- **Files:**
  - Modify: `daemon/engine.ts`, `daemon/chat-backend.ts`, `daemon/loki-engine.ts`, `daemon/approvals.ts`, `mod/frames/chat.ts`
  - Test: `test/engine-rules.test.ts`, `test/chat-backend.test.ts`, `test/loki-engine.test.ts`, `test/chat-changed.test.ts`
- **Approach:**
  1. In `daemon/engine.ts`, replace `engineMoveRefused(..., started)` with busy/eligibility checking (`engineSwitchRefused`) refusing cross-harness moves when busy or when the chat is hidden, subagent/helper, `read_only`, pass, or legacy advisor (KTD4).
  2. In `daemon/chat-backend.ts`, route `model()`, `open()` (when `mode !== null`), `send()`, `sendHeld()`, `deliver()`, `command()`, `folder()`, and `exportChat()` through the shared per-chat `keyedQueue` resolving `{ c, engine }` inside the lock (KTD4).
  3. Implement pending-switch staging, coalescing (`A -> B -> C`), and cancellation (`A -> B -> A`, restoring `from_engine` and `from_mode` capped via `stricterMode` against any user-tightened mode) in `DaemonChats.model()`, clearing stale `turn_cap: null`, persisting mapped `mode` (or `mode: null` when `acpModeFor` returns `null` for a cold ACP target so `sendHeld` fails closed until real modes are known), and pushing `{ kind: "device", engine, mode, pending_switch }` (KTD1, KTD2, KTD5). When `open()` receives an explicit `mode !== null` while `pending_switch` is staged, update `pending_switch.mode_level` (clearing deferred cold mapping once a valid offered mode is chosen). Keep main-chat `updateAgent` restricted to loki targets (R2).
  4. In `daemon/loki-engine.ts`, add a shared turn-1 commit helper called by `submit()`, `deliver()`, and `command("remember")` (and exposed for `DaemonChats.exportChat` and `/clear` flush per KTD6): start `await this.watch(c)` first so `ChatEventConverter` observes new entries, await `history.ensureLoaded()`, snapshot `priorCount`, run `c.chat.reset()`, `mcp?.forget()`, and `appendBranch()` (`<loki-switched .../>`), close deferred origin ACP session and revoke its `LokiTools` token, set `switched: true` and `pending_switch: null`, push `device` update, run `mcp?.prepare()` and `mods.prepare()`, and prepend the loki-specific minimal `<system-reminder>` naming `codemode` and rows `#0`–`#(priorCount - 1)` alongside any `movedNote` or `p.context` before `c.chat.submit()` (KTD1, KTD3, KTD6). While `pending_switch` is staged on loki, `/compact` returns a plain refusal noting context is already fresh, and `/clear` flushes the pending switch cleanly. Include `pending_switch` in `LokiEngine.state()`.
  5. In `daemon/approvals.ts`, translate parent `helper_for` chat mode via `effectivePermissionMode(chat.mode, chat.engine?.kind === "acp")` so a helper never escalates if its parent switched to ACP (KTD2).
  6. In `mod/frames/chat.ts`, check `deps.chatBlocked` on `chat_model` and broadcast `chat_changed` after `x.model(p)` so desktop and phone stay synced (KTD4, KTD5).
- **Patterns to follow:** `this.capped` keyed queue in `daemon/chat-backend.ts`, `movedNote` and `/clear` in `daemon/loki-engine.ts`, `chatBlocked` check on `chat_send` in `mod/frames/chat.ts`.
- **Test scenarios:**
  - `engineSwitchRefused` allows all cross-harness moves when idle on regular/main chats, allows same-harness moves while busy, and refuses cross-harness moves when busy or on hidden/subagent/`read_only`/pass/advisor chats.
  - Covers AE4. Main chat switches `loki -> ACP -> loki`: `agent.json` loki default stays intact on `loki -> ACP` while `usualModels` updates, and updates on `ACP -> loki`.
  - Covers AE5. Unsent `loki -> ACP1 -> ACP2` coalesces `pending_switch` to `loki -> ACP2`; unsent `loki -> ACP -> loki` clears `pending_switch` with zero `chat.reset()` and zero `loki.branch` entries.
  - Covers AE6. Concurrent or busy `chat_model` during active loki turn or waiting approval/`user_ask` rejects with actionable message; `chat_model` blocked while Mac move is active (`chatBlocked`).
  - Covers AE3. `ACP -> loki` followed by `submit`, `deliver`, or `/remember` commits `chat.reset()` + `mcp.forget()` + `loki.branch`, clears `pending_switch`, sets `switched: true`, and injects the `codemode` minimal handoff with exact `#0`–`#(N-1)` row bounds without replaying raw ACP entries.
  - Covers R12 / KTD6. `ACP -> loki` followed immediately by `exportChat` (before sending) flushes `chat.reset()` + `loki.branch` so the exported chat is clean.
  - Stale `turn_cap` clears on verified-idle human switch; `chat_changed` broadcasts on `chat_model`.
- **Verification:** Engine-rules, chat-backend, loki-engine, and chat-changed tests pass, including concurrent `chat_model`/`chat_send` serialization coverage.

### U4. ACP Switch Commit, Cold Mode/MCP Resolution, and Turn-1 Handoff

- **Goal:** Wire deferred commit-on-send, cold-start permission mapping, HTTP MCP capability caching/detection, async busy hardening, and first-turn retry safety into the ACP subsystem.
- **Requirements:** R1, R3, R4, R6, R7, R8, R9, R10, R11; F1, F3, F4; AE1, AE2, AE5, AE6, AE7, AE8.
- **Dependencies:** U1, U2, U3.
- **Files:**
  - Modify: `daemon/acp/engine.ts`, `daemon/acp/chats.ts`, `daemon/acp/loki-tools.ts`, `daemon/main.ts`
  - Test: `test/acp-chats.test.ts`
- **Approach:**
  1. In `daemon/acp/loki-tools.ts`, key bearer tokens by `(agentId, conversationId, acpAgentId)` (updating `serverFor` and adding `forgetChatAgent(agentId, conversationId, acpAgentId)`) so revoking an origin ACP agent's token on commit never disrupts the newly opened target ACP agent (KTD4).
  2. In `daemon/acp/engine.ts`, stop eagerly calling `acp.leave()` or `acp.setModel()` on cross-agent switches and stop overwriting `mode` with `view.modes[0].id` / `modeOf(mode)`; expose a targeted `closeSession(agentId, conversationId, engine)` hook resolving the origin process directly from `engine.agent` and calling `forgetChatAgent` at turn-1 commit; skip `acp.warm()` when `started` is true (KTD1, KTD2, KTD4).
  3. In `daemon/acp/chats.ts`:
     - Add `pendingRuns` counter (incremented in `enqueue()`, decremented in `run()` `finally`) to `busy()`, verify `info.engine?.kind === "acp" && info.engine.agent === live.agent` inside `run()`, guard `StreamHost.saveMode`, `StreamHost.saveCost`, `update`, `elicit`, `setModel`, `setMode`, and `state` so deferred origin sessions cannot clobber or read across active engine boundaries, and thread `stop.signal` into `warm()`'s `this.session(...)` call (KTD4).
     - Include `pending_switch` in `AcpChats.state()` (KTD5).
     - Inside `session()`, return `{ sessionId, withLokiTools }` on both fresh and early-return branches; when opening a fresh session (`!resumed`), apply `info.mode` if already present in live `offered.modes`, otherwise resolve `pending_switch.mode_level` via `acpModeFor` and `applyMode` before returning; enforce fail-closed behavior whenever `pending_switch.mode_level` is stricter than `"unrestricted"` (if `acpModeFor` returns `null`, `applyMode` throws, or `currentMode(live)` maps to unknown/open-door, close the newly opened session and fail the turn with a plain error instead of dispatching `proc.prompt()`) (KTD2, KTD3).
     - Inside `run()`, when `info.pending_switch` is present: await `history.ensureLoaded()`, snapshot `priorCount`, open target `session()` first (preserving `pending_switch` and origin session if `session()` fails), close deferred origin ACP session and revoke only its `LokiTools` token after target `session()` opens, append the permanent `loki.branch` divider once (skipping if `divider_committed` is already true, setting `divider_committed: true` immediately after `appendBranch`, and recording `no_history_tools` when `!withLokiTools` per R6) BEFORE `pi.user`, push the divider `step`, prepend the ACP-specific minimal `<system-reminder>` (naming `mcp__loki__script` + `tools.history_read` / `tools.history_search` and `#0`–`#(priorCount - 1)`, or the honest R6 no-tools notice when `!withLokiTools`, plus any `ChatInfo.moved` note) to `proc.prompt` content blocks without polluting stored `pi.user`, and clear `pending_switch: null` + push `{ kind: "device", pending_switch: null }` only after `proc.prompt()` resolves cleanly (KTD1, KTD3).
  4. In `daemon/main.ts`, wire `ChatProjection` (`history`) into `AcpChats` and `LokiEngine` for `ensureLoaded` / `thread` row counts and deferred session close coordination.
- **Patterns to follow:** `live.preamble` injection in `daemon/acp/chats.ts`, `FAKE_ACP_NO_HTTP_MCP=1` and `fake-acp.mjs` harness in `test/acp-chats.test.ts`.
- **Test scenarios:**
  - Covers AE1. `Claude Code -> Muse` (and `loki -> ACP`) while idle: fresh Muse session opens in same `cwd`, `loki.branch` commits before `pi.user`, turn-1 prompt receives minimal `mcp__loki__script` handoff with exact `#0`–`#(N-1)` bounds and no compaction summary, and turn 2 does not repeat the handoff.
  - Covers AE2. `A -> B -> A` after sending turns on B: opens a brand-new session on A (`session/new`, never `resumeSession` / `loadSession`) with updated row range covering B's turns.
  - Covers AE5. `A -> B -> A` before sending: restores A's existing `session_id` without closing it, commits no `loki.branch`, and sends no handoff notice; `A -> B -> C` before sending closes A's session on C's first turn and writes a single `A -> C` divider.
  - Covers AE6. `AcpChats.busy()` returns `true` immediately after `send()` before `live.turn` starts, and `run()` aborts cleanly if engine changed underneath.
  - Covers AE7. Cold ACP agent (empty `Offered` cache) switched from loki `strict` or ACP `plan` resolves `acpModeFor` inside `session()` and calls `setMode` before `proc.prompt()`, never escalating to `bypassPermissions` / `allowAll`.
  - Covers AE8. Custom ACP agent with `FAKE_ACP_NO_HTTP_MCP=1` completes switch, appends divider with R6 no-history-tools notice, and delivers honest no-tools handoff text.
  - Retry safety: if `newSession` or `proc.prompt` fails on first post-switch turn (signed out or error), `pending_switch` survives without double-appending `loki.branch` (`divider_committed`) and without prematurely closing the origin session on `newSession` failure, so retry still delivers the handoff; `LokiTools` token for the origin ACP agent is revoked only after target commit while target token stays valid.
  - Fail-closed mode enforcement: if `applyMode` fails or target only exposes open-door/unrecognized modes for a restricted switch, `session()` closes the newly opened session and fails the turn instead of dispatching `proc.prompt()`.
  - Deferred origin isolation: stray `current_mode_update` or `elicit` from a deferred origin ACP session is ignored once the chat switches away.
  - Restart persistence: switching harnesses, restarting `AcpChats` / store, and sending the first message still commits the divider and delivers the handoff with full hydrated row count (`ensureLoaded`).
- **Verification:** `test/acp-chats.test.ts` passes covering all directions, cold starts, fail-closed modes, R6, retries, token revocation, and restarts.

### U5. Desktop and Phone Busy-Aware Pickers, Live Divider Rendering, and Copy

- **Goal:** Unlock harness switching in desktop Command Center, desktop/phone model pickers, and phone Flow cards when idle; disable other harnesses with plain reasons when busy; render the quiet inline switch divider; and align main-chat toast copy.
- **Requirements:** R1, R2, R7, R8, R9; F1, F3, F4; AE5, AE6.
- **Dependencies:** U1, U3, U4.
- **Files:**
  - Modify: `app/src/chat/engine-controls.ts`, `app/src/chat/conversation.tsx`, `app/src/chat/model-picker.tsx`, `app/src/chat/model-switcher.tsx`, `app/src/chat/transcript.tsx`, `app/src/item/entries.ts`, `app/src/item/item-view.ts`, `app/src/item/timeline.tsx`, `app/src/shell/command-center.ts`, `app/src/shell/search-sheet.tsx`, `app/src/shell/shell.tsx`, `app/src/phone/conversation-screen.tsx`, `app/src/phone/flow-card.tsx`, `app/src/workspace/workers-pane.tsx`
  - Test: `test/composer.test.ts`, `test/native-menu.test.ts`, `test/thread-event-lines.test.ts`
- **Approach:**
  1. In `app/src/chat/engine-controls.ts`, replace `started` with `busy` derived from chat status (`running` / `approval` / `question`) and pending approval/question state; thread `busy` through `app/src/chat/conversation.tsx`, `app/src/shell/command-center.ts`, `app/src/chat/model-picker.tsx`, `app/src/chat/model-switcher.tsx`, and `app/src/shell/search-sheet.tsx` (KTD5).
  2. In `app/src/chat/model-picker.tsx`, update locked tab tooltips to `"Stop the turn or answer the prompt to switch harnesses"`, fall back to the active chat harness tab if `busy` turns true while browsing another tab, and render a quiet muted caption below the harness tablist on touch (`touch && busy && tabs.some(t => t.locked)`) so paired-phone users see why other tabs are disabled (KTD5).
  3. In `app/src/chat/model-switcher.tsx`, keep locked harness groups visible with disabled rows (`off: true`) and a muted idle-required note when `busy` is true (instead of filtering them out), while keeping `matchModels` in `app/src/shell/search-sheet.tsx` filtering `!r.off` so global `⌘K` search stays focused (KTD5).
  4. In `app/src/chat/transcript.tsx`, `app/src/item/entries.ts`, `app/src/item/item-view.ts`, and `app/src/item/timeline.tsx`, close any open turn in `threadTurns` for `event: "switched"` and render it between turns via `<MovedLine>`, keeping the centered separator concise (`m.text`) with shrinkable `MarkerContent` and rendering any R6 `m.summary` notice on a wrapped muted subline beneath the separator so narrow phone viewports never overflow.
  5. In `app/src/phone/flow-card.tsx` and `app/src/phone/conversation-screen.tsx`, pass `engine` (and `mode` where shown) consistently so paired-phone chat and Flow card surfaces reflect switched engines and slash commands immediately; in `app/src/workspace/workers-pane.tsx`, keep helper subagent model selection restricted to loki models; in `app/src/shell/shell.tsx`, use `"this conversation now runs on ..."` when switching a main chat to an ACP harness (R2).
- **Patterns to follow:** `<MovedLine>` in `app/src/chat/transcript.tsx`, `ModelRow` `data-dim` / `aria-disabled` in `app/src/chat/model-switcher.tsx`, Apple HIG sentence-case copy in `docs/style.md` §6.
- **Test scenarios:**
  - Covers AE6. `ModelChoices` (`test/composer.test.ts`) keeps all harness tabs enabled when `busy: false` (even on started chats), disables other harness tabs with the idle-required tooltip when `busy: true`, and renders the visible touch caption when `touch: true && busy: true`.
  - Covers AE6. `switcherGroups` (`test/native-menu.test.ts`) includes all harnesses and cross-harness `Usual` items when `busy: false`, and renders other harnesses with `off: true` (and an idle-required reason) when `busy: true` while `matchModels` excludes disabled rows.
  - `kindedEvent` (`test/thread-event-lines.test.ts`) renders `event: "switched"` as a quiet separator line matching `<MovedLine>`, including R6 summary text when present.
- **Verification:** `test/composer.test.ts`, `test/native-menu.test.ts`, `test/thread-event-lines.test.ts`, and `bun run build:app` pass cleanly with no React Compiler or token-scale lint errors.

### U6. User Manual and Architecture Documentation

- **Goal:** Update loki's user manual and architecture docs to describe in-place harness switching accurately in place of the removed post-first-message lock.
- **Requirements:** R1–R12.
- **Dependencies:** U3, U4, U5.
- **Files:**
  - Modify: `docs/manual.md`, `docs/architecture.md`
- **Approach:**
  1. Update `docs/manual.md` model-picker, Claude Code / ACP engines, and paired-Mac move sections to explain switching harnesses mid-chat while idle, fresh context with history-tool access, busy disabling, main-chat fallback behavior, and returning to loki to re-enable Mac moves.
  2. Update `docs/architecture.md` (`Inside the daemon` items 12 and 14) to document deferred commit-on-send (`pending_switch`), `loki.branch` switch dividers, conservative permission mapping, and `historyExtension` switch awareness.
- **Patterns to follow:** Present-tense, second-person manual voice and ~120-char prose wrapping per `docs/style.md` §1 and §7.
- **Test scenarios:** Test expectation: none -- documentation-only unit; verified by formatting and link/accuracy review against implemented code.
- **Verification:** `docs/manual.md` and `docs/architecture.md` contain no stale claims that chats stay locked to their initial harness after the first message.

---

## Verification Contract

| Gate | Command | What it proves |
|---|---|---|
| Format | `bun run format:check` | Code matches `.oxfmtrc.json` |
| Lint | `bun run lint` | Zero type-aware oxlint, ESLint naming/comment, and React Compiler errors |
| Typecheck | `bun run typecheck` | Strict TS7 check passes across `core/`, `daemon/`, `mod/`, `app/`, `desktop/`, `test/` |
| Unit & integration tests | `bun run test` | All vitest suites pass in random order with no cross-file state leaks, including `test/acp-chats.test.ts`, `test/chat-backend.test.ts`, `test/loki-engine.test.ts`, `test/engine-rules.test.ts`, `test/chat-links.test.ts`, `test/history-tools.test.ts`, `test/chat-move.test.ts`, `test/composer.test.ts`, `test/native-menu.test.ts` |
| Node runner tests | `bun run test:node` | Unbundled Node ESM `--experimental-strip-types` runtime tests pass (`.ts` import extensions verified) |
| Builds & smoke | `bun run build:app && bun run build:mod && bun run smoke` | App bundle, mod bundle, and daemon smoke test succeed |

---

## Definition of Done

- Every requirement (`R1`–`R12`) and acceptance example (`AE1`–`AE8`) is implemented and covered by automated tests in `U1`–`U5`.
- Every unit's verification outcomes and the full Verification Contract (`bun run verify` / serial equivalent) pass cleanly with no skipped checks or unverified workarounds.
- No abandoned-attempt code, unused helpers, commented-out code, `any` casts, non-null assertions, or floating promises remain in the diff.
- `docs/manual.md` and `docs/architecture.md` accurately reflect the new behavior (`U6`).
- All modified files follow `docs/style.md` (kebab-case filenames, named exports, `.ts` extensions in `core/`/`daemon/`/`mod/`, snake_case for loki-owned data, Apple HIG UI copy).
