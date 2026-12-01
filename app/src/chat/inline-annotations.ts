export interface InlineAnnotation {
  id: string;
  messageKey: string;
  quote: string;
  prefix: string;
  suffix: string;
  comment: string;
}

export type QuoteTarget = Pick<InlineAnnotation, "quote" | "prefix" | "suffix">;

export interface QuoteExtraction {
  quote: string;
  prefix: string;
  suffix: string;
  start: number;
  end: number;
}

export interface RectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
}

const DEFAULT_CONTEXT_CHARS = 32;
const VIEWPORT_MARGIN = 12;
const ANCHOR_GAP = 8;

export function normalizeSelectionQuote(raw: string): string {
  return raw.replace(/\r\n/g, "\n").trim();
}

export function extractQuoteAtOffsets(fullText: string, rawStart: number, rawEnd: number, contextChars = DEFAULT_CONTEXT_CHARS): QuoteExtraction | null {
  const from = Math.max(0, Math.min(rawStart, fullText.length));
  const to = Math.max(0, Math.min(rawEnd, fullText.length));
  if (to <= from) return null;

  const rawSlice = fullText.slice(from, to);
  if (!rawSlice.trim()) return null;

  const leading = rawSlice.length - rawSlice.trimStart().length;
  const trailing = rawSlice.length - rawSlice.trimEnd().length;
  const start = from + leading;
  const end = to - trailing;
  const quote = normalizeSelectionQuote(fullText.slice(start, end));
  if (!quote) return null;

  const prefix = fullText.slice(Math.max(0, start - contextChars), start);
  const suffix = fullText.slice(end, Math.min(fullText.length, end + contextChars));
  return { quote, prefix, suffix, start, end };
}

function boundaryMatchScore(fullText: string, start: number, end: number, prefix: string, suffix: string): number {
  let score = 0;
  const prefixMax = Math.min(prefix.length, start);
  for (let i = 1; i <= prefixMax; i++) {
    if (fullText[start - i] === prefix[prefix.length - i]) score += 1;
    else break;
  }
  const suffixMax = Math.min(suffix.length, fullText.length - end);
  for (let i = 0; i < suffixMax; i++) {
    if (fullText[end + i] === suffix[i]) score += 1;
    else break;
  }
  return score;
}

export function locateQuoteOffsets(fullText: string, target: QuoteTarget): { start: number; end: number } | null {
  if (!target.quote) return null;

  const matches: number[] = [];
  let cursor = 0;
  while (cursor <= fullText.length - target.quote.length) {
    const idx = fullText.indexOf(target.quote, cursor);
    if (idx < 0) break;
    matches.push(idx);
    cursor = idx + 1;
  }

  if (matches.length === 0) return null;
  if (matches.length === 1) {
    const start = matches[0];
    return { start, end: start + target.quote.length };
  }

  let bestStart = matches[0];
  let bestScore = -1;
  for (const start of matches) {
    const end = start + target.quote.length;
    const score = boundaryMatchScore(fullText, start, end, target.prefix, target.suffix);
    if (score > bestScore) {
      bestScore = score;
      bestStart = start;
    }
  }
  return { start: bestStart, end: bestStart + target.quote.length };
}

export function formatAnnotatedMessage(annotations: readonly InlineAnnotation[], note = ""): string {
  const trimmedNote = note.trim();
  if (annotations.length === 0) return trimmedNote;

  const blocks = annotations.map((annotation) => {
    const quoted = normalizeSelectionQuote(annotation.quote)
      .split("\n")
      .map((line) => (line ? `> ${line}` : ">"))
      .join("\n");
    const comment = annotation.comment.trim();
    return comment ? `${quoted}\n\n${comment}` : quoted;
  });

  const body = blocks.join("\n\n");
  return trimmedNote ? `${body}\n\n---\n\n${trimmedNote}` : body;
}

