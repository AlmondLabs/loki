import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Timeline } from "../app/src/item/timeline.tsx";
import { CHUNK, WINDOW, anchorTop, findStart, keepStart, openStart, revealStart, threadId } from "../app/src/chat/transcript-window.ts";
import { clockLabel, dayLabel, formattersBuilt } from "../app/src/shared/thread.ts";
import type { TranscriptRow } from "../core/attention/transcript.ts";

const T0 = Date.parse("2026-09-20T08:00:00Z");
const thread = (n: number): TranscriptRow[] =>
  Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `message ${i}`, at: new Date(T0 + i * 60_000).toISOString() }));
const people = { user: { name: "You" }, assistant: { name: "ira" } };
const rowsIn = (html: string) => html.match(/data-row="(user|assistant|tool|event)"/g)?.length ?? 0;

describe("the transcript window", () => {
  test("a 420-row thread opens on its newest WINDOW rows, and a short one on all of them", () => {
    expect(WINDOW).toBeLessThanOrEqual(60);
    expect(openStart(420)).toBe(420 - WINDOW);
    expect(openStart(30)).toBe(0);
    const rows = thread(420);
    const html = renderToStaticMarkup(createElement(Timeline, { rows, layout: { people } }));
    expect(rowsIn(html)).toBe(WINDOW);
    expect(html).toContain("message 419");
    expect(html).not.toContain("message 0<");
  });

  test("scrolling near the top computes the reveal window cleanly down to zero", () => {
    expect(revealStart(360)).toBe(360 - CHUNK);
    expect(revealStart(10)).toBe(0);
    expect(revealStart(0)).toBe(0);
  });

  test("the scroll offset moves by what was added above, so the row being read stays put", () => {
    expect(anchorTop(40, 5000, 8200)).toBe(3240);
    expect(anchorTop(0, 5000, 5000)).toBe(0);
  });

  test("the window keeps its start as rows arrive, and a shorter thread still shows its newest rows", () => {
    expect(keepStart(300, 421, null)).toBe(300);
    expect(keepStart(360, 30, null)).toBe(0);
    expect(keepStart(360, 420, 100)).toBeLessThanOrEqual(100);
  });

  test("another thread is another window: the first row names the thread", () => {
    const a = thread(3);
    expect(threadId(a)).toBe(threadId([...a, { role: "user", text: "more" }]));
    expect(threadId(a)).not.toBe(threadId([{ role: "user", text: "elsewhere" }, ...a]));
    expect(threadId(undefined)).toBe("");
  });
});

describe("the New line with a window", () => {
  test("an unread row older than the window pulls the window up to it, so the line is drawn", () => {
    const rows = thread(420);
    const dividerAt = 120;
    expect(openStart(rows.length, dividerAt)).toBeLessThanOrEqual(dividerAt);
    const html = renderToStaticMarkup(createElement(Timeline, { rows, layout: { people, dividerAt } }));
    expect(html).toContain("New");
    expect(renderToStaticMarkup(createElement(Timeline, { rows, layout: { people } }))).not.toContain('aria-label="New since you last looked"');
  });
});

describe("find with a window", () => {
  test("a word only an old row holds moves the window's start to that row", () => {
    const rows = thread(420);
    rows[12] = { ...rows[12], text: "the **zebra** crossing" };
    const start = openStart(rows.length);
    expect(findStart(rows, start, "zebra")).toBe(12);
    expect(findStart(rows, start, "Zebra crossing")).toBe(12);
    expect(findStart(rows, start, "message 419")).toBe(start);
    expect(findStart(rows, start, "nowhere at all")).toBe(start);
    expect(findStart(rows, start, "  ")).toBe(start);
  });

  test("an event's summary is found too", () => {
    const rows = thread(200);
    rows[5] = { role: "event", text: "chat activity", summary: "the aardvark event ran" };
    expect(findStart(rows, 140, "aardvark")).toBe(5);
  });
});

describe("the clock and day formatters", () => {
  const Real = Intl.DateTimeFormat;
  afterEach(() => {
    Intl.DateTimeFormat = Real;
  });
  test("are built once, not per message", () => {
    let built = 0;
    const Counting = function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
      built++;
      return new Real(...args);
    } as unknown as typeof Intl.DateTimeFormat;
    Counting.supportedLocalesOf = Real.supportedLocalesOf.bind(Real);
    Intl.DateTimeFormat = Counting;
    const now = Date.parse("2026-09-23T12:00:00Z");
    const first = {
      clock: clockLabel(new Date(now).toISOString()),
      week: dayLabel("2026-09-20T12:00:00Z", now),
      month: dayLabel("2026-08-03T12:00:00Z", now),
      year: dayLabel("2025-01-02T12:00:00Z", now),
    };
    const once = built;
    for (let i = 0; i < 200; i++) {
      clockLabel(new Date(now - i * 60_000).toISOString());
      dayLabel(new Date(now - i * 86_400_000).toISOString(), now);
    }
    expect(built).toBe(once);
    expect(formattersBuilt()).toBeGreaterThan(0);
    expect(formattersBuilt()).toBeLessThanOrEqual(4);
    expect(first.clock).toBe(new Date(now).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }));
    expect(first.week).toBe(new Date("2026-09-20T12:00:00Z").toLocaleDateString("en-GB", { weekday: "long" }));
    expect(first.month).toBe(new Date("2026-08-03T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }));
    expect(first.year).toBe(new Date("2025-01-02T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }));
  });
});
