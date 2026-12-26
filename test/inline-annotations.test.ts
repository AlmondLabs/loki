import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TranscriptRow } from "../core/attention/transcript.ts";
import {
  extractQuoteAtOffsets,
  formatAnnotatedMessage,
  locateQuoteOffsets,
  popoverPosition,
  quotePreview,
  type InlineAnnotation,
} from "../app/src/chat/inline-annotations.ts";
import { AnnotationTray } from "../app/src/chat/inline-annotations-ui.tsx";
import { ChatMessage } from "../app/src/item/message-entry.tsx";

const ann = (over: Partial<InlineAnnotation> = {}): InlineAnnotation => ({
  id: "ann-1",
  messageKey: "r-1",
  quote: "migrate all three tables in one release",
  prefix: "We should ",
  suffix: " right away.",
  comment: "Too risky — split into two steps.",
  ...over,
});

describe("inline annotations model and anchoring", () => {
  test("extractQuoteAtOffsets trims outer whitespace while keeping exact prefix/suffix offsets", () => {
    const full = "Hello world. We should  migrate all three tables  tomorrow morning.";
    const rawStart = full.indexOf("  migrate");
    const rawEnd = full.indexOf("tomorrow");
    const extracted = extractQuoteAtOffsets(full, rawStart, rawEnd, 12);
    expect(extracted).toEqual({
      quote: "migrate all three tables",
      prefix: " We should  ",
      suffix: "  tomorrow m",
      start: full.indexOf("migrate"),
      end: full.indexOf("  tomorrow"),
    });
    expect(extractQuoteAtOffsets("   \n\t  ", 0, 7)).toBeNull();
    expect(extractQuoteAtOffsets("abc", 2, 2)).toBeNull();
  });

  test("locateQuoteOffsets finds exact matches and disambiguates repeated substrings via prefix and suffix", () => {
    const full = "First step: run tests locally.\nSecond step: run tests in CI before merge.";
    const first = locateQuoteOffsets(full, {
      quote: "run tests",
      prefix: "First step: ",
      suffix: " locally.",
    });
    const second = locateQuoteOffsets(full, {
      quote: "run tests",
      prefix: "Second step: ",
      suffix: " in CI",
    });
    expect(first).toEqual({ start: full.indexOf("run tests"), end: full.indexOf("run tests") + "run tests".length });
    expect(second).toEqual({ start: full.lastIndexOf("run tests"), end: full.lastIndexOf("run tests") + "run tests".length });
    expect(locateQuoteOffsets(full, { quote: "missing span", prefix: "", suffix: "" })).toBeNull();
  });

  test("formatAnnotatedMessage renders single, multi-line, batched quotes and trailing note", () => {
    expect(formatAnnotatedMessage([], "  just a note  ")).toBe("just a note");
    expect(formatAnnotatedMessage([ann()])).toBe("> migrate all three tables in one release\n\nToo risky — split into two steps.");

    const formatted = formatAnnotatedMessage(
      [ann({ quote: "Line one\r\n\r\nLine two", comment: "Tighten both." }), ann({ id: "ann-2", quote: "Verbose section", comment: "Cut this." })],
      "Update the plan with these changes.",
    );
    expect(formatted).toBe(
      ["> Line one\n>\n> Line two\n\nTighten both.", "> Verbose section\n\nCut this.", "---", "Update the plan with these changes."].join("\n\n"),
    );
  });

  test("quotePreview collapses whitespace and truncates cleanly", () => {
    expect(quotePreview("  hello \n  world  ")).toBe("hello world");
    expect(quotePreview("a".repeat(20), 10)).toBe("aaaaaaaaa…");
  });

  test("popoverPosition places above by default, flips near the top edge, and clamps horizontally", () => {
    expect(popoverPosition({ left: 400, top: 300, right: 500, bottom: 320, width: 100 }, { width: 320, height: 152 }, { width: 1000, height: 800 })).toEqual({
      left: 290,
      top: 140,
      placement: "above",
    });

    expect(popoverPosition({ left: 10, top: 40, right: 60, bottom: 60, width: 50 }, { width: 320, height: 152 }, { width: 1000, height: 800 })).toEqual({
      left: 12,
      top: 68,
      placement: "below",
    });

    expect(popoverPosition({ left: 950, top: 300, right: 990, bottom: 320, width: 40 }, { width: 320, height: 152 }, { width: 1000, height: 800 }).left).toBe(
      668,
    );
  });
});

describe("inline annotations UI markup", () => {
  test("AnnotationTray renders empty when none, singular without Clear All, and plural with Clear All", () => {
    expect(renderToStaticMarkup(createElement(AnnotationTray, { annotations: [], onEdit: () => {}, onRemove: () => {}, onClear: () => {} }))).toBe("");

    const one = renderToStaticMarkup(
      createElement(AnnotationTray, {
        annotations: [ann()],
        onEdit: () => {},
        onRemove: () => {},
        onClear: () => {},
      }),
    );
    expect(one).toContain("surface border shadow-panel");
    expect(one).toContain("rounded-xl");
    expect(one).toContain("1 inline comment");
    expect(one).toContain("“migrate all three tables in one release”");
    expect(one).toContain("Too risky");
    expect(one).not.toContain("Clear All");

    const two = renderToStaticMarkup(
      createElement(AnnotationTray, {
        annotations: [ann(), ann({ id: "ann-2", quote: "Second quote", comment: "Second fix" })],
        onEdit: () => {},
        onRemove: () => {},
        onClear: () => {},
      }),
    );
    expect(two).toContain("2 inline comments");
    expect(two).toContain("Clear All");
    expect(two).toContain("Second fix");
  });

  test("ChatMessage marks completed assistant responses with data-annotate-key and omits it while streaming or on user messages", () => {
    const assistantRow: TranscriptRow = { role: "assistant", text: "Plan draft line one" };
    const userRow: TranscriptRow = { role: "user", text: "Please review" };

    const finalized = renderToStaticMarkup(createElement(ChatMessage, { row: assistantRow, last: true, streaming: false, arrived: false, messageKey: "r-4" }));
    expect(finalized).toContain('data-annotate-key="r-4"');

    const streaming = renderToStaticMarkup(createElement(ChatMessage, { row: assistantRow, last: true, streaming: true, arrived: false, messageKey: "r-4" }));
    expect(streaming).not.toContain("data-annotate-key");

    const user = renderToStaticMarkup(createElement(ChatMessage, { row: userRow, last: true, streaming: false, arrived: false, messageKey: "r-5" }));
    expect(user).not.toContain("data-annotate-key");
  });
});