export function quotePreview(quote: string, maxChars = 72): string {
  const collapsed = quote.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export function popoverPosition(
  anchor: RectBox,
  box: { width: number; height: number },
  viewport: { width: number; height: number },
): { left: number; top: number; placement: "above" | "below" } {
  const center = anchor.left + anchor.width / 2 - box.width / 2;
  const maxLeft = Math.max(VIEWPORT_MARGIN, viewport.width - box.width - VIEWPORT_MARGIN);
  const left = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(center, maxLeft)));

  const aboveTop = anchor.top - box.height - ANCHOR_GAP;
  if (aboveTop >= VIEWPORT_MARGIN) {
    return { left, top: Math.round(aboveTop), placement: "above" };
  }

  const maxTop = Math.max(VIEWPORT_MARGIN, viewport.height - box.height - VIEWPORT_MARGIN);
  const belowTop = Math.max(VIEWPORT_MARGIN, Math.min(anchor.bottom + ANCHOR_GAP, maxTop));
  return { left, top: Math.round(belowTop), placement: "below" };
}

interface TextSpan {
  node: Text;
  start: number;
  end: number;
}

function collectTextSpans(container: Element): { fullText: string; spans: TextSpan[] } {
  const walker = container.ownerDocument.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const spans: TextSpan[] = [];
  const parts: string[] = [];
  let offset = 0;

  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const textNode = current as Text;
    const text = textNode.data;
    if (!text.length) continue;
    const start = offset;
    const end = start + text.length;
    spans.push({ node: textNode, start, end });
    parts.push(text);
    offset = end;
  }

  return { fullText: parts.join(""), spans };
}

function resolvePointOffset(container: Element, spans: readonly TextSpan[], fullTextLength: number, targetNode: Node, targetOffset: number): number | null {
  if (targetNode !== container && !container.contains(targetNode)) return null;

  if (targetNode.nodeType === Node.TEXT_NODE) {
    const span = spans.find((s) => s.node === targetNode);
    if (!span) return null;
    return span.start + Math.max(0, Math.min(targetOffset, span.end - span.start));
  }

  if (targetOffset < targetNode.childNodes.length) {
    const refChild = targetNode.childNodes[targetOffset];
    for (const span of spans) {
      if (span.node === refChild || refChild.contains(span.node)) return span.start;
      if (refChild.compareDocumentPosition(span.node) & Node.DOCUMENT_POSITION_FOLLOWING) return span.start;
    }
    return fullTextLength;
  }

  let lastInside: TextSpan | null = null;
  for (const span of spans) {
    if (targetNode === span.node || targetNode.contains(span.node)) lastInside = span;
  }
  if (lastInside) return lastInside.end;

  for (const span of spans) {
    if (targetNode.compareDocumentPosition(span.node) & Node.DOCUMENT_POSITION_FOLLOWING) return span.start;
  }
  return fullTextLength;
}

export function extractTextQuote(container: Element, range: Range): { quote: string; prefix: string; suffix: string } | null {
  if (range.collapsed) return null;
  const { fullText, spans } = collectTextSpans(container);
  if (!fullText) return null;

  const rawStart = resolvePointOffset(container, spans, fullText.length, range.startContainer, range.startOffset);
  const rawEnd = resolvePointOffset(container, spans, fullText.length, range.endContainer, range.endOffset);
  if (rawStart === null || rawEnd === null) return null;

  const extracted = extractQuoteAtOffsets(fullText, rawStart, rawEnd);
  if (!extracted) return null;
  return { quote: extracted.quote, prefix: extracted.prefix, suffix: extracted.suffix };
}

export function findQuoteRange(container: Element, target: QuoteTarget): Range | null {
  const { fullText, spans } = collectTextSpans(container);
  if (!fullText || spans.length === 0) return null;

  const offsets = locateQuoteOffsets(fullText, target);
  if (!offsets) return null;

  const startSpan = spans.find((s) => offsets.start >= s.start && offsets.start < s.end);
  const endSpan = spans.find((s) => offsets.end > s.start && offsets.end <= s.end);
  if (!startSpan || !endSpan) return null;

  const range = container.ownerDocument.createRange();
  range.setStart(startSpan.node, offsets.start - startSpan.start);
  range.setEnd(endSpan.node, offsets.end - endSpan.start);
  return range;
}
