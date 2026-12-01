import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ContentList } from "../app/src/shell/content-list.tsx";

const APP = join(import.meta.dirname, "..", "app", "src");
const css = readFileSync(join(APP, "styles.css"), "utf8");
const contentList = readFileSync(join(APP, "shell", "content-list.tsx"), "utf8");
const components = readFileSync(join(APP, "components", "index.tsx"), "utf8");
const toolbar = readFileSync(join(APP, "item", "toolbar.tsx"), "utf8");

function decls(selector: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1]
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split(",")
      .map((s) => s.trim());
    if (!selectors.includes(selector)) continue;
    for (const d of m[2].replace(/\/\*[\s\S]*?\*\//g, "").split(";")) {
      const at = d.indexOf(":");
      if (at > 0) out.set(d.slice(0, at).trim(), d.slice(at + 1).trim());
    }
  }
  return out;
}

describe("the title bars share one top line (KTD4)", () => {
  const listBar = /function ListBar[\s\S]*?className="([^"]+)"/.exec(contentList)?.[1] ?? "";
  const paneLine = /export const PANE_LINE_CLS = "([^"]+)"/.exec(components)?.[1] ?? "";
  const cardBar = /export const CARD_TOOLBAR_CLS = "([^"]+)"/.exec(toolbar)?.[1] ?? "";

  test("the list's bar, the pane header's line and the card toolbar are 52 high, their title stacks 6px down (4 of padding, 2 of margin)", () => {
    for (const [name, cls] of [
      ["ListBar", listBar],
      ["PANE_LINE_CLS", paneLine],
      ["CARD_TOOLBAR_CLS", cardBar],
    ] as const) {
      expect([name, cls.includes("min-h-13")]).toEqual([name, true]);
      expect([name, cls.includes("py-1")]).toEqual([name, true]);
    }
    expect(contentList).toMatch(/loki-content-list-head mt-0\.5/);
    expect(toolbar).toMatch(/loki-toolbar-title mt-0\.5/);
  });
  test("the bar's title starts 16 in, as the rows' text does", () => {
    expect(listBar).toContain("pl-4");
  });
});

describe("Flow's rows are divided", () => {
  const list = (divided: boolean) =>
    renderToStaticMarkup(
      createElement(ContentList, {
        label: "Flow",
        title: "Flow",
        rows: [
          { id: "a", title: "Priya", preview: "Launch review" },
          { id: "b", title: "Sam", preview: "Budget" },
        ],
        selectedId: null,
        onSelect: () => {},
        onEnter: () => {},
        empty: "Caught up.",
        divided,
      }),
    );
  const divided = ".loki-content-list-rows[data-divided]";

  test("only a divided list is marked, and Flow is one", () => {
    expect(list(true)).toMatch(/class="loki-content-list-rows[^"]*" data-divided="true"/);
    expect(list(false)).not.toContain("data-divided");
    const flow = readFileSync(join(import.meta.dirname, "..", "app", "src", "workspace", "catch-up.tsx"), "utf8");
    expect(flow).toMatch(/rows=\{flowRows\(flow\.rows\)\}\s*divided\s/);
  });
  test("its rows get 8px above and below, and a hairline from the text's edge between them", () => {
    expect(decls(`${divided} .loki-list-row`).get("padding-block")).toBe("8px");
    const line = decls(`${divided} .loki-list-item + .loki-list-item::before`);
    expect(line.get("left")).toBe(`${12 + 20 + 8}px`);
    expect(components).toMatch(/export const LIST_ROW_CLS =\s*"[^"]*px-3/);
    expect(line.get("right")).toBe("12px");
    expect(line.get("border-top")).toBe("1px solid var(--loki-border)");
  });
  test("the lines beside the selected row go, so its fill is not cut", () => {
    expect(decls(`${divided} .loki-list-item[data-current]::before`).get("border-top-color")).toBe("transparent");
    expect(decls(`${divided} .loki-list-item[data-current] + .loki-list-item::before`).get("border-top-color")).toBe("transparent");
  });
});
