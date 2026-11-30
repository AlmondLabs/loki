---
title: Atomic context-scoped policies and closed-loop supervision friction
date: 2026-11-30
status: implemented
---

# Atomic context-scoped policies and closed-loop supervision friction

## Why

Inspecting real long-running agent threads showed two reinforcing failure modes in loki's markdown-only preference memory:

1. **Curse of instructions and fear overgeneralization.** Stacking ~50 behavioral clauses and defensive caveats into always-on prose files (`system/human/prefs/*.md`, `shared/preferences.md`) degraded rule adherence while causing the model to ask repeated micro-confirmations in routine dev/stage work.
2. **Additive-only Reflection with no chat friction signal.** `daemon/preference-signals.ts` only read mail/Slack reply edits and Flow triage moves. Coding and engineering chats had no deterministic signal for rubber-stamp stops (`go ahead`, `continue`, `approved`), explicit pushbacks (`why do you keep stopping`, `deslop`), or ceremony churn (`subagent` / `memory_edit` loops), so Reflection appended more rules instead of relaxing or retiring noisy ones.

## What changes

1. **Atomic, context-scoped policies (`core/policies.ts`, `daemon/policies-store.ts`, `daemon/policies.ts`).**
   - Store behavioral policies in git-backed `shared/policies.json` and agent `system/policies.json` (`<= 240` chars per directive, `10` always-on policies max, `6` situational policies injected per chat).
   - Situational policies activate on `paths`, `keywords`, and `tools`, ranked by match count + net utility (`helpful - friction`), and stay pinned monotonically within a chat to preserve provider prompt caching.
   - Policy mutations (`policy_upsert`, `policy_retire`, `policy_feedback`) are deferred tools restricted at runtime to Reflection and `/doctor`; normal chats and read-only workers only see `policy_list`.
   - `supersedes` marks older conflicting rules `superseded` rather than stacking caveats.
2. **Deterministic supervision friction collector & cap-pressure telemetry (`daemon/friction-signals.ts`, `scripts/friction-report.ts`).**
   - Analyze reflected chat stretches for rubber-stamp stops, explicit pushback, ceremony churn, and cap-hit events (`always_cap`, `directive_chars`, `situational_cap`), recording entries to `state/friction-ledger.jsonl`.
   - Pass `<chat-friction>` and `<policies-inventory>` into Reflection (`daemon/reflection.ts`) and `<policies-inventory>` into `/doctor` (`daemon/doctor.ts`), instructing Reflection to relax or retire rules causing friction.
   - Add `scripts/friction-report.ts` to inspect friction rates by agent/week and cap-pressure events.

## Tests

- `test/policies.test.ts`: always-on cap, directive length cap, situational matching/ranking/overflow events, `supersedes`, monotonic per-chat tracking, Reflection/Doctor runtime write guard, git commit + `SectionCache` invalidation, and read-only subagent blocking.
- `test/friction-signals.test.ts`: rubber-stamp stops vs. human-auth waits, explicit pushbacks, high ceremony detection, ledger append/cap-hit reading, and `<chat-friction>` formatting.
- `test/extensions.test.ts`, `test/reflection-pass.test.ts`, `test/doctor.test.ts`, `test/acp-prompt.test.ts`.
