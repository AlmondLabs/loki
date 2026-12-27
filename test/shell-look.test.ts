import { describe, expect, test, vi } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { must } from "./fixtures/must.ts";

const APP = join(import.meta.dirname, "..", "app", "src");
const css = readFileSync(join(APP, "styles.css"), "utf8");
const shell = readFileSync(join(APP, "shell", "shell.tsx"), "utf8");
const sidebar = readFileSync(join(APP, "shell", "sidebar.tsx"), "utf8");

describe("the window shell on Notion", () => {
  test("one docked warm-grey panel sits under the sidebar, hidden while the sidebar is", () => {
    expect(shell).toMatch(/className="loki-shell-sidebar border-r border-loki-border bg-loki-panel"/);
    expect(shell).toContain('data-empty={!sidebarShown ? "" : undefined}');
    expect(css).toMatch(/\.loki-shell-sidebar \{\s*display: block;/);
    expect(css).toMatch(/\.loki-shell-sidebar\[data-empty\] \{\s*display: none;/);
  });

  test("the pane header's tabs are flat Notion underline tabs beside the title, with zero blur", () => {
    const tabs = must(/\.loki-pane-header \.loki-tabs \{([^}]*)\}/.exec(css), "the tabs rule")[1];
    expect(tabs).toContain("grid-area: tabs");
    expect(tabs).toContain("border-radius: 0");
    expect(tabs).not.toMatch(/blur\(/);
    expect(tabs).not.toContain("--loki-glass");
  });
});

describe("search, sheets, menus and floating chips on Notion surfaces", () => {
  test("every sheet, popover, type-ahead list and floating chip draws from solid surface tokens", () => {
    const components = readFileSync(join(APP, "components", "index.tsx"), "utf8");
    const mailAddress = readFileSync(join(APP, "workspace", "mail-address.tsx"), "utf8");
    const mentions = readFileSync(join(APP, "workspace", "mentions.tsx"), "utf8");
    expect(mailAddress).toContain("surface");
    expect(mentions).toContain("surface");
    expect(components).toContain("loki-sheet-card surface");
    expect(components).toContain("loki-popover surface");
    expect(components).toContain('float && "surface border shadow-low"');
    const utilSurface = must(/@utility surface \{([^}]*)\}/.exec(css), "surface utility")[1];
    expect(utilSurface).toContain("var(--loki-surface)");
    expect(utilSurface).toContain("var(--loki-surface-edge)");
  });
});

describe("Preferences and every tab row on Notion", () => {
  test("settings sit under hairline section headings and PopUp dropdowns open cleanly below on Notion surfaces", () => {
    const layout = readFileSync(join(APP, "settings", "layout.tsx"), "utf8");
    const nativeMenu = readFileSync(join(APP, "shell", "native-menu.ts"), "utf8");
    expect(layout).toContain("border-b border-loki-border pb-2");
    expect(layout).toContain("surface border p-1");
    expect(layout).toContain("alignItemWithTrigger={false}");
    expect(nativeMenu).toContain("export const NATIVE_MENUS = false;");
  });

  test("a tab row is Base UI's Tabs hugging its tabs; the chosen tab takes Notion's active underline", () => {
    const components = readFileSync(join(APP, "components", "index.tsx"), "utf8");
    expect(components).toMatch(/<TabsPrimitive\.List[\s\S]*aria-label=\{label\}[\s\S]*activateOnFocus[\s\S]*className="loki-tabs [^"]*w-fit[^"]*rounded-none/);
    const chosen = must(/\.loki-pane-header \.loki-tab\[aria-selected="true"\] \{([^}]*)\}/.exec(css), "the chosen tab")[1];
    expect(chosen).toContain("border-bottom-color: var(--loki-fg)");
  });

  test("Appearance's values are in plain words, and there is no palette to pick", () => {
    const settings = readFileSync(join(APP, "settings", "settings.tsx"), "utf8");
    expect(settings).toContain('{ system: "System", light: "Light", dark: "Dark" }');
    expect(settings).not.toMatch(/palette/i);
  });
});

describe("Windows, Linux and menus on solid Notion chrome", () => {
  test("all platforms render solid matte surfaces with no glass or vibrancy flags in theme or prepaint", () => {
    const theme = readFileSync(join(APP, "theme.tsx"), "utf8");
    expect(theme).not.toContain("GLASS_ON");
    expect(theme).not.toContain("VIBRANT");
    const html = readFileSync(join(APP, "..", "index.html"), "utf8");
    expect(html).not.toContain("dataset.glass");
    expect(html).not.toContain("dataset.vibrant");
  });

  test("the ☰ menu on Windows and Linux uses the same solid surface popup as menus everywhere", () => {
    const menu = readFileSync(join(APP, "shell", "title-menu.tsx"), "utf8");
    const menuItems = readFileSync(join(APP, "shell", "menu-items.tsx"), "utf8");
    expect(menuItems).toContain("loki-popover");
    expect(menuItems).toContain("surface border");
    expect(menu).toContain("MENU_POPUP_CLS");
    expect(menu).toContain("<MenuContent");
  });
});

describe("one sidebar in place of the rail (U12)", () => {
  test("the places are Chats, Flow, Goals, Agents and Learn as rows, with no Preferences row, and Flow's count is grey text", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { Places } = await import("../app/src/shell/sidebar.tsx");
    const out = renderToStaticMarkup(createElement(Places, { segment: "chats", onSelect: () => {}, waiting: 2, dueCards: 0 }));
    expect([...out.matchAll(/<span class="min-w-0 flex-1 truncate">([^<]+)</g)].map((m) => m[1])).toEqual(["Chats", "Flow", "Goals", "Agents", "Learn"]);
    expect(out).not.toContain("Preferences");
    expect(out).toContain('aria-label="Flow, 2 waiting"');
    expect(out).toContain('<span aria-hidden="true" class="text-xs text-loki-muted tabular-nums">2</span>');
    expect(out).not.toContain("--loki-attention");
  });

  test("a place with sources is a collapsible grey Notion heading, its sources the rows", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { Places } = await import("../app/src/shell/sidebar.tsx");
    const chats = {
      items: [
        { id: "all", title: "All Chats", icon: "desk" as const, count: 0 },
        { id: "pinned", title: "Pinned", icon: "pin" as const, count: 0 },
        { id: "archived", title: "Archived", icon: "archive" as const, count: 0 },
      ],
      selected: "all",
      onSelect: () => {},
    };
    const out = renderToStaticMarkup(createElement(Places, { segment: "chats", onSelect: () => {}, waiting: 0, sources: { chats } }));
    expect(out).toContain('<span id="loki-place-heading-chats" class="min-w-0 flex-1 truncate text-xs font-semibold text-loki-muted">Chats</span>');
    expect(out).toContain('aria-label="Chats sources"');
    expect([...out.matchAll(/<span class="min-w-0 flex-1 truncate">([^<]+)</g)].map((m) => m[1]).slice(0, 3)).toEqual(["All Chats", "Pinned", "Archived"]);
    expect(out).toMatch(/aria-current="page"[^>]*aria-label="All Chats"/);
  });

  test("the active sidebar row uses Notion's quiet selection and foreground ink", () => {
    const placeCls = /const PLACE_CLS =\s*"([^"]+)"/.exec(sidebar)?.[1] ?? "";
    const iconCls = /const PLACE_ICON_CLS = "([^"]+)"/.exec(sidebar)?.[1] ?? "";
    expect(placeCls).toContain("aria-[current]:text-loki-fg");
    expect(iconCls).toContain("text-inherit");
    expect(iconCls).not.toContain("text-loki-accent");
  });

  test("the place showing is filled and semibold", () => {
    const placeCls = /const PLACE_CLS =\s*"([^"]+)"/.exec(sidebar)?.[1] ?? "";
    expect(placeCls).toContain("aria-[current]:bg-loki-selection");
    expect(placeCls).toContain("aria-[current]:font-semibold");
  });

  test("the window has no rail: the sections are the places, and Preferences is ⌘, and the menu bar's", async () => {
    expect(shell).not.toMatch(/<Sidebar\b/);
    expect(sidebar).not.toMatch(/export function Sidebar\b/);
    const { SEGMENTS } = await import("../app/src/shell/shortcuts.ts");
    expect(SEGMENTS.map((s) => s.label)).toEqual(["Chats", "Flow", "Goals", "Agents", "Learn", "Preferences"]);
  });

  test("the compact rail renders all five places as icon-only buttons with tooltips, counts, live dot, and Expand sidebar toggle", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { ColumnToggle, Places } = await import("../app/src/shell/sidebar.tsx");
    const out = renderToStaticMarkup(
      createElement(Places, {
        segment: "flow",
        compact: true,
        onSelect: () => {},
        waiting: 4,
        dueCards: 2,
        goalsAttention: 1,
        sources: {
          agents: {
            items: [{ id: "a1", title: "friday", count: 0, live: true }],
            selected: "a1",
            onSelect: () => {},
          },
        },
      }),
    );
    expect([...out.matchAll(/title="([^"]+)"/g)].map((m) => m[1])).toEqual(["Chats (⌘1)", "Flow (⌘2)", "Goals (⌘3)", "Agents (⌘4)", "Learn (⌘5)"]);
    expect(out).not.toContain(">Chats<");
    expect(out).not.toContain(">Flow<");
    expect(out).toContain('aria-current="page"');
    expect(out).toContain('aria-label="Flow, 4 waiting"');
    expect(out).toContain('aria-label="Agents, working"');
    expect(out).toContain("loki-list-row-live");
    expect(out).toContain("font-normal");
    expect(out).toContain("aria-[current]:bg-loki-selection");
    expect(out).toContain("aria-[current]:text-loki-fg");

    const toggleCollapsed = renderToStaticMarkup(createElement(ColumnToggle, { open: false, onToggle: () => {} }));
    expect(toggleCollapsed).toContain('aria-label="Expand sidebar"');
    expect(toggleCollapsed).toContain("after:-inset-1");
    const toggleExpanded = renderToStaticMarkup(createElement(ColumnToggle, { open: true, onToggle: () => {} }));
    expect(toggleExpanded).toContain('aria-label="Collapse sidebar"');
  });

  test("the list bar renders a source switcher with menu entries when ListSourcesProvider gives multiple items or an action", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { ListSourcesProvider } = await import("../app/src/shell/list-sources.tsx");
    const { ContentList, sourceMenuEntries } = await import("../app/src/shell/content-list.tsx");
    let picked = "";
    let acted = false;
    const sources = {
      label: "Chat views",
      items: [
        { id: "all", title: "All Chats", icon: "desk" as const, count: 3 },
        { id: "pinned", title: "Pinned", icon: "pin" as const, count: 0 },
      ],
      selected: "all",
      onSelect: (id: string) => {
        picked = id;
      },
      action: {
        label: "New Agent",
        onRun: () => {
          acted = true;
        },
      },
    };
    const entries = sourceMenuEntries(sources);
    expect(entries.map((e) => e.type)).toEqual(["item", "item", "separator", "item"]);
    expect(entries[0]).toMatchObject({ id: "all", label: "All Chats", checked: true, detail: "3" });
    expect(entries[1]).toMatchObject({ id: "pinned", label: "Pinned", checked: false });
    expect(entries[3]).toMatchObject({ id: "action", label: "New Agent" });
    if (entries[1].type === "item") entries[1].run();
    if (entries[3].type === "item") entries[3].run();
    expect(picked).toBe("pinned");
    expect(acted).toBe(true);

    const html = renderToStaticMarkup(
      createElement(ListSourcesProvider, {
        sources,
        children: createElement(ContentList, {
          label: "All Chats",
          title: "All Chats",
          rows: [],
          selectedId: null,
          onSelect: () => {},
          onEnter: () => {},
          onQuery: () => {},
          newAction: { label: "New Chat", run: () => {} },
          empty: "None",
        }),
      }),
    );
    expect(html).toContain('aria-label="Chat views"');
    expect(html).toContain("All Chats");
    expect(html).toContain("lucide-chevron-down");
    expect(html).toContain("size-8");
  });
});

