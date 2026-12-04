# Compact 80 px Glass Sidebar Rail & List Header Source Switcher

## Goal

Reclaim 140 px of horizontal space (`236 px → 96 px`) by defaulting the leftmost sidebar to an 80 px Liquid Glass icon-and-label rail that encloses macOS traffic lights (`x: 20..74` inside `left: 8, width: 80`), while moving each place's sub-sources into a clickable source switcher in its list header.

## Decisions

1. **Compact 80 px rail by default (`SIDEBAR_RAIL = 80`):** The leftmost glass panel defaults to an 80 px rail (`rail: true` in `loki.desktop.column`) displaying the five places (`Chats`, `Flow`, `Goals`, `Agents`, `Learn`) as vertical icon + label buttons with waiting counts and the live agent indicator. At 80 px wide (`left: 8`), the panel clears and encloses the macOS traffic lights (`x: 20..74`) without clipping.
2. **Toggle between Compact Rail and Full Sidebar (`⌃⌘S` / `Ctrl B`):** Pressing `⌃⌘S` (or the expand/collapse button at the foot of the rail / top of the full sidebar) toggles between Compact Rail (`80 px`) and Full Sidebar (`200–300 px`). When the window is too narrow for the full sidebar beside the list and 480 px detail, `⌃⌘S` peeks the full sidebar as an overlay while leaving the rail and list behind it. On very narrow browser viewports (`< 836 px` with a list), the rail hides completely and list headers indent past traffic lights via `sidebarLeadRoom`.
3. **List header source switcher (`ListSourcesProvider`):** Sub-sources (`All Chats`/`Pinned`/`Archived`, Flow lanes, Agents + `New Agent`, Goals views + `New Goal`, Learn views) live in a clickable pop-up menu on each place's `ListBar` header (native AppKit `popUpMenu` on macOS desktop, Base UI `DrawnMenu` elsewhere). In `Agents`, the switcher displays the selected agent's name (`friday ⌄`) with the active page (`Chats`, `Memory`, `Changes`, `Skills`) on the subline below it.
