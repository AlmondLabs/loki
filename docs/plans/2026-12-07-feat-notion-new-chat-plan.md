# Notion New Chat (`Cmd+N`)

Date: 2026-12-07

## Problem
- Pressing `⌘N` or clicking **New Chat** renders [`NewChat`](../../app/src/workspace/new-chat.tsx) as an Apple Messages-style `To:` strip below the pane header over an empty `Conversation`/`Thread` with the composer pinned at the bottom.
- The rest of Loki uses Notion's visual language (2026-12-04): single-row 44px breadcrumb header, centered editorial prompt stage, and integrated 2-tier Notion AI composer card.

## Plan
1. Add an optional `tall?: boolean` prop to [`Composer`](../../app/src/item/composer.tsx) so `NewChat` can render a taller centered prompt card (`rows={2}`, `min-h-16`, zero bottom dock padding).
2. Redesign [`NewChat`](../../app/src/workspace/new-chat.tsx) as a centered Notion AI prompt stage:
   - Single-row 44px `PaneHeader` (`Chats / New Chat` breadcrumb + `Close` action).
   - Centered agent avatar (`36px`) + greeting (`How can <Agent> help?`).
   - Direct `<Composer tall ...>` with agent picker (`DrawnMenu`, type-ahead preserved) and folder picker (`FolderPopover`, branch/remote/status preserved) integrated into `data-composer-bar`.
   - Inline `ModelPill` in `<Composer endTools>` registered with `useShareModels` so clicking the pill or pressing `⌘⇧M` opens the Command Center (`"models"` scope) for the selected agent before sending (`Shell.startChat` applies an explicitly picked model after `createDesk`).
   - Up to 4 quick-pick recent folder chips below the composer plus centered requirement/validation status.
3. Update `FolderList` in [`new-workspace.tsx`](../../app/src/workspace/new-workspace.tsx) to use Notion surface tokens (`--loki-surface`, `--loki-surface-edge`), remove `.loki-new-chat` CSS rules from [`styles.css`](../../app/src/styles.css), and update [`manual.md`](../manual.md) and [`test/new-chat.test.ts`](../../test/new-chat.test.ts).
4. Verify with `format:check`, `lint`, `typecheck`, `test`, `test:node`, `build:app`, `build:mod`, `build:site`, and `smoke`.