describe("the chat's toolbar and solid Mac window", () => {
  const root = join(APP, "..", "..");
  test("every platform renders a solid window on loki's ground without vibrancy", async () => {
    const { mainWindowOptions, WINDOW_GROUND } = await import("../desktop/windows.ts");
    expect(mainWindowOptions("macos", "/p.cjs")).toMatchObject({ titleBarStyle: "hidden", backgroundColor: WINDOW_GROUND });
    expect(mainWindowOptions("macos", "/p.cjs").vibrancy).toBeUndefined();
    expect(mainWindowOptions("macos", "/p.cjs").transparent).toBeUndefined();
    expect(mainWindowOptions("windows", "/p.cjs")).toMatchObject({ frame: false, backgroundColor: WINDOW_GROUND });
    expect(mainWindowOptions("linux", "/p.cjs").vibrancy).toBeUndefined();
  });

  test("the shell keeps a solid ground everywhere with zero vibrant or glass rules", () => {
    const styles = readFileSync(join(APP, "styles.css"), "utf8");
    expect(styles).not.toContain("data-vibrant");
    expect(styles).not.toContain("data-glass");
  });

  test("the shell places the traffic lights where the page expects them, and the page lines its row up on them", async () => {
    const { TRAFFIC_LIGHTS_AT, trafficLights } = await import("../desktop/tray.ts");
    expect(readFileSync(join(root, "desktop", "windows.ts"), "utf8")).toContain("trafficLightPosition: TRAFFIC_LIGHTS_AT,");
    const boot = readFileSync(join(APP, "boot.tsx"), "utf8");
    expect(boot.indexOf("adoptTrafficLights()")).toBeGreaterThan(-1);
    expect(boot.indexOf("adoptTrafficLights()")).toBeLessThan(boot.indexOf("createRoot("));
    const { TRAFFIC_LIGHTS, adoptTrafficLights, paneTop, sidebarToggleTop, sidebarToggleLeft } = await import("../app/src/shell/sidebar.tsx");
    expect(sidebarToggleTop(true, "macos") + 14).toBe(TRAFFIC_LIGHTS.middle);
    expect(paneTop(true, "macos") + 26).toBe(TRAFFIC_LIGHTS.middle);
    expect(sidebarToggleLeft(true, "macos")).toBe(TRAFFIC_LIGHTS.right + 18);
    expect(trafficLights(TRAFFIC_LIGHTS_AT)).toEqual(TRAFFIC_LIGHTS);
    const before = { ...TRAFFIC_LIGHTS };
    await adoptTrafficLights(() => Promise.resolve({ left: "x", right: 70, middle: 26 }));
    expect(TRAFFIC_LIGHTS).toEqual(before);
    await adoptTrafficLights(() => Promise.reject(new Error("no shell")));
    expect(TRAFFIC_LIGHTS).toEqual(before);
    vi.resetModules();
    const fresh = await import("../app/src/shell/sidebar.tsx");
    await fresh.adoptTrafficLights(() => Promise.resolve({ left: 13.4, right: 66.6, middle: 25.5 }));
    expect(fresh.TRAFFIC_LIGHTS).toEqual({ left: 13, right: 67, middle: 26 });
    expect(fresh.sidebarToggleTop(true, "macos")).toBe(12);
    await fresh.adoptTrafficLights(() => Promise.resolve(before));
  });

  test("with the sidebar shown, the Mac's toggle sits at its trailing end, in line with the counts, clear of the lights", async () => {
    const { SIDEBAR_INSET, TRAFFIC_LIGHTS, LIST_BAR, PLACE_PADDING, sidebarToggleLeft, sidebarToggleLeftShown } = await import("../app/src/shell/sidebar.tsx");
    const { SIDEBAR_MIN } = await import("../app/src/shell/columns.ts");
    expect(sidebarToggleLeftShown(280, true, "macos") + 28 - 5).toBe(SIDEBAR_INSET + 280 - 12 - PLACE_PADDING);
    expect(sidebar).toContain("px-2");
    expect(PLACE_PADDING).toBe(8);
    const contentList = readFileSync(join(APP, "shell", "content-list.tsx"), "utf8");
    const listBar = /function ListBar[\s\S]*?className="([^"]+)"/.exec(contentList)?.[1] ?? "";
    expect(listBar).toContain("pl-4");
    expect(listBar).toContain("gap-2");
    expect(LIST_BAR.padding).toBe(16);
    expect(LIST_BAR.gap).toBe(8);
    expect(sidebarToggleLeftShown(SIDEBAR_MIN, true, "macos")).toBeGreaterThan(TRAFFIC_LIGHTS.right);
    expect(sidebarToggleLeftShown(280, true, "windows")).toBe(sidebarToggleLeft(true, "windows"));
    expect(sidebarToggleLeftShown(280, false, "macos")).toBe(sidebarToggleLeft(false, "macos"));
  });

  test("the chat's moves are toolbar symbols named for the screen reader, and the box has no row of moves under it", async () => {
    const pane = readFileSync(join(APP, "workspace", "canvas-pane.tsx"), "utf8");
    for (const name of ["Label", "Mark as Read", "Archive"]) expect(pane).toContain(`label: "${name}"`);
    expect(pane).toContain("trailing={toolbarItems}");
    expect(pane).not.toContain("itemMoves");
    expect(pane).not.toContain("footer=");
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { PaneHeader } = await import("../app/src/components/index.tsx");
    const out = renderToStaticMarkup(createElement(PaneHeader, { title: "t", trailing: createElement("span", null, "tools") }));
    expect(out).toContain('style="grid-area:tools"><span>tools</span></div>');
  });
});

