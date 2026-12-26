import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LabelPicker } from "../app/src/workspace/label-picker.tsx";
import { outsideItem } from "./fixtures/outside-item.ts";

const noop = () => {};
const picker = () =>
  createElement(LabelPicker, {
    item: outsideItem("Spring timetable"),
    labelsOf: () => Promise.resolve([]),
    onPick: () => Promise.resolve(null),
    onCancel: noop,
  });

describe("the label picker", () => {
  test("is a popover menu named in title case, with no heading of its own while the labels come", () => {
    const out = renderToStaticMarkup(picker());
    expect(out).toMatch(/class="loki-popover loki-label-menu[ "]/);
    expect(out).toContain('aria-label="Add a Label"');
    expect(out).toContain("Loading labels…");
    expect(out).not.toContain("add a label");
  });

  test("takes no room in the card: its slot above the moves collapses round it", () => {
    const src = readFileSync(join(import.meta.dirname, "..", "app", "src", "workspace", "outside-card.tsx"), "utf8");
    const slot = /export const CARD_PICKER_CLS =\s*"([^"]+)"/.exec(src)?.[1] ?? "";
    expect(slot).toContain("[&:has(>.loki-label-menu)]:relative");
    expect(slot).toContain("[&:has(>.loki-label-menu)]:h-0");
    expect(slot).toContain("[&:has(>.loki-label-menu)]:p-0");
  });
});
