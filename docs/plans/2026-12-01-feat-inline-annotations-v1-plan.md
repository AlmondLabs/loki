# Inline text annotations on assistant responses (v1)

## Goal

Let the user select any span in a finalized assistant response on desktop, attach an inline comment, optionally batch several comments across the message or thread, see the annotated spans highlighted in place, review or edit them above the composer, and send everything together (or immediately with `⌘↵`) as one structured quoted-Markdown turn.

## Decisions

1. **Draft-scoped state, zero daemon protocol changes:** Annotations live on the client `Draft` object (`app/src/shared/drafts.ts`) keyed by chat. Submitting compiles them via `formatAnnotatedMessage()` into standard Markdown blockquotes followed by comments and an optional trailing note separated by `---`. Every engine, ACP backend, phone view, and `history_search` works automatically without wire changes.
2. **W3C `TextQuoteSelector` + `CSS.highlights`:** Anchoring stores `{ messageKey, quote, prefix, suffix }` where `prefix` and `suffix` are up to 32 characters of surrounding plain text. Repeated phrases disambiguate cleanly by scoring prefix/suffix overlap, and highlights render through the browser's `CSS.highlights` Custom Highlight API (`::highlight(loki-annotation)` / `::highlight(loki-annotation-active)`) without mutating React's Markdown DOM.
3. **Finalized assistant messages only:** `[data-annotate-key]` is emitted on completed assistant `MessageContent` elements (`!writing`), never while streaming, avoiding shifting offsets.
4. **Non-intrusive selection & fast single-turn shortcut:** Selecting text opens only a quiet floating **Comment** pill (never hijacking `⌘C`). Inside the comment popover, `↵` saves the comment to the batch tray above the composer and `⌘↵` sends immediately. Clicking a highlighted span or tray item re-opens the comment for editing or removal.
5. **Apple HIG & token compliance:** Uses `.loki-popover[data-grow]` and `.glass-strong` Liquid Glass surfaces, the unified accent blue wash (`--loki-brass-soft` / `--loki-accent-soft` / `--loki-accent`) rather than Slack yellow, frameless textarea inside the popover, `rounded-full` capsule buttons matching `ApprovalProposal`, `LAYER.panel`, Tailwind spacing steps (`0, 1, 2, 4, 8, 12, 16, 20, 24, 32, 48`), `--text-xs` / `--text-sm`, and `@media (hover: hover) and (pointer: fine)` hover rules.

## Non-goals (v1)

- No persistent post-send annotation cards or daemon storage metadata.
- No phone touch-selection toolbar (desktop only: `composer && !touch`).
- No automatic memory / policy extraction hook (deferred to v2 if v1 proves useful).
