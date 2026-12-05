# Consolidate Markdown Rendering onto `LokiMarkdown` (`streamdown`)

## Problem
- Assistant messages use `streamdown`, while static markdown surfaces (`UserMarkdown`, `DocumentViewerSheet`, `SuggestionCard`, agent `Prose`, and mobile `FilePage`) use `react-markdown`.
- Each call site configures `urlTransform`, `rehypePlugins`, and `components` independently.
- `streamdown`'s `defaultRehypePlugins.harden` (`rehype-harden`) hardcodes `file:` in `blockedProtocols` and blocks relative local links (`DEPLOY.md`, `docs/plan.md`), rendering them as `DEPLOY.md [blocked]` even though `withFileProtocol` allowed `file` in `rehype-sanitize`.
- Several `react-markdown` sites also omitted `lokiUrlTransform`, causing `file://` links to be stripped.

## Plan
1. Create a single entry point [`app/src/chat/markdown.tsx`](../../app/src/chat/markdown.tsx) exporting `LokiMarkdown` (built on `streamdown`, defaulting `mode="static"`), `MarkdownImage`, `MarkdownLink`, and `isRemoteImage`, and remove `app/src/chat/markdown-image.tsx`.
2. Replace `rehype-harden` in `LOKI_REHYPE_PLUGINS` with a Loki rehype link/image filter (`rehypeNormalizeWindowsPaths` + `sanitize` allowing `file` + `rehypeLokiLinks`) that preserves valid local `parseDocumentHref` targets (including `file://`, relative paths, `~/...`, and Windows drive paths), allows safe external links (`http:`, `https:`, `mailto:`, `irc:`, `ircs:`, `xmpp:`) with `target="_blank" rel="noopener noreferrer"`, and neutralizes disallowed URLs (`javascript:`, `data:`, `vbscript:`, remote `file://host/...`) into plain `<span>` elements without `[blocked]`.
3. Migrate all 6 call sites (`message-entry.tsx`, `thought.tsx`, `document-viewer.tsx`, `suggestion-card.tsx`, `agents/bits.tsx`, `phone/agent-page.tsx`) to `<LokiMarkdown>`.
4. Update Vite chunk splitting in `app/vite.config.ts` and remove direct `react-markdown` and `remark-gfm` dependencies from `package.json` / `bun.lock`.
5. Add end-to-end rendering and import-boundary tests in `test/markdown.test.ts` and update imports in `test/markdown-image.test.ts` and `test/document-viewer.test.ts`.
6. Verify with `format:check`, `lint`, `typecheck`, `test`, `test:node`, `build:app`, `build:mod`, and `smoke`.
