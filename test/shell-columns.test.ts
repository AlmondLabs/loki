import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import {
  COLUMNS_KEY,
  DETAIL_MIN,
  LIST_DEFAULT,
  LIST_MIN,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  SIDEBAR_RAIL,
  clampSidebar,
  columnsLayout,
  keptPeek,
  columnsStore,
  loadColumns,
  railFits,
  saveColumns,
  sidebarFits,
  toggleList,
  toggleSidebar,
  type ColumnsFrame,
} from "../app/src/shell/columns.ts";
import {
  SIDEBAR_HEAD,
  SIDEBAR_INSET,
  TRAFFIC_LIGHTS,
  LIST_BAR,
  paneTop,
  railLeadRoom,
  railTop,
  sidebarClearance,
  sidebarLeadRoom,
  sidebarToggleLeft,
} from "../app/src/shell/sidebar.tsx";

const memory = (seed: Record<string, string> = {}) => {
  const m = new Map(Object.entries(seed));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

const DEFAULTS = { sidebar: SIDEBAR_DEFAULT, list: LIST_DEFAULT, rail: true, listHidden: false };
const FULL = { ...DEFAULTS, rail: false };
const mac = (windowWidth: number, more: Partial<ColumnsFrame> = {}): ColumnsFrame => ({
  windowWidth,
  inset: 8,
  clearance: 128,
  hasList: true,
  peek: false,
  ...more,
});

describe("columns: widths", () => {
  test("the ranges and defaults", () => {
    expect([SIDEBAR_MIN, SIDEBAR_MAX, SIDEBAR_DEFAULT, SIDEBAR_RAIL]).toEqual([200, 300, 220, 48]);
    expect([LIST_MIN, LIST_DEFAULT, DETAIL_MIN]).toEqual([260, 300, 480]);
    expect(clampSidebar(100)).toBe(200);
    expect(clampSidebar(250.6)).toBe(251);
    expect(clampSidebar(Number.NaN)).toBe(SIDEBAR_DEFAULT);
  });
});

describe("columns: where they go", () => {
  test("at 1440 with the defaults, the 48px rail is shown, the list is 300 at 64, and the detail starts at 364", () => {
    expect(columnsLayout(DEFAULTS, mac(1440))).toEqual({
      sidebarShown: true,
      sidebarMode: "rail",
      sidebarWidth: 48,
      sidebarOver: false,
      listShown: true,
      listLeft: 64,
      list: 300,
      detailLeft: 364,
    });
  });
  test("when expanded to full at 1440, the sidebar is 220 and the list 300, and the detail starts after both", () => {
    expect(columnsLayout(FULL, mac(1440))).toEqual({
      sidebarShown: true,
      sidebarMode: "full",
      sidebarWidth: 220,
      sidebarOver: false,
      listShown: true,
      listLeft: 236,
      list: 300,
      detailLeft: 536,
    });
  });
  test("the full sidebar folds to the rail below inset + sidebar + list + 480, 1016 at the defaults", () => {
    expect(sidebarFits(FULL, mac(1016))).toBe(true);
    expect(sidebarFits(FULL, mac(1015))).toBe(false);
    expect(railFits(DEFAULTS, mac(804))).toBe(true);
    expect(railFits(DEFAULTS, mac(803))).toBe(false);
  });
  test("at 1000 with full chosen, it falls back to the 48px rail and keeps at least 480 for detail", () => {
    const at = columnsLayout(FULL, mac(1000));
    expect(at).toEqual({
      sidebarShown: true,
      sidebarMode: "rail",
      sidebarWidth: 48,
      sidebarOver: false,
      listShown: true,
      listLeft: 64,
      list: 300,
      detailLeft: 364,
    });
    expect(1000 - at.detailLeft).toBeGreaterThanOrEqual(480);
  });
  test("at the Mac's 900 minimum, the 48px rail stays shown with the 300 list and 536 detail", () => {
    const at = columnsLayout(DEFAULTS, mac(900));
    expect(at).toEqual({
      sidebarShown: true,
      sidebarMode: "rail",
      sidebarWidth: 48,
      sidebarOver: false,
      listShown: true,
      listLeft: 64,
      list: 300,
      detailLeft: 364,
    });
    expect(900 - at.detailLeft).toBe(536);
  });
  test("with a browser's clearance of 52 at 700, even the rail hides, the list stays at 260 and only the detail gives way", () => {
    const at = columnsLayout(DEFAULTS, { windowWidth: 700, inset: 8, clearance: 52, hasList: true, peek: false });
    expect(at).toEqual({
      sidebarShown: false,
      sidebarMode: "hidden",
      sidebarWidth: 0,
      sidebarOver: false,
      listShown: true,
      listLeft: 52,
      list: 260,
      detailLeft: 312,
    });
  });
  test("a place without a list counts none: the expanded sidebar stays at the Mac's 900, and the detail starts after it", () => {
    expect(columnsLayout(FULL, mac(900, { hasList: false }))).toEqual({
      sidebarShown: true,
      sidebarMode: "full",
      sidebarWidth: 220,
      sidebarOver: false,
      listShown: false,
      listLeft: 236,
      list: 0,
      detailLeft: 236,
    });
    expect(sidebarFits(FULL, mac(715, { hasList: false }))).toBe(false);
  });
  test("when no sidebar is shown on the Mac, the list starts at the window edge and only its title clears the lights and toggle", () => {
    const clearance = sidebarClearance(true, "macos");
    expect(clearance).toBe(0);
    expect(clearance + LIST_BAR.padding).toBe(16);
    expect(columnsLayout(DEFAULTS, mac(1440, { clearance, hasSidebar: false })).listLeft).toBe(clearance);
    expect(columnsLayout(DEFAULTS, mac(700, { clearance })).listLeft).toBe(clearance);
    const title = clearance + LIST_BAR.padding + sidebarLeadRoom(true, "macos") + LIST_BAR.gap;
    expect(title).toBe(sidebarToggleLeft(true, "macos") + 28 + 8);
    expect(paneTop(true, "macos") + 26).toBe(TRAFFIC_LIGHTS.middle);
    expect(sidebarLeadRoom(true, "windows")).toBe(0);
    expect(paneTop(true, "windows")).toBe(32);
    expect(paneTop(false, "macos")).toBe(0);
    expect(railTop(true, "macos")).toBe(SIDEBAR_INSET + SIDEBAR_HEAD);
    expect(railTop(true, "windows")).toBe(SIDEBAR_INSET);
    expect(48 + LIST_BAR.padding + railLeadRoom(48, true, "macos") + LIST_BAR.gap).toBe(TRAFFIC_LIGHTS.right + 18);
    expect(railLeadRoom(48, true, "windows")).toBe(0);
    expect(railLeadRoom(48, false, "macos")).toBe(0);
  });
  test("hasSidebar: false hides even the rail and leaves the list at the clearance", () => {
    expect(columnsLayout(DEFAULTS, mac(1440, { hasSidebar: false }))).toEqual({
      sidebarShown: false,
      sidebarMode: "hidden",
      sidebarWidth: 0,
      sidebarOver: false,
      listShown: true,
      listLeft: 128,
      list: 300,
      detailLeft: 428,
    });
  });
});

describe("columns: the toggle", () => {
  test("at a narrow width it peeks the full sidebar over the window without changing the saved rail or moving the list", () => {
    const fits = sidebarFits(DEFAULTS, mac(900));
    expect(toggleSidebar(DEFAULTS, fits, false)).toEqual({ pref: DEFAULTS, peek: true });
    expect(toggleSidebar(DEFAULTS, fits, true)).toEqual({ pref: DEFAULTS, peek: false });
    expect(columnsLayout(DEFAULTS, mac(900, { peek: true }))).toEqual({
      sidebarShown: true,
      sidebarMode: "full",
      sidebarWidth: 220,
      sidebarOver: true,
      listShown: true,
      listLeft: 64,
      list: 300,
      detailLeft: 364,
    });
  });
  test("a peek lasts only while the sidebar does not fit: widened to fit, it is spent, so narrowing again does not bring it back", () => {
    expect(keptPeek(true, false)).toBe(true);
    expect(keptPeek(true, true)).toBe(false);
    expect(keptPeek(false, false)).toBe(false);
  });
  test("a peeked sidebar goes once a place or a source is chosen in it, or on a press outside it", () => {
    const shell = readFileSync(new URL("../app/src/shell/shell.tsx", import.meta.url), "utf8");
    expect(shell).toMatch(/const chooseSource = \(id: string\) => \{\n\s+column\.dismiss\(\);/);
    expect(shell).toMatch(/<Places[^>]*onSelect=\{\(s\) => \{\n\s+column\.dismiss\(\);/);
    const hook = readFileSync(new URL("../app/src/shell/use-column.ts", import.meta.url), "utf8");
    expect(hook).toContain('window.addEventListener("pointerdown", onPress, true)');
  });
  test("where the full sidebar fits it flips between rail and full and drops any peek", () => {
    expect(toggleSidebar(DEFAULTS, true, false)).toEqual({ pref: FULL, peek: false });
    expect(toggleSidebar(FULL, true, true)).toEqual({ pref: DEFAULTS, peek: false });
  });
});

describe("columns: Hide List", () => {
  test("a hidden list gives its room to the detail, and the place counts no list for the sidebar's fold", () => {
    const hidden = { ...FULL, listHidden: true };
    expect(columnsLayout(hidden, mac(1440))).toEqual({
      sidebarShown: true,
      sidebarMode: "full",
      sidebarWidth: 220,
      sidebarOver: false,
      listShown: false,
      listLeft: 236,
      list: 0,
      detailLeft: 236,
    });
    expect(sidebarFits(FULL, mac(900))).toBe(false);
    expect(sidebarFits(hidden, mac(900))).toBe(true);
    expect(columnsLayout({ ...hidden, rail: true }, mac(1440)).detailLeft).toBe(64);
  });
  test("Hide List flips only the list, and showing it again restores its width", () => {
    const wide = { ...DEFAULTS, list: 380 };
    const hidden = toggleList(wide);
    expect(hidden).toEqual({ ...wide, listHidden: true });
    const shown = toggleList(hidden);
    expect(shown).toEqual(wide);
    expect(columnsLayout(shown, mac(1440)).list).toBe(380);
  });
  test("a hidden list is kept across reloads under the columns' key, and older saves read as shown on rail", () => {
    const s = memory();
    saveColumns(s, { ...DEFAULTS, list: 340, listHidden: true });
    expect(JSON.parse(s.m.get(COLUMNS_KEY) ?? "")).toEqual({ width: SIDEBAR_DEFAULT, rail: true, list: 340, list_hidden: true });
    expect(loadColumns(s)).toEqual({ ...DEFAULTS, list: 340, listHidden: true });
    expect(loadColumns(memory({ [COLUMNS_KEY]: JSON.stringify({ width: 220, collapsed: false, list: 300 }) }))).toEqual(DEFAULTS);
  });
});

describe("columns: persistence", () => {
  test("nothing stored reads as the defaults", () => {
    expect(loadColumns(memory())).toEqual(DEFAULTS);
  });
  test("the one-column window's {width: 400, rail: false} loads as a sidebar of 300 with the default list", () => {
    expect(loadColumns(memory({ [COLUMNS_KEY]: JSON.stringify({ width: 400, rail: false }) }))).toEqual({
      sidebar: 300,
      list: 300,
      rail: false,
      listHidden: false,
    });
  });
  test("both widths and the rail mode come back across a reload", () => {
    const s = memory();
    saveColumns(s, { sidebar: 250, list: 360, rail: false, listHidden: false });
    expect(JSON.parse(s.m.get(COLUMNS_KEY) ?? "")).toEqual({ width: 250, rail: false, list: 360, list_hidden: false });
    expect(loadColumns(s)).toEqual({ sidebar: 250, list: 360, rail: false, listHidden: false });
  });
  test("a malformed saved value reads as the defaults", () => {
    expect(loadColumns(memory({ [COLUMNS_KEY]: "{not json" }))).toEqual(DEFAULTS);
    expect(loadColumns(memory({ [COLUMNS_KEY]: "null" }))).toEqual(DEFAULTS);
    expect(loadColumns(memory({ [COLUMNS_KEY]: JSON.stringify({ width: "wide", list: [] }) }))).toEqual(DEFAULTS);
  });
  test("a blocked store never throws", () => {
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(loadColumns(throwing)).toEqual(DEFAULTS);
    expect(() => saveColumns(throwing, DEFAULTS)).not.toThrow();
    const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      },
    });
    try {
      expect(columnsStore()).toBeNull();
      expect(loadColumns(columnsStore())).toEqual(DEFAULTS);
    } finally {
      if (had) Object.defineProperty(globalThis, "localStorage", had);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});
