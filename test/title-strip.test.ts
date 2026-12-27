import { describe, expect, test } from "bun:test";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { Places, TitleStrip, WindowControls, paneTop, sidebarClearance, titlebarHeight } from "../app/src/shell/sidebar.tsx";
import { ListColumn } from "../app/src/shell/list-column.tsx";
import { columnsLayout, LIST_DEFAULT, SIDEBAR_DEFAULT } from "../app/src/shell/columns.ts";
import { TitleMenu, TitleMenuItems, titleMenus, runMenuItem } from "../app/src/shell/title-menu.tsx";
import { KEYMAP, labelOf, menuSpec, registerActions, resolve } from "../app/src/shell/keymap.ts";
import { guardBrowserKey } from "../app/src/shell/use-shell-keys.ts";
import type { Platform } from "../app/src/workspace/env.ts";
import { must } from "./fixtures/must.ts";

const strip = (os: Platform, shell = true) => renderToStaticMarkup(createElement(TitleStrip, { os, shell }));

function elements(node: ReactNode): Array<ReactElement<Record<string, unknown>>> {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const el = node as ReactElement<Record<string, unknown>>;
  return [el, ...elements(el.props.children as ReactNode)];
}

const key = (k: string, mods: Partial<{ meta: boolean; ctrl: boolean; shift: boolean; alt: boolean }> = {}, typing = false) => {
  const e = {
    key: k,
    metaKey: !!mods.meta,
    ctrlKey: !!mods.ctrl,
    shiftKey: !!mods.shift,
    altKey: !!mods.alt,
    target: typing ? { tagName: "TEXTAREA" } : { tagName: "DIV" },
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  };
  return e as unknown as KeyboardEvent & { prevented: boolean };
};

