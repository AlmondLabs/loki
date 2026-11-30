import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ContentList } from "../app/src/shell/content-list.tsx";
import { must } from "./fixtures/must.ts";

const css = readFileSync(join(import.meta.dirname, "..", "app", "src", "styles.css"), "utf8");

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

function paddingTop(rule: Map<string, string>): string {
  return rule.get("padding-top") ?? must(/^\S+/.exec(rule.get("padding") ?? ""), "a padding")[0];
}

function paddingSide(rule: Map<string, string>): string {
  const words = (rule.get("padding") ?? "").split(/\s+/);
  return words[1] ?? words[0];
}

const BARS = [".loki-content-list-bar", ".loki-pane-header-line", ".loki-card-toolbar"];

describe("the title bars share one top line (KTD4)", () => {
  test("the list's bar, the pane header's line and the card toolbar are 52 high, their title stacks 6px down (4 of padding, 2 of margin)", () => {
    for (const bar of BARS) {
      const rule = decls(bar);
      expect([bar, rule.get("min-height")]).toEqual([bar, "52px"]);
      expect([bar, paddingTop(rule)]).toEqual([bar, "4px"]);
    }
    for (const stack of [".loki-content-list-head", ".loki-toolbar-title"]) {
      expect([stack, decls(stack).get("margin-top")]).toEqual([stack, "2px"]);
    }
  });
  test("the bar's title starts 16 in, as the rows' text does", () => {
    expect(decls(".loki-content-list-bar").get("padding")?.split(/\s+/)[3]).toBe("16px");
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
    expect(list(true)).toContain('class="loki-content-list-rows" data-divided="true"');
    expect(list(false)).not.toContain("data-divided");
    const flow = readFileSync(join(import.meta.dirname, "..", "app", "src", "workspace", "catch-up.tsx"), "utf8");
    expect(flow).toMatch(/rows=\{flowRows\(flow\.rows\)\}\s*divided\s/);
  });
  test("its rows get 8px above and below, and a hairline from the text's edge between them", () => {
    expect(decls(`${divided} .loki-list-row`).get("padding-block")).toBe("8px");
    const line = decls(`${divided} .loki-list-item + .loki-list-item::before`);
    expect(line.get("left")).toBe(`${12 + 20 + 8}px`);
    expect(line.get("right")).toBe(paddingSide(decls(".loki-list-row")));
    expect(line.get("border-top")).toBe("1px solid var(--loki-border)");
  });
  test("the lines beside the selected row go, so its fill is not cut", () => {
    expect(decls(`${divided} .loki-list-item[data-current]::before`).get("border-top-color")).toBe("transparent");
    expect(decls(`${divided} .loki-list-item[data-current] + .loki-list-item::before`).get("border-top-color")).toBe("transparent");
  });
});
