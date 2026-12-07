# Complete Notion Visual Language Migration

Date: 2026-12-07

## Goal

Finish migrating the remaining Desktop pages, topbars, modals/sheets/popovers, Settings, widgets/controls, tokens/CSS, and Phone UI in `app/src/` to loki's Notion visual language (`docs/design.md`): solid 44px hairline-bottom topbars, centered `max-w-3xl` editorial document pages, uniform header/footer sheet chrome, rectangular `rounded-md`/`rounded-sm` controls, flat Notion Settings rows and flush docked Phone navigation.

## Waves

1. **Desktop topbars, pages, & editorial canvas**: Universal `.loki-pane-header` / `CARD_TOOLBAR_CLS` 44px bottom hairline; clean `CanvasPane` / `DocumentViewerSheet`; centered `max-w-3xl` editorial headers for `Agents` (`Memory`, `Changes`, `Skills`, `Profile`), `Goals` (`GoalDetail` with `PaneHeader`/`LeadRoom`, `Goals` empty/unselected states), `Learn` (`LearnHeader` breadcrumb, centered `LearnColumn`, flat `--loki-bg` detail canvas), and updated `Workbench` showcase.
2. **Modals, sheets, & popovers**: Reusable `SheetHeader` / `SheetFooter` across all modal sheets; `Welcome` sheet off native `<datalist>` / pill progress; rectangular inline-annotation toolbar & editor buttons; `ModeMenu` on Base UI `DropdownMenu` with Lucide icons; solid `surface shadow-float` popovers (`HoverBar`, `EmojiPicker`, `FolderList`, `SlashPalette`, `ReturnPicker`, `LabelPicker`).
3. **Settings**: Unconditional `bg-loki-panel` on Settings nav; 44px header hairline + `<Kbd>` keycaps in `KeysPage`; Notion triangle `Fold` + size-aligned `PopUp`; `<Checkbox>` & `<Sheet>` forms/confirmations in `mcp.tsx`, `engines.tsx`, `accounts.tsx`, `jira-connect.tsx`, `labels.tsx`; flat rows in `providers.tsx`, `phone.tsx`, `macs.tsx`; `notify()` in `skills.tsx`; rectangular breakdown bars in `usage.tsx`.
4. **Desktop widgets, controls, & tokens**: Rectangular `rounded-md`/`rounded-sm` buttons, badges, attachment remove triggers, scroll-to-latest, and flat-bottomed usage bars; `Work` rotating `ChevronRightIcon`; clean `QuestionCard`/`LinkCard` inside `ProposalFrame`; `ModelSelect` aligned with `PopUp`; Lucide icons replacing unicode glyphs; `ColumnToggle` / `Notices` / `tokens.css` cleanup and unified light-mode palette.
5. **Phone UI**: Flush solid hairline-bottom topbars and flush docked `bg-loki-panel` bottom tab bar (retiring floating gradient bars, detached dock/Search islands, and compose FAB); `rounded-xl` Flow cards and `rounded-md` chips/notices/buttons; consistent `<PhoneSheet>` and `tone="positive"` CTAs; Notion underline tabs in touch `ModelPicker`; updated `docs/design.md` and look tests.