describe("the title strip (plan 014 U4, KTD4)", () => {
  test("the Mac's strip sits behind interactive chrome so it never blocks header buttons, and carries no buttons of its own", () => {
    expect(strip("macos")).toMatch(/^<div data-drag-region="" aria-hidden="true" class="[^"]*" style="height:28px;z-index:0"><\/div>$/);
    expect(titlebarHeight(true, "macos")).toBe(28);
  });

  test("headers and card toolbars carry their own drag regions so empty space drags the window", () => {
    const components = readFileSync(new URL("../app/src/components/index.tsx", import.meta.url), "utf8");
    const contentList = readFileSync(new URL("../app/src/shell/content-list.tsx", import.meta.url), "utf8");
    const catchUpParts = readFileSync(new URL("../app/src/workspace/catch-up-parts.tsx", import.meta.url), "utf8");
    const outsideToolbar = readFileSync(new URL("../app/src/workspace/outside-toolbar.tsx", import.meta.url), "utf8");
    expect(components).toContain('<header className="loki-pane-header" data-drag-region="">');
    expect(contentList).toMatch(/function ListBar[\s\S]*?data-drag-region=""/);
    expect(catchUpParts).toContain('data-item-header data-drag-region="" className={CARD_TOOLBAR_CLS}');
    expect(outsideToolbar).toContain('data-item-header data-drag-region="" className={CARD_TOOLBAR_CLS}');
  });

  test("a browser tab has no strip on any system", () => {
    for (const os of ["macos", "windows", "linux"] as const) {
      expect(strip(os, false)).toBe("");
      expect(titlebarHeight(false, os)).toBe(0);
    }
  });

  test("Windows and Linux: ☰ on the left, then minimise, maximise and close with their names, and the strip still drags", () => {
    for (const os of ["windows", "linux"] as const) {
      const out = strip(os);
      expect(out).toContain("data-drag-region");
      expect(out).not.toMatch(/^<div[^>]*aria-hidden="true"/);
      const labels = [...out.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);
      expect(labels).toEqual(["Menu", "Minimise", "Maximise", "Close"]);
      expect(out).toContain('aria-haspopup="menu"');
      expect(out).toContain(`height:${titlebarHeight(true, os)}px`);
    }
  });

  test("Windows and Linux: the strip keeps its ☰ and window buttons over the sidebar and the list beside it", () => {
    const shell = readFileSync(new URL("../app/src/shell/shell.tsx", import.meta.url), "utf8");
    expect(shell).toMatch(/className="loki-list-column"[\s\S]*?top: paneTop\(\),/);
    expect(shell).toMatch(/<main[^>]*style=\{\{[^}]*top: paneTop\(\),/);
    for (const os of ["windows", "linux"] as const) expect(paneTop(true, os)).toBe(titlebarHeight(true, os));
    for (const os of ["windows", "linux"] as const) {
      const labels = [...strip(os).matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);
      expect(labels).toEqual(["Menu", "Minimise", "Maximise", "Close"]);
      const frame = { windowWidth: 1280, inset: 0, clearance: sidebarClearance(true, os), hasList: true, peek: false };
      const pref = { sidebar: SIDEBAR_DEFAULT, list: LIST_DEFAULT, rail: false, listHidden: false };
      expect(columnsLayout(pref, frame)).toMatchObject({ sidebarShown: true, sidebarMode: "full", listShown: true, listLeft: 240, list: 280 });
      expect(columnsLayout({ ...pref, rail: true }, frame)).toMatchObject({
        sidebarShown: true,
        sidebarMode: "rail",
        listShown: true,
        listLeft: 48,
        list: 280,
      });
      expect(columnsLayout(pref, { ...frame, hasSidebar: false }).listLeft).toBe(52);
    }
  });

  test("the landmarks: the sidebar is the one navigation, named Sidebar, its places inside it (KTD13)", () => {
    const out = renderToStaticMarkup(
      createElement(ListColumn, {
        shown: true,
        width: 220,
        onWidth: () => {},
        left: 8,
        top: 52,
        head: createElement(Places, { segment: "learn", onSelect: () => {}, waiting: 0 }),
      }),
    );
    expect(out).toMatch(/^<nav class="loki-column\b[^"]*" aria-label="Sidebar"/);
    expect(out.match(/<nav/g)?.length).toBe(1);
    expect(out).not.toContain("<aside");
  });

  test("the maximise button reads Restore while the window is maximised", () => {
    const html = (maximized: boolean) => renderToStaticMarkup(createElement(WindowControls, { maximized, onAction: () => {} }));
    expect(html(false)).toContain('aria-label="Maximise"');
    expect(html(true)).toContain('aria-label="Restore"');
    expect(html(true)).not.toContain('aria-label="Maximise"');
  });

  test("the window buttons ask for their actions", () => {
    const asked: string[] = [];
    const tree = WindowControls({ maximized: false, onAction: (a) => asked.push(a) });
    for (const el of elements(tree)) if (typeof el.props.onClick === "function") (el.props.onClick as () => void)();
    expect(asked).toEqual(["minimize", "toggleMaximize", "close"]);
  });
});

describe("the ☰ menu (plan 014 U4, KTD4)", () => {
  const words = (node: ReactNode): string[] =>
    elements(node).flatMap((el) =>
      (Array.isArray(el.props.children) ? el.props.children : [el.props.children]).filter((c): c is string => typeof c === "string"),
    );
  const tree = (os: Platform, onPick: (id: string) => void = () => {}) => TitleMenuItems({ groups: titleMenus(os), os, onPick });
  const triggers = (os: Platform) => elements(tree(os)).filter((el) => typeof el.props["data-menu"] === "string");

  test("it lists every menu the Mac's menu bar shows, in order, each a submenu, then Hide loki", () => {
    for (const os of ["windows", "linux"] as const) {
      const titles = triggers(os).map((el) => el.props["data-menu"]);
      expect(titles).toEqual(menuSpec(undefined, os).map((m) => m.title));
      const all = words(tree(os));
      expect(all).toContain(
        labelOf(
          must(
            KEYMAP.find((b) => b.id === "window.hide"),
            "the window.hide binding",
          ),
          os,
        ),
      );
      expect(all).toContain("Ctrl Shift W");
    }
  });

  test("each menu's items carry Ctrl keys, never the Mac's symbols, where the Mac's menu shows an accelerator", () => {
    for (const os of ["windows", "linux"] as const) {
      const groups = titleMenus(os);
      const spec = menuSpec(undefined, os);
      expect(words(tree(os)).join(" ")).not.toMatch(/[⌘⇧⌥]/);
      for (const g of groups) {
        const mac = must(
          spec.find((m) => m.title === g.title),
          `the Mac's ${g.title} menu`,
        );
        for (const it of mac.items) {
          if ("separator" in it) continue;
          const mine = g.items.find((x) => !("separator" in x) && x.id === it.id);
          expect(mine && !("separator" in mine) && mine.label).toBe(it.label);
          expect(mine && !("separator" in mine) && mine.keys !== null).toBe(it.accelerator !== null);
        }
      }
      const go = must(
        groups.find((g) => g.title === "Go"),
        "the Go menu",
      );
      expect(go.items).toContainEqual({ id: "search.open", label: "Search", keys: "Ctrl K" });
    }
  });

  test("choosing an item runs its action, the way a Mac menu click does", () => {
    const ran: string[] = [];
    const off = registerActions({ "chat.new": () => ran.push("chat.new"), "window.hide": () => ran.push("window.hide") });
    try {
      const picked: string[] = [];
      const items = elements(tree("windows", (id) => (picked.push(id), runMenuItem(id))));
      const click = (id: string) =>
        (
          must(
            items.find((el) => el.props["data-menu-id"] === id),
            `the ${id} item`,
          ).props.onClick as () => void
        )();
      click("chat.new");
      click("window.hide");
      expect(picked).toEqual(["chat.new", "window.hide"]);
      expect(ran).toEqual(["chat.new", "window.hide"]);
    } finally {
      off();
    }
  });

  test("closed, ☰ says it opens a menu and that it is shut, and no menu is drawn (plan 2026-11-15-1930)", () => {
    const out = renderToStaticMarkup(createElement(TitleMenu, { os: "linux" }));
    expect(out).toMatch(/<button[^>]*aria-haspopup="menu"/);
    expect(out).toContain('aria-expanded="false"');
    expect(out).toContain('aria-label="Menu"');
    expect(out).not.toContain("Learn");
  });
});

describe("the webview's own browser keys off the Mac (plan 014 U4)", () => {
  test("Ctrl+R never reaches the webview as a reload in the app: Learn's refresh is loki's, everywhere else it is ignored", () => {
    for (const os of ["windows", "linux"] as const) {
      const e = key("r", { ctrl: true });
      guardBrowserKey(e, os, true);
      expect(e.prevented).toBe(true);
      expect(resolve(key("r", { ctrl: true }), "learn", os)?.id).toBe("learn.refresh");
      for (const s of ["chats", "flow", "agents"] as const) expect(resolve(key("r", { ctrl: true }), s, os)).toBeNull();
    }
  });

  test("reload, print, find, devtools and view source are held back; Ctrl+F still resolves to loki's find", () => {
    const held: Array<[string, Partial<{ ctrl: boolean; shift: boolean; alt: boolean }>]> = [
      ["F5", {}],
      ["F5", { ctrl: true }],
      ["R", { ctrl: true, shift: true }],
      ["p", { ctrl: true }],
      ["f", { ctrl: true }],
      ["g", { ctrl: true }],
      ["G", { ctrl: true, shift: true }],
      ["F3", {}],
      ["u", { ctrl: true }],
      ["I", { ctrl: true, shift: true }],
      ["J", { ctrl: true, shift: true }],
      ["C", { ctrl: true, shift: true }],
      ["F12", {}],
      ["F7", {}],
      ["ArrowLeft", { alt: true }],
    ];
    for (const [k, mods] of held) {
      const e = key(k, mods);
      guardBrowserKey(e, "windows", true);
      expect([k, mods, e.prevented]).toEqual([k, mods, true]);
    }
    expect(resolve(key("f", { ctrl: true }), "chats", "windows")?.id).toBe("chat.find");
  });

  test("the text's own keys, the Mac, a browser tab and a development build are left alone", () => {
    for (const [k, mods] of [
      ["c", { ctrl: true }],
      ["v", { ctrl: true }],
      ["a", { ctrl: true }],
      ["r", {}],
      ["i", { ctrl: true }],
    ] as const) {
      const e = key(k, mods, true);
      guardBrowserKey(e, "windows", true);
      expect([k, e.prevented]).toEqual([k, false]);
    }
    const mac = key("r", { meta: true });
    guardBrowserKey(mac, "macos", true);
    expect(mac.prevented).toBe(false);
    const dev = key("r", { ctrl: true });
    guardBrowserKey(dev, "windows", false);
    expect(dev.prevented).toBe(false);
  });
});
