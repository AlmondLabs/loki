# Built-in Document Viewer (v1 — Large Overlay Sheet)

## Goal

Open local Markdown, text, and code links written or attached in a chat inside a large overlay sheet in loki instead of forwarding them to an external browser tab.

## Decisions

1. **Large overlay `Sheet`, not a split pane:** Opening a document in a side-by-side split pane would make both the chat and document too narrow to read. Desktop opens a large overlay `Sheet` (`min(960px, calc(100vw - 64px))` wide, `86vh` tall, `5vh` top); Phone uses the native bottom `Sheet` (`placement="bottom"`).
2. **Daemon-served `chat_file_read` (`PHONE`, `BY_CHAT`):** File reads go through loki's daemon over `/ws` rather than Electron-only IPC, so Desktop, browser tabs, Phone over LAN, and paired Macs all read from the chat's home Mac. Reads are canonicalized with `realpath` and restricted to the chat's working folder (`cwd`), the agent's memory and shared memory, uploads, the chat's `tool-results`, or paths explicitly referenced in that chat's messages or tool calls.
3. **v1 file scope (Markdown, text, and code):** Markdown defaults to a rendered Preview (with `#heading` anchors, frontmatter stripped, and relative document-to-document navigation with Back/Forward) and toggles to raw Source. Plain text, code, and `.html`/`.htm` open as numbered monospaced Source with `#L` / `#L10-L20` line-range highlighting. Binary files and v3-deferred formats (PDFs, images, rendered HTML) display a clean notice with **Show in Folder** on desktop.
4. **Live updates & link safety:** Streamdown's sanitize `href` allowlist and `react-markdown`'s URL transform explicitly allow `file:` so local links reach `MarkdownLink` instead of being stripped or handed to `openExternal()`. The viewer auto-refreshes when the source chat finishes a turn and preserves scroll position.
5. **Phased roadmap:**
   - **v1 (this PR):** Large overlay sheet viewer, `chat_file_read` frame, Markdown Preview/Source, `#L` and `#heading` anchors, relative link navigation, auto-refresh, Copy, and Show in Folder.
   - **v2:** Inline text annotations inside the Document Viewer feeding comments back into the chat draft.
   - **v3:** In-viewer rendering for PDFs, local images, and HTML previews.
