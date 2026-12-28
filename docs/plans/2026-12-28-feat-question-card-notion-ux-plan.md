# Question card Notion redesign, ACP elicitation fixes, and dismiss escape hatch

Date: 2026-12-28

## Overview

Fixes ACP form-elicitation bugs that turn 4 questions into 8 (with phantom required `Other` / `Other (q2_other)` steps), adds a dismiss/decline escape hatch that also resolves the multi-question composer deadlock, and redesigns `QuestionCard` and `QuestionProposal` to match loki's Notion visual language (`docs/design.md`).

## Changes

1. **ACP form elicitation (`daemon/acp/elicitation.ts`)**
   - Collapse paired `*_other` string fields into their parent enum/`oneOf`/`anyOf` question whether or not `requestedSchema.required` is present, and match `${parentKey}_other` even when fields are not adjacent.
   - Strip a duplicate literal `"Other"` option (when it carries no description) from the visible choices while preserving its `otherOptionValue` so custom text still maps back to both the enum value and the companion `*_other` field in `decodeFormElicitationAnswers()`.
   - When `requestedSchema.required` is omitted, treat any unmatched standalone `*_other` field as optional (`required: false`).

2. **Question dismiss / decline & composer deadlock fix**
   - Add `buildQuestionDismiss()` and `isQuestionDismissed()` in `core/attention/content.ts`, reusing the existing `chat_answer` wire frame.
   - Return `{ action: "decline" }` from `daemon/acp/chats.ts` and a clear dismissal tool result from `daemon/ask.ts` when dismissed.
   - Add `dismissQuestion()` to `core/attention/chat-store.ts` and expose it from `useAttention()`.
   - In `app/src/chat/use-draft.ts`, dismiss a pending non-single-question ask before calling `onSend()` so replying directly in the composer never queues behind a blocked question.
   - Wire `onDismissQuestion` through `ConversationActions` on desktop chat, workers, Flow, and Phone.

3. **Notion-native question card (`app/src/chat/question-model.ts`, `app/src/chat/question-card.tsx`, `app/src/item/proposal.tsx`)**
   - Match the `rounded-xl` matte Notion card container (`bg-loki-panel`, `border-loki-border`) and merge duplicate proposal/card headers into one quiet row with progress and a `Dismiss` icon button.
   - Switch multi-question tabs from filled pills to flat Notion underline tabs (`border-b-2`) and use compact numeric labels (`1`, `2`, ...) when `header` is absent so tabs never duplicate as `2 Q2`.
   - Use calm borderless option rows (`bg-loki-selection` when selected, `font-normal` when unselected, trailing check for single-select, compact neutral `Recommended` tag), a multi-line `TextArea` for free-text questions, and property-style wrapped rows on Review.
   - Remove the inline terminal key legend (keeping shortcuts working and documented in tooltips) and add `Use Recommended` when unanswered questions have recommended defaults covering all required steps.
