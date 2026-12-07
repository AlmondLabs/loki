# Fix ACP `update_steps` Step Widget and Related ACP Tool-Call Bugs

Date: 2026-12-07

## Goals

1. Render ACP plan tools (`update_steps`, `TodoWrite`, `UpdatePlan`, `update_plan`) and native ACP plan updates (`plan`, `plan_update`) reliably as the Plan card, including `skipped` and `failed` step statuses.
2. Preserve programmatic ACP tool names (`acp_tool`), arguments, `rawOutput`, `locations`, `"cancelled"` status, and `text`/`thought` ordering across live streaming and persisted history.
3. Recognize Antigravity (`agy`) built-in tools and PascalCase arguments, and support ACP `mode: "form"` elicitation as Question cards.

## Scope

- **Transcript & Thread (`core/attention/transcript.ts`, `core/attention/thread.ts`, `core/attention/pi-steps.ts`, `core/attention/content.ts`)**: Extend `PlanItemStatus` with `"skipped"` and `"failed"`, carry `acp_tool` (`tool_name`) on `ToolStep`, and preserve multi-select `answer_lists` in `buildQuestionAnswer`.
- **Harness Parsing (`core/harness.ts`)**: Normalize `Run <tool>` / `mcp__loki__<tool>` names without stripping plain English titles like `"Run tests"`, parse plans from structured tool inputs (`steps`, `todos`, `plan`) as well as checklist output, strip `plan` from failed plan calls, and support Antigravity PascalCase arguments, descriptions (`toolSummary`, `Description`), and question tools (`AskUserQuestion`, `ask_question`).
- **ACP Stream & Lifecycle (`daemon/acp/stream.ts`, `daemon/acp/chats.ts`)**: Retain `toolName`, protect `call.args` against `null` / `{}` overwrites, fall back to `locations`, preserve `rawOutput` over interim `content`, handle `"cancelled"` tool calls, flush `turn.text` before `agent_thought_chunk`, and persist ACP `plan` / `plan_update` updates in chronological turn order.
- **ACP Elicitation (`daemon/acp/elicitation.ts`, `daemon/acp/process.ts`, `daemon/acp/chats.ts`, `app/src/chat/question-card.tsx`)**: Advertise `elicitation: { url: {}, form: {} }`, translate ACP form schemas into `QuestionCard` prompts and decode typed answers back, and show the inline text field for zero-option questions.
- **UI & Docs (`app/src/item/agent-plan.tsx`, `app/src/shared/tool-steps.ts`, `docs/manual.md`)**: Render `skipped` and `failed` plan items, add Antigravity tools and `switch_mode` to `tool-steps.ts`, classify steps by `acp_tool`, and document the behavior in `docs/manual.md`.
