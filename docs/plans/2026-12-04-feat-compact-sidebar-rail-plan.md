# Compact 48 px Glass Sidebar Rail & List Header Source Switcher

## Goal

Reclaim 172 px of horizontal space (`236 px → 64 px`) by defaulting the leftmost sidebar to a 48 px Liquid Glass icon rail sitting cleanly below the macOS traffic lights (`top: 52`), while moving each place's sub-sources into a clickable source switcher in its list header.

## Decisions

1. **Compact 48 px icon rail by default (`SIDEBAR_RAIL = 48`):** The leftmost glass panel defaults to a 48 px icon rail (`rail: true` in `loki.desktop.column`) displaying the five places (`Chats`, `Flow`, `Goals`, `Agents`, `Learn`) as icon buttons with waiting counts, tooltips, and the live agent indicator. On macOS desktop, the rail starts below the traffic-light row (`top: 52`) and `railLeadRoom` shifts the adjacent header title clear of the green zoom button (`92 px`).
2. **Toggle between Compact Rail and Full Sidebar (`⌃⌘S` / `Ctrl B`):** Pressing `⌃⌘S` (or the expand/collapse button at the foot of the rail / top of the full sidebar) toggles between Compact Rail (`48 px`) and Full Sidebar (`200–300 px`). When the window is too narrow for the full sidebar beside the list and 480 px detail, `⌃⌘S` peeks the full sidebar as an overlay while leaving the rail and list behind it. On very narrow browser viewports (`< 804 px` with a list), the rail hides completely and list headers indent past traffic lights via `sidebarLeadRoom`.
3. **List header source switcher (`ListSourcesProvider`):** Sub-sources (`All Chats`/`Pinned`/`Archived`, Flow lanes, Agents + `New Agent`, Goals views + `New Goal`, Learn views) live in a clickable pop-up menu on each place's `ListBar` header (native AppKit `popUpMenu` on macOS desktop, Base UI `DrawnMenu` elsewhere). In `Agents`, the switcher displays the selected agent's name (`friday ⌄`) with the active page (`Chats`, `Memory`, `Changes`, `Skills`) on the subline below it.
