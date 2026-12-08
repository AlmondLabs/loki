# Question card stepper UI/UX & ACP elicitation fixes

Date: 2026-12-08

## Overview

Redesigns the ask-user-question card (`app/src/chat/question-card.tsx`) into a focused, keyboard-first stepper modeled on Claude Code's `AskUserQuestion` flow, and fixes two ACP form-elicitation bugs in `daemon/acp/elicitation.ts` that caused optional fields and paired `_other` inputs to render as extra mandatory questions.

## Changes

1. **Core question model (`core/attention/content.ts`)**
   - Extend `AskQuestion` with optional `required?: boolean` and `allowOther?: boolean`.
   - Parse `required === false`, `allow_other === false`, and trimmed non-empty `header` values in `askQuestions()`.

2. **ACP form elicitation (`daemon/acp/elicitation.ts`)**
   - Honor `requestedSchema.required` so unlisted fields carry `required: false` instead of blocking submission.
   - Collapse paired optional `*_other` string fields that immediately follow an enum/`oneOf`/`anyOf` question into that question's built-in `Other` option, mapping picks and custom text back cleanly in `decodeFormElicitationAnswers()`.
   - Set `allow_other: false` on boolean `Yes` / `No` fields.

3. **Pure question state model (`app/src/chat/question-model.ts`)**
   - Extract step navigation, single- vs multi-select submission/auto-advance, `(Recommended)` label parsing, `Other` row state, and review-step completion logic into a pure module.
   - Single-question single-select submits immediately when an option is chosen; multi-question single-select advances to the next unanswered step (then Review); multi-select toggles checkboxes and advances via `Next` / `Enter` / `Submit`.

4. **QuestionCard UI (`app/src/chat/question-card.tsx` & `app/src/chat/conversation.tsx`)**
   - Render one question at a time, with a top header tab strip + `Review` tab for multi-question asks.
   - Render options as vertical rows with always-visible descriptions, clean `Recommended` badges, and an inline `Other` row at the bottom.
   - Support keyboard-first navigation (`↑`/`↓` or `j`/`k`, `1`–`9`, `←`/`→` across tabs, `Space`, `Enter`, and `Esc` to return focus to the composer) with automatic focus on arrival (when the composer has no draft on desktop), plus full `touch` support on Phone.
   - Adjust `boxPlaceholder` when a multi-question card is active so the composer copy matches multi-question behavior.
