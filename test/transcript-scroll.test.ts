import { describe, expect, test } from "bun:test";
import { keepReading, putBackAfterReveal } from "../app/src/item/use-keep-place.ts";

function thread(heights: number[], scrollTop: number) {
  const view = { top: 100 };
  const rows = heights.map((h) => ({ h, isConnected: true }));
  const contentTop = (i: number) => rows.slice(0, i).reduce((n, r) => n + r.h, 0);
  const el = {
    scrollTop,
    getBoundingClientRect: () => ({ top: view.top }),
    querySelectorAll: () =>
      rows.map((r, i) => ({
        isConnected: true,
        getBoundingClientRect: () => ({ top: view.top + contentTop(i) - el.scrollTop, bottom: view.top + contentTop(i) + r.h - el.scrollTop }),
      })),
  };
  return { el: el as unknown as HTMLElement, rows, raw: el };
}

describe("the chat keeps the row being read in place (WebKit has no scroll anchoring)", () => {
  test("a picture loading above the row being read moves the offset by its height", () => {
    const t = thread([100, 100, 100, 100], 250);
    const was = keepReading(t.el, null);
    expect(was?.offset).toBe(-50);
    t.rows[0].h += 160;
    const now = keepReading(t.el, was);
    expect(t.raw.scrollTop).toBe(410);
    expect(now?.offset).toBe(-50);
  });

  test("the reader's own scroll is not undone, even when a picture loads in the same moment", () => {
    const t = thread([100, 100, 100, 100], 250);
    const was = keepReading(t.el, null);
    t.raw.scrollTop = 200;
    t.rows[0].h += 160;
    keepReading(t.el, was);
    expect(t.raw.scrollTop).toBe(360);
  });

  test("a row that grows below the one being read changes nothing", () => {
    const t = thread([100, 100, 100, 100], 250);
    const was = keepReading(t.el, null);
    t.rows[3].h += 160;
    keepReading(t.el, was);
    expect(t.raw.scrollTop).toBe(250);
  });
});

describe("the phone's thread keeps your place once when older rows come in above", () => {
  test("the scroll the reveal makes is not taken for content moving, so the offset moves once", () => {
    const t = thread([100, 100, 100, 100], 250);
    const reading = keepReading(t.el, null);
    t.rows.unshift({ h: 400, isConnected: true });
    Object.defineProperty(t.raw, "scrollHeight", { get: () => t.rows.reduce((n, r) => n + r.h, 0), configurable: true });
    const now = putBackAfterReveal(t.el, { top: 250, height: 400 });
    expect(t.raw.scrollTop).toBe(650);
    keepReading(t.el, now);
    expect(t.raw.scrollTop).toBe(650);
    expect(reading?.offset).toBe(now?.offset);
  });
});