describe("the detail toolbar band (plan 2026-11-14-1330, U4)", () => {
  test("a header with tab views centres them between two equal sides, the trailing one never narrower than its symbols", () => {
    const centred = must(/\.loki-pane-header:has\(> \[data-slot="tabs"\] > \.loki-tabs\) \{([^}]*)\}/.exec(css), "the centred rule")[1];
    expect(centred).toContain("grid-template-columns: minmax(0, 1fr) auto minmax(max-content, 1fr)");
  });

  test("every toolbar keeps a trailing side, and none keeps room for an Update button any more (plan 2026-11-15-1035, U7)", async () => {
    const components = readFileSync(join(APP, "components", "index.tsx"), "utf8");
    expect(components).toContain("justify-self-end");
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { PaneHeader } = await import("../app/src/components/index.tsx");
    const out = renderToStaticMarkup(createElement(PaneHeader, { title: "t" }));
    expect(out).toMatch(/<div class="[^"]*justify-self-end" style="grid-area:tools"><\/div>/);
    expect(css).not.toContain("--loki-toolbar-room");
  });

  test("Messages, Workers and Canvas sit in the chat toolbar's centred slot", () => {
    const pane = readFileSync(join(APP, "workspace", "canvas-pane.tsx"), "utf8");
    expect(pane).toContain("tabs={paneTabs(subagents)}");
    expect(css).toMatch(/\.loki-pane-header \.loki-tabs \{[^}]*grid-area: tabs;/);
  });
});

