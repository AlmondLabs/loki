# Unified File Preview Viewer for Chat and Flow

Date: 2026-12-21

## Problem

Loki had two separate file-viewer implementations:
- `DocumentViewerSheet` (`app/src/chat/document-viewer.tsx`) handled local workspace Markdown and code links via `chat_file_read`, but returned `"Preview for this file type isn't supported yet"` for every binary file (PDFs, images, audio, video, Office docs) with only **Show in Folder**.
- `OutsideAttachmentViewer` (`app/src/workspace/outside-attachment-viewer.tsx`) handled Flow attachments via `/outside-files/<key>` with inline image zoom, PDF preview, audio/video playback, Quick Look, Open in App, and Save As / Download.

Additionally, two follow-up issues remained from PR #446:
- `useOutsideAttachment` depended on unstable `prepare` and `onClose` callbacks, causing open Flow attachments to abort and re-fetch whenever `OutsideThread` re-rendered on a poll tick.
- `outsideFileRoute` sent `Content-Security-Policy: default-src 'none'; sandbox` on `application/pdf`, which can block standalone browser/mobile **Open PDF** tabs.

## Plan

1. **Shared preview & actions module (`app/src/chat/file-preview.tsx`)**
   - Extract `viewerKindOf`, `StagedFilePreview` (`ImagePreview`, `PdfPreview`, `AudioPreview`, `VideoPreview`, `RemoteTextPreview`, `TextPreview`, `OtherPreview`), `FileFormatControls`, and `FileActionControls`.
   - Wire both `DocumentViewerSheet` and `OutsideAttachmentViewer` to the shared module while keeping each surface's distinct header chrome (Back/Forward, Refresh, `#L` anchors, and relative doc links for chat; Prev/Next and external provider link for Flow).
2. **Stage binary chat files via `OutsideFiles` and `/outside-files/<key>`**
   - Add `mimeTypeForPath` in `core/document-links.ts` and include `mime_type` on binary `readChatFile` replies (`daemon/chat-files.ts`).
   - Add `~/.loki/outside-files/chat/<conversationId>` to `allowedRoots` in `daemon/chat-backend.ts` so attachments saved by agent tools in freshly handed-off chats (`cwd: ""`) are always openable.
   - Add `OutsideFiles.stageLocal` (`mod/outside-files.ts`, 25 MB cap, reusing the 200 MB / 7-day cache) and stage binary `chat_file_read` responses in `mod/frames/chat.ts`, stripping `staged_path` for paired phones and remote peers.
3. **PR #446 follow-up fixes**
   - Wrap `prepare` and `onClose` with `useEffectEvent` in `useOutsideAttachment`.
   - Send `Content-Security-Policy: default-src 'none'` (without `sandbox`) for inline `application/pdf` responses in `outsideFileRoute`, while keeping `default-src 'none'; sandbox` + `application/octet-stream` + `Content-Disposition: attachment` for scriptable types (`html`, `svg`, `js`, `xml`).
4. **Docs & Tests**
   - Update `docs/manual.md`, `test/outside-files.test.ts`, `test/chat-files.test.ts`, and `test/document-viewer.test.ts`.
   - Verify with `bun run verify` and `react-doctor`.
