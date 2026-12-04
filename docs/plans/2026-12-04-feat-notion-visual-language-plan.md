# Notion Visual Language Migration

Date: 2026-12-04

## Goal

Replace Apple HIG / Liquid Glass cleanly across loki's desktop shell, Electron window chrome, shared UI primitives, chat composer, and phone client with Notion's visual language (`notion.so`): warm alabaster/charcoal matte surfaces, zero blur/vibrancy, flush docked sidebar, quiet neutral list and sidebar selections, flat borderless toolbar actions, and a Notion AI-style elevated `12px` composer card.

## Decisions

- **Full replacement:** Retire Apple HIG / Liquid Glass and macOS `vibrancy: "sidebar"` completely; all screens run on Notion surfaces.
- **Palettes (AA-verified >= 4.5:1 text ink, >= 3:1 borders/controls/badges):**
  - Dark: `#191919` canvas (`--loki-bg`), `#202020` docked sidebar/panel (`--loki-panel`), `#252525` elevated surface (`--loki-surface`), `#333333` surface edge, `#2f2f2f` hairline border, `#d9d9d8` ink, `#9b9b9b` muted, `#529cca` Notion blue accent, `#1d6fc2` affirm, `#4dab9a` emerald positive, `#ff7369` coral negative.
  - Light: `#ffffff` pure white canvas (`--loki-bg`), `#f8f8f7` warm alabaster docked sidebar (`--loki-panel`), `#ffffff` surface, `#e9e9e7` hairline border, `#37352f` Notion warm ink, `#5c5a55` AA-tuned warm grey muted, `#1a6fc4` AA-tuned Notion blue accent/affirm, `#0f7b6c` green positive, `#c43b33` AA-tuned red negative.
- **Surface token model:** Retire `--loki-glass*` and `data-vibrant` / `data-glass` toggles in favor of `--loki-surface` + `--loki-surface-edge` and `@utility surface` (solid matte fill + crisp `1px` edge, strengthened under `prefers-contrast: more`).
- **Docked sidebar & solid Electron window:** `SIDEBAR_INSET = 0`, `borderRadius: 0` when expanded, `border-r border-loki-border` edge, `backgroundColor: "#191919"` on macOS `BrowserWindow` with `titleBarStyle: "hidden"` and no `transparent` / `vibrancy`.
- **Quiet selection & Notion controls:** Active sidebar rows and focused list rows use `--loki-selection` + `--loki-fg` instead of bright blue fill; toolbars are flat borderless `rounded-md` actions; tabs are flat Notion tabs; composer is a `rounded-xl` (`12px`) bordered card with `--loki-shadow-panel`; user message bubbles use a quiet `--loki-panel` bordered pill (`rounded-xl`).
- **Tests:** Keep all scale and AA contrast fences intact (`test/tokens.test.ts`), and update look tests (`shell-look`, `phone-look`, `chat-look`, `desktop-windows`, `shell-columns`, `title-strip`, `workbench`, `composer*`, `inline-annotations`) to verify the Notion surface system and solid geometry.