describe("Tailwind's own type sizes and root (plan 2026-11-15-0030)", () => {
  const styles = readFileSync(join(APP, "styles.css"), "utf8");
  const index = readFileSync(join(APP, "..", "index.html"), "utf8");

  test("loki's theme names no text sizes of its own", () => {
    expect(styles).not.toMatch(/^\s*--text-[\w-]+:/m);
  });

  test("the page keeps Tailwind's root and spacing step: no px root in index.html and no --spacing in styles.css", () => {
    expect(index).not.toMatch(/html \{[^}]*font:\s*[\d.]+px/);
    expect(styles).not.toMatch(/--spacing:/);
  });

  test("the four sizes are always emitted, for the stylesheets that read them outside Tailwind's graph", () => {
    expect(styles).toContain('@source inline("text-xs text-sm text-base text-2xl");');
  });
});

describe("blue for what waits on you, grey for counts and faces (U17)", () => {
  const tokens = readFileSync(join(APP, "kit", "tokens.css"), "utf8");
  const block = (selector: string) => must(new RegExp(`(?:^|\\n)${selector.replace(/[[\]]/g, "\\$&")} \\{([\\s\\S]*?)\\n\\}`).exec(tokens), selector)[1];
  test("attention is the blue of the accent, red only for failures", () => {
    const dark = block(":root");
    const light = block(':root[data-theme="light"]');
    expect(dark).toContain("--loki-attention: #529cca;");
    expect(dark).toContain("--loki-accent: #529cca;");
    expect(light).toContain("--loki-attention: #1a6fc4;");
    expect(light).toContain("--loki-accent: #1a6fc4;");
    expect(dark).toContain("--loki-negative: #ff7369;");
  });

  test("a row's count is grey text with no fill", () => {
    const components = readFileSync(join(APP, "components", "index.tsx"), "utf8");
    const badge = /export const LIST_BADGE_CLS = "([^"]+)"/.exec(components)?.[1] ?? "";
    expect(badge).toContain("bg-transparent");
    expect(badge).toContain("text-loki-muted");
  });

  test("an agent with no picture is a grey monogram", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { AgentFace } = await import("../app/src/workspace/agent-chip.tsx");
    const out = renderToStaticMarkup(createElement(AgentFace, { name: "friday", src: null }));
    expect(out).toContain("data-monogram");
    expect(out).toContain("var(--loki-monogram-top)");
    expect(out).not.toMatch(/hsl\(\d+ 60% 78%\)/);
  });
});

