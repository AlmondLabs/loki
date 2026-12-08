# Notion Editorial UI Pass (De-Slack Desktop Workspace)

Date: 2026-12-08

## Goal

Eliminate remaining Slack, iMessage, and Apple Mail structural patterns across loki's desktop workspace so chat threads, navigation chrome, lists, and proposals read and behave like a cohesive Notion workspace.

## Decisions

- **Left-aligned editorial prompt & command blocks:** Replace right-aligned user bubbles and right-aligned slash-command rows with full-width left-aligned Notion callout blocks along one `max-w-3xl` reading spine (`You` + timestamp + inline copy action), and move the assistant's copy control from the right gutter to a quiet inline bottom-left action row.
- **Scrollable Notion Document Page Header with inline-editable properties:** Render a scrollable document header at the top of chat threads with the agent's avatar, an inline-editable `text-2xl` title, and a 2-column property table (`Agent`, `Folder`, `Purpose`, `Labels`, `Linked`) with click-to-edit values and inline `+ Add Label` / `Add a purpose…` controls instead of forcing sidebar modals.
- **Calmer timeline chrome, Flow comments, and `Work` tabs:** Replace bisecting `DayMarker` rules and bright blue `NewMarker` bars with quiet timestamp metadata and subtle hairlines, remove boxy badges from `AgentTurn`, turn `Work` step filters into borderless underline tabs, and soften Flow comment threads to compact 24px avatar grids with warm Notion mention tints.
- **Workspace sidebar hierarchy & streamlined list chrome:** Anchor the workspace brand (`L` + `loki`) at the top of the sidebar above Search and New Chat, leave Settings in the footer, collapse the middle list's search field behind a `Filter List` toggle on demand, surface a `Show List` / `Hide List` toggle in pane and list headers, and fold Goals discovery into the list header action bar.
- **Calm presence, unread weight, and flush dock proposals:** Tone `.loki-list-row-live` down from pulsing green to a quiet monochrome dot, soften unread list rows from `font-bold` to `font-semibold`, style offscreen `Needs you` list jump pills as matte Notion surface pills, and render docked approval/question/reply proposals as flush matte callouts cleanly distinct from the elevated composer card.
