# Flow Attachments & Agent Access

## Goal

Let people view, preview, and save attachments from Gmail, Slack, and Jira directly inside Flow (desktop and paired phone), surface Jira ticket-level and description attachments, and give agents Code Mode (`callers: ["tools"]`) access to Slack and Jira attachments alongside attachment metadata on Hand-off.

## Decisions

1. **Unified on-demand `OutsideFiles` cache + `/outside-files/` route (`mod/outside-files.ts`):**
   - Flow card reads stay fast: non-image attachments are downloaded on demand via `account_attachment_prepare` (`PHONE`, `BY_HOME`), deduplicated in flight, capped at 25 MB per file, and stored under `~/.loki/outside-files/<key>/` with a 200 MB / 7-day cache limit.
   - An authenticated HTTP route (`GET /outside-files/<key>`) on both loopback (`mod/server.ts`) and LAN (`mod/lan.ts`) serves bytes with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, forced `Content-Disposition: attachment` and `application/octet-stream` for active/scriptable content (HTML, SVG, JS, XML), and HTTP `Range` support for media playback.
2. **Credential-safe provider downloaders:**
   - **Gmail** reuses `GmailClient.attachment()` with a `part`-based fallback when Gmail rotates attachment IDs, and thumbnails image attachments within the existing 5-second card picture window.
   - **Slack** adds `SlackClient.downloadFile(fileId)` via `files.info`, validates `isFilesHost` before attaching `filesHeaders`, and handles 3xx redirects manually without forwarding Slack credentials to external CDNs.
   - **Jira** adds `JiraClient.downloadAttachment(id)` with `redirect: "manual"` so Basic Auth is never sent to CDN redirects, surfaces ticket-level and description attachments on `JiraCardTicket.attachments`, and fixes duplicate-filename resolution in `jiraCardView`.
3. **Electron shell Quick Look, Open, and Save (`desktop/`):**
   - `desktop/scheme.ts` allows `frame-src 'self' blob:` for inline PDF viewing and `http://127.0.0.1:*` in `media-src`.
   - `preview_file` (macOS `BrowserWindow.previewFile`), `open_file` (`shell.openPath`), and `save_file` (`dialog.showSaveDialog` + copy) strictly validate via `realpathSync` that the source file resides inside `~/.loki/outside-files/`.
4. **Tiered Flow viewer (`app/src/workspace/outside-attachment-viewer.tsx`):**
   - **Images:** full-resolution lightbox with zoom, keyboard/button prev-next navigation, Quick Look / Open / Save.
   - **PDFs:** slide-over `Sheet` rendering a fetched `blob:` URL inside an `<iframe>` (with phone fallback).
   - **Markdown / Text / Code:** slide-over `Sheet` reusing `LokiMarkdown` (Preview/Source tabs for Markdown), monospace source view, and Copy.
   - **Audio / Video:** inline `<audio>` / `<video>` controls.
   - **Other formats:** macOS Quick Look directly on desktop, or an informative file sheet with Open in App / Save As / Download / Open in Provider.
5. **Hand-off metadata & Code Mode tools:**
   - `fenceThread` includes an `Attachments:` list (name, type, size, ID/part, escaped with `inert`).
   - `slack_read` and `jira_read` include structured `attachments` metadata.
   - `slack_attachment` and `jira_attachment` are registered as Code Mode (`callers: ["tools"]`) tools with `readOnly: false` and `strangerText: true`.
   - When `path` is omitted (e.g. a freshly handed-off chat with `cwd: ""`), attachment tools save into a managed chat directory under `~/.loki/outside-files/chat/<chatId>/`.