describe("the list column's slots (plan 2026-11-14-1330, U1 and U3)", () => {
  test("the owner's portal slot lets clicks through to Chats' list while no place owns it", () => {
    const slot = must(/<div[\s\S]*?ref=\{setListSlot\}[\s\S]*?\/>/.exec(shell), "the owner's list slot")[0];
    expect(slot).toContain('pointerEvents: placeOwner ? undefined : "none"');
  });
});

describe("Notion workspace hierarchy and collapsible list chrome (plan 2026-12-08)", () => {
  test("Places anchors the workspace brand at the top and SidebarFooter keeps only Settings", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { Places, SidebarFooter } = await import("../app/src/shell/sidebar.tsx");
    const topOut = renderToStaticMarkup(createElement(Places, { segment: "chats", onSelect: () => {}, waiting: 0 }));
    expect(topOut).toContain('data-sidebar-brand=""');
    expect(topOut).toContain(">loki<");
    const footerOut = renderToStaticMarkup(createElement(SidebarFooter, { compact: false, onSettings: () => {} }));
    expect(footerOut).toContain("Settings");
    expect(footerOut).not.toContain("data-sidebar-brand");
    expect(footerOut).not.toContain(">loki<");
  });

  test("ContentList hides the search input behind Filter List when query is empty and reveals it when filtering", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { ContentList } = await import("../app/src/shell/content-list.tsx");
    const emptyOut = renderToStaticMarkup(
      createElement(ContentList, {
        label: "All Chats",
        title: "All Chats",
        rows: [],
        selectedId: null,
        onSelect: () => {},
        onEnter: () => {},
        empty: "None",
        query: "",
        onQuery: () => {},
      }),
    );
    expect(emptyOut).toContain('aria-label="Filter List"');
    expect(emptyOut).not.toContain('aria-label="Search All Chats"');
    const filteringOut = renderToStaticMarkup(
      createElement(ContentList, {
        label: "All Chats",
        title: "All Chats",
        rows: [],
        selectedId: null,
        onSelect: () => {},
        onEnter: () => {},
        empty: "None",
        query: "deploy",
        onQuery: () => {},
      }),
    );
    expect(filteringOut).toContain('aria-label="Search All Chats"');
  });

  test("the live indicator dot uses calm monochrome muted ink rather than green pulse", () => {
    const liveRule = /\.loki-list-row-live \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(liveRule).toContain("background: var(--loki-muted);");
    expect(liveRule).not.toContain("var(--loki-positive)");
  });
});
