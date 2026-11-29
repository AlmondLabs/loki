---
title: Auto-title new untitled chats after the first user message
date: 2026-11-29
status: accepted
---

# Auto-title new untitled chats after the first user message

## Why

Chats started with **New Chat** begin with an empty title (`""` / `null`), so users end up with a sidebar full of untitled conversations unless they rename each one by hand.

## What changes

### 1. Hybrid title generator (`daemon/chat-title.ts`)

- `cleanTitleInput()` and `sanitizeChatTitle()` strip harness markup, leading markdown/quote wrappers, trailing punctuation, and truncate at a word boundary past 60 characters.
- `pickTitleModel()` selects a fast/cheap available model on the chat's provider when possible (matching `haiku`, `mini`, `nano`, `flash`, `lite`, `small`, `fast`), falling back to the chat's preferred model or the cheapest available model across configured providers.
- `generateChatTitle()` runs a short-timeout one-shot completion (`models.completeSimple` with `maxTokens: 32`) when a direct provider model is available, and falls back to `heuristicChatTitle()` (strips greetings, request filler, code blocks, and URLs, then sentence-cases the leading clause) on ACP-only setups or LLM errors/timeouts. Slash commands and empty input return `null`.

### 2. Daemon hook & live title push (`daemon/chat-backend.ts`, `daemon/main.ts`, `mod/frames/chat.ts`, `mod/index.ts`)

- `DaemonChats.send()` kicks off `maybeAutoTitle()` in parallel with `engine.send()` so there is zero added latency to the first turn.
- Guard rails skip `default` main chats, hidden/subagent/pass chats, pre-titled chats (e.g., `[Goal] · …`, `[Learn] · …`, or user-named chats), slash commands, and empty/image-only messages.
- Before persisting, `maybeAutoTitle()` re-reads `store.chatInfo()` so a manual rename performed mid-flight always wins, and emits `onTitleChange` so `mod/index.ts` broadcasts `chat_meta` + `chat_changed` to every connected Mac and phone.

## Verification

- `test/chat-title.test.ts` covering `sanitizeChatTitle`, `heuristicChatTitle`, `pickTitleModel`, `generateChatTitle` (with `fauxProvider` + timeout/error fallback), and `DaemonChats` integration (untitled vs. pre-titled/main/hidden, slash commands, manual-rename race, and single-attempt guarantee).
- Full repo verification: `bun run format:check`, `bun run lint`, `bun run typecheck`, `bun run test`, `bun run test:node`, `bun run build:app`, `bun run build:mod`, `bun run smoke`.
