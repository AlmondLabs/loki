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
- **Docked sidebar & solid Electron window:** Expanded 240px Notion workspace sidebar default (`DEFAULTS.rail = false`, `SIDEBAR_DEFAULT = 240`, `SIDEBAR_MAX = 320`, `LIST_DEFAULT = 280`, `SIDEBAR_INSET = 0`) with Workspace Header (`L` monogram + `loki` + New Chat compose button), Search `⌘K` quick action, collapsible rotating-chevron sections, and pinned Settings footer (`SidebarFooter`). Electron macOS `BrowserWindow` renders solid (`backgroundColor: "#191919"`, `titleBarStyle: "hidden"`, zero `transparent` / `vibrancy`).
- **Solid 44px Notion topbar & underline tabs:** Replaced Apple's floating translucent header + negative-offset scroll-under with a solid `min-h-11` (`44px`) hairline-bottom Notion topbar (`Chats / Agent / Chat Title` breadcrumb) and underline active view tabs (`border-bottom-color: var(--loki-fg)`).
- **Notion document canvas & editorial blocks:** Added a scrollable Notion Document Page Header at the top of chat threads (leading avatar + `text-2xl` H1 title + 2-column Agent/Labels/About/Linked property table with rectangular `rounded-sm` tags), converted user messages into full-width left-aligned Notion callout prompt blocks (`You` + timestamp + hover copy), and converted `Work` stretches into Notion toggle blocks (`ChevronRightIcon` rotating `90deg` + indented left-border panel).
- **Unified 2-tier Notion AI composer card:** Replaced external `+` button + capsule with a unified `rounded-xl border surface` Notion AI card containing the textarea above an integrated `data-composer-bar` row (internal `+` Attach, Model switcher, Permission mode switcher, Suggestions, Dictate, and Send/Stop) on both desktop and phone.
- **Database view tabs, Quick Find (`⌘K`), & Settings:** Converted `FilterPills` to horizontal underline database view tabs with icon + label, updated `⌘K` Quick Find with an `Esc` keycap and `bg-loki-panel` footer, and switched Settings navigation to monochrome Notion icons with crisp bordered segmented controls.
- **Tests:** Keep all scale and AA contrast fences intact (`test/tokens.test.ts`), and update look tests (`shell-look`, `phone-look`, `chat-look`, `desktop-windows`, `shell-columns`, `title-strip`, `workbench`, `composer*`, `inline-annotations`) to verify the Notion surface system and solid geometry.
