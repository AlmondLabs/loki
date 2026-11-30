import { describe, expect, test } from "vitest";
import { afterSegmentKey } from "../app/src/settings/preferences.ts";
import { createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GROUPS, PAGES, PAGE_ICON, pageAfterKey, pageTitle, pagesMatching, savedPage } from "../app/src/settings/pages.ts";
import { PageList } from "../app/src/settings/page-list.tsx";
import { Phone, type PhoneApi } from "../app/src/settings/phone.tsx";
import { GlobalKeyRow, FlowPage, Settings, type ReturnTimesApi, type SettingsProps } from "../app/src/settings/settings.tsx";
import { ReflectionSettings } from "../app/src/settings/reflection.tsx";
import { PopUp } from "../app/src/settings/layout.tsx";
import { RETURN_TIMES_DEFAULT, type ReturnTimes } from "../core/attention/rest.ts";
import { must } from "./fixtures/must.ts";
import { lanStatusFromFrame } from "../app/src/phone/model.ts";
import { shortcutAvailable, type GlobalShortcut } from "../app/src/shell/use-global-shortcut.ts";
import { dictateTitle, dictationSupported } from "../app/src/chat/use-dictation.ts";
import { notYetOn } from "../app/src/workspace/env.ts";

describe("Preferences: the segment keys over the sheet", () => {
  test("⌘, (and ⌘6, the same binding) opens Preferences over any section and closes it when open; the section stays", () => {
    for (const s of ["chats", "flow", "goals", "agents", "learn"] as const) {
      expect(afterSegmentKey("segment.settings", { segment: s, preferences: false })).toEqual({ segment: s, preferences: true });
      expect(afterSegmentKey("segment.settings", { segment: s, preferences: true })).toEqual({ segment: s, preferences: false });
    }
  });
  test("⌘2 while Preferences is open closes it and shows the Inbox; ⌘1, ⌘4 and ⌘5 likewise go to their section", () => {
    expect(afterSegmentKey("segment.flow", { segment: "agents", preferences: true })).toEqual({ segment: "flow", preferences: false });
    expect(afterSegmentKey("segment.chats", { segment: "learn", preferences: true })).toEqual({ segment: "chats", preferences: false });
    expect(afterSegmentKey("segment.agents", { segment: "agents", preferences: false })).toEqual({ segment: "agents", preferences: false });
  });
  test("an old window that saved settings as its segment reopens on the desk", () => {
    expect(afterSegmentKey("segment.chats", { segment: "settings", preferences: false })).toEqual({ segment: "chats", preferences: false });
    expect(afterSegmentKey("segment.settings", { segment: "settings", preferences: false })).toEqual({ segment: "chats", preferences: true });
  });
});

describe("Preferences: the section list", () => {
  test("the groups hold every page once, and the list is the groups' pages in order", () => {
    expect(GROUPS.map((g) => g.title)).toEqual(["General", "Models and tools", "Your devices", "Flow and Learn", "Labels", "loki"]);
    expect(PAGES.map((p) => pageTitle(p.id))).toEqual([
      "Appearance",
      "Chat",
      "Keyboard shortcuts",
      "Providers",
      "Engines",
      "MCP servers",
      "Skills",
      "Macs",
      "Phone",
      "Flow",
      "Accounts",
      "Goals",
      "Learn",
      "Reflection",
      "Labels",
      "About",
      "Usage",
    ]);
    expect(new Set(PAGES.map((p) => p.id)).size).toBe(PAGES.length);
    for (const p of PAGES) expect(pageTitle(p.id)[0]).toBe(pageTitle(p.id)[0].toUpperCase());
  });

  test("a saved page opens as it was; the old Files page id opens About; none opens the first page", () => {
    expect(savedPage("skills")).toBe("skills");
    expect(savedPage("files")).toBe("loki");
    expect(savedPage(null)).toBe("appearance");
    expect(savedPage("harness")).toBe("appearance");
  });

  test("the filter keeps pages by name, group or word, case aside; empty keeps them all", () => {
    expect(pagesMatching("")).toEqual(PAGES.map((p) => p.id));
    expect(pagesMatching("  ")).toEqual(PAGES.map((p) => p.id));
    expect(pagesMatching("pair")).toEqual(["macs", "phone"]);
    expect(pagesMatching("DEVICES")).toEqual(["macs", "phone"]);
    expect(pagesMatching("dark")).toEqual(["appearance"]);
    expect(pagesMatching("shortcuts")).toEqual(["keys"]);
    expect(pagesMatching("zzz")).toEqual([]);
    expect(pagesMatching("inbox")).toEqual(["flow"]);
    expect(pagesMatching("flow")).toEqual(["flow", "accounts", "goals", "learn", "reflection"]);
    expect(pagesMatching("reflection")).toEqual(["reflection"]);
  });
});

describe("Preferences: the section list is a vertical tablist of pages (plan 2026-11-15-1035, U6)", () => {
  test("↓ from a group's last page goes to the next group's first, ↑↓ stop at the ends, Home and End jump; other keys are not the list's", () => {
    expect(pageAfterKey("appearance", "ArrowDown")).toBe("chat");
    expect(pageAfterKey("keys", "ArrowDown")).toBe("providers");
    expect(pageAfterKey("providers", "ArrowUp")).toBe("keys");
    expect(pageAfterKey("appearance", "ArrowUp")).toBeNull();
    expect(pageAfterKey("usage", "ArrowDown")).toBeNull();
    expect(pageAfterKey("chat", "Home")).toBe("appearance");
    expect(pageAfterKey("chat", "End")).toBe("usage");
    expect(pageAfterKey("chat", "ArrowRight")).toBeNull();
    expect(pageAfterKey("chat", "Enter")).toBeNull();
  });
  test("with a filter the keys walk the pages it left, from a page it hid too", () => {
    const left = pagesMatching("pair");
    expect(pageAfterKey("macs", "ArrowDown", left)).toBe("phone");
    expect(pageAfterKey("skills", "ArrowDown", left)).toBe("macs");
    expect(pageAfterKey("appearance", "ArrowDown", pagesMatching("dark"))).toBeNull();
    expect(pageAfterKey("skills", "ArrowDown", [])).toBeNull();
  });
  test("each page is in one group and has its symbol", () => {
    for (const p of PAGES) expect(GROUPS.filter((g) => g.pages.includes(p.id))).toHaveLength(1);
    for (const p of PAGES) expect(PAGE_ICON[p.id].tint).toMatch(/^var\(--loki-label-[0-7]\)$/);
  });
  test("each page is a tab; the chosen one is the one Tab stop and says it is selected; the groups are headings, not tabs", () => {
    const out = renderToStaticMarkup(createElement(PageList, { page: "skills", onPick: () => {} }));
    expect(out).toContain('role="tablist"');
    expect(out).toContain('aria-orientation="vertical"');
    const tabs = [...out.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map((m) => m[0]);
    expect(tabs).toHaveLength(PAGES.length);
    const chosen = tabs.filter((t) => t.includes('aria-selected="true"'));
    expect(chosen).toHaveLength(1);
    expect(chosen[0]).toContain('data-page="skills"');
    expect(chosen[0]).toContain('tabindex="0"');
    expect(tabs.filter((t) => t.includes('tabindex="-1"'))).toHaveLength(PAGES.length - 1);
    expect([...out.matchAll(/<div aria-hidden="true" class="pt-3[^"]*">([^<]+)</g)].map((m) => m[1])).toEqual(GROUPS.map((g) => g.title));
  });
});

describe("Mac extras only on the Mac (plan 014 U3, R3)", () => {
  const text = (html: string) =>
    html
      .replace(/&#x27;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&");
  const status = { ...lanStatusFromFrame({ enabled: true, address: "192.168.1.20", appServed: true }), via: "lan" as const };
  const phone: PhoneApi = {
    status,
    devices: [],
    lastCode: { code: "K7PQ2M", url: "http://192.168.1.20:41415/pair?c=K7PQ2M", expiresAt: new Date(Date.now() + 600_000).toISOString() },
    refresh: () => {},
    setEnabled: () => {},
    setVia: () => {},
    setServe: () => {},
    beginPair: () => {},
    forget: () => {},
  };
  const shortcut: GlobalShortcut = { available: true, enabled: true, error: null, set: () => {} };

  test("AE4: Preferences › phone on Linux says pairing is not on Linux yet, with no pairing code, switch or route", () => {
    const out = text(renderToStaticMarkup(createElement(Phone, { phone, connected: true, os: "linux" })));
    expect(out).toContain("Phone pairing isn't on Linux yet");
    expect(out).not.toContain("K7PQ2M");
    expect(out).not.toContain('role="switch"');
    expect(out).not.toContain("Tailscale");
    expect(out).not.toContain("asking the mod");
    expect(text(renderToStaticMarkup(createElement(Phone, { phone, connected: false, os: "windows" })))).toContain("Phone pairing isn't on Windows yet");
  });
  test("the Mac's phone page is as it was: the switch, the route and the code", () => {
    const out = text(renderToStaticMarkup(createElement(Phone, { phone, connected: true, os: "macos" })));
    expect(out).toContain('role="switch"');
    expect(out).toContain("Phones can reach this Mac");
    expect(out).toContain("K7PQ2M");
    expect(out).not.toContain("isn't on");
    expect(renderToStaticMarkup(createElement(Phone, { phone, connected: true }))).toBe(
      renderToStaticMarkup(createElement(Phone, { phone, connected: true, os: "macos" })),
    );
  });
  test("the global-shortcut row on Windows says it is not there yet, with no switch and no Mac key", () => {
    const out = text(renderToStaticMarkup(createElement(GlobalKeyRow, { shortcut, os: "windows" })));
    expect(out).toContain("isn't on Windows yet");
    expect(out).not.toContain('role="switch"');
    expect(out).not.toContain("⌥");
    expect(text(renderToStaticMarkup(createElement(GlobalKeyRow, { shortcut, os: "linux" })))).toContain("isn't on Linux yet");
  });
  test("on the Mac the global-shortcut row is ⌥Space with its switch, or the browser-tab line", () => {
    const out = text(renderToStaticMarkup(createElement(GlobalKeyRow, { shortcut, os: "macos" })));
    expect(out).toContain("⌥Space");
    expect(out).toContain('role="switch"');
    const tab = text(renderToStaticMarkup(createElement(GlobalKeyRow, { shortcut: { ...shortcut, available: false }, os: "macos" })));
    expect(tab).toContain("a browser tab cannot hold a system-wide key");
    expect(tab).not.toContain('role="switch"');
  });
  test("the shell holds the global shortcut on the Mac only; a browser tab never", () => {
    expect(shortcutAvailable(true, "macos")).toBe(true);
    expect(shortcutAvailable(true, "windows")).toBe(false);
    expect(shortcutAvailable(true, "linux")).toBe(false);
    expect(shortcutAvailable(false, "macos")).toBe(false);
  });
  test("the mic is in the message box on the Mac when speech recognition exists, never on Windows or Linux", () => {
    expect(dictationSupported(true, "macos", false)).toBe(true);
    expect(dictationSupported(false, "macos", false)).toBe(false);
    expect(dictationSupported(true, "windows", false)).toBe(false);
    expect(dictationSupported(true, "linux", false)).toBe(false);
  });
  test("a phone keeps its mic whatever its user agent reads as (an Android phone reads as linux)", () => {
    expect(dictationSupported(true, "linux", true)).toBe(true);
    expect(dictationSupported(false, "linux", true)).toBe(false);
  });
  test("the mic's tooltip names its key where the key is listed; a phone reading as Linux gets the mic without one", () => {
    expect(dictateTitle("macos")).toBe("dictate (⌘D)");
    expect(dictateTitle("linux")).toBe("dictate");
    expect(dictateTitle("windows")).toBe("dictate");
  });
  test("the not-yet line names the system", () => {
    expect(notYetOn("Phone pairing", "windows")).toBe("Phone pairing isn't on Windows yet");
    expect(notYetOn("Phone pairing", "linux")).toBe("Phone pairing isn't on Linux yet");
  });
});

describe("Preferences › Flow: read and later return times for each kind of card (plan 070, R15)", () => {
  const text = (html: string) => html.replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
  function page() {
    const sent: ReturnTimes[] = [];
    const api: ReturnTimesApi = { times: RETURN_TIMES_DEFAULT, set: (t) => sent.push(t) };
    return { api, sent };
  }
  interface Control {
    onPick: (v: string) => void;
    all: string[];
    chosen: string;
  }
  function controls(node: unknown, out = new Map<string, Control>()) {
    if (Array.isArray(node)) for (const n of node) controls(n, out);
    else if (
      isValidElement<{
        children?: unknown;
        label?: string;
        onPick?: (v: string) => void;
        options?: readonly string[];
        value?: string;
        labels?: Record<string, string>;
      }>(node)
    ) {
      const { label, onPick, options, value, labels = {}, children } = node.props;
      if (node.type === PopUp && label !== undefined && onPick && options && value !== undefined)
        out.set(label, { onPick, all: options.map((o) => labels[o] ?? o), chosen: labels[value] ?? value });
      controls(children, out);
    }
    return out;
  }
  function choices(api: ReturnTimesApi, label: string) {
    const c = must(controls(FlowPage({ returnTimes: api })).get(label), label);
    const face = text(renderToStaticMarkup(createElement(FlowPage, { returnTimes: api })));
    expect(face).toMatch(new RegExp(`aria-label="${label}"[^>]*>(?:(?!</button>).)*${c.chosen}`));
    return { all: c.all, chosen: c.chosen };
  }

  test("the page lists both rows with their choices, 1 hour and 1 day chosen for every kind", () => {
    const out = text(renderToStaticMarkup(createElement(FlowPage, { returnTimes: page().api })));
    expect(out).toContain("Read rests a card for");
    expect(out).toContain("Later brings a card back after");
    for (const label of ["Read rests chats for", "Read rests email for"]) {
      expect(choices(page().api, label)).toEqual({ all: ["10 Min", "30 Min", "1 Hour", "3 Hours"], chosen: "1 Hour" });
    }
    for (const label of ["Later brings chats back after", "Later brings email back after", "Later brings Slack back after", "Later brings Jira back after"]) {
      expect(choices(page().api, label)).toEqual({ all: ["3 Hours", "1 Day", "2 Days", "1 Week"], chosen: "1 Day" });
    }
    expect(out).not.toContain("Read rests Slack for");
    expect(out).not.toContain("Read rests Jira for");
    expect(out).toContain("a Jira card is done once read");
    expect(out).toContain("a Jira card has no archive and read ends it");
  });

  test("a set from before Jira shows Jira's later as the default, and a pick sends Jira's time with the rest", () => {
    const sent: ReturnTimes[] = [];
    const older: ReturnTimes = { read_first: RETURN_TIMES_DEFAULT.read_first, later: { chat: "1d", email: "1d", slack: "1w" } };
    const api: ReturnTimesApi = { times: older, set: (t) => sent.push(t) };
    expect(choices(api, "Later brings Jira back after").chosen).toBe("1 Day");
    must(controls(FlowPage({ returnTimes: api })).get("Later brings Jira back after"), "Jira's later control").onPick("3h");
    expect(sent).toEqual([{ ...older, later: { ...older.later, jira: "3h" } }]);
  });

  test("picking 2 days for email's later return sends that one change to the daemon, the rest as they were", () => {
    const { api, sent } = page();
    must(controls(FlowPage({ returnTimes: api })).get("Later brings email back after"), "email's later control").onPick("2d");
    expect(sent).toEqual([{ ...RETURN_TIMES_DEFAULT, later: { chat: "1d", email: "2d", slack: "1d", jira: "1d" } }]);
    must(controls(FlowPage({ returnTimes: api })).get("Read rests chats for"), "chats' read control").onPick("10m");
    expect(sent[1]).toEqual({ ...RETURN_TIMES_DEFAULT, read_first: { chat: "10m", email: "1h" } });
  });
});

describe("Preferences › Reflection: global reflection and fallback settings", () => {
  test("says it is reading its settings before the daemon answers", () => {
    const never = () => new Promise<never>(() => {});
    const html = renderToStaticMarkup(createElement(ReflectionSettings, { reflect: { get: never, set: never, run: never } }));
    expect(html).toContain("Reading the settings…");
    expect(html).not.toContain("did not answer");
  });
});

describe("Preferences sidebar scrolling", () => {
  test("keeps data-drag-region on a top spacer rather than the scrollable nav container", () => {
    const ok = () => Promise.resolve();
    const none = () => Promise.resolve(null);
    const nope = () => Promise.resolve(false);
    const html = renderToStaticMarkup(
      createElement(Settings, {
        chatLink: "closed",
        modConnection: "closed",
        deskCount: 0,
        providers: null,
        onLoadProviders: ok,
        onConnectProvider: none,
        onDisconnectProvider: none,
        onModelsChanged: () => {},
        daemon: null,
        phone: { status: null, error: null, busy: false, refresh: ok, enable: ok, disable: ok, addDevice: none, renameDevice: ok, forgetDevice: ok },
        macs: {
          snapshot: null,
          error: null,
          busy: false,
          code: null,
          codeError: null,
          connectError: null,
          refresh: ok,
          showCode: ok,
          clearCode: () => {},
          connect: nope,
          rename: ok,
          forget: ok,
        },
        globalSkills: { skills: null, busy: false, error: null, refresh: ok, inspect: none, delete: ok, install: none },
        mcp: {
          view: null,
          error: null,
          busy: false,
          secrets: [],
          approvals: null,
          refresh: ok,
          add: ok,
          update: ok,
          remove: ok,
          test: none,
          saveSecret: ok,
          deleteSecret: ok,
          startSignIn: none,
          signOut: ok,
          allowAlways: ok,
          removeAlways: ok,
        },
        accounts: {
          accounts: [],
          otherMacs: [],
          error: null,
          busy: false,
          customOAuth: false,
          googleApp: { configured: false },
          refresh: ok,
          addGmail: none,
          addSlack: none,
          addJira: none,
          reconnect: none,
          move: ok,
          remove: ok,
          saveGoogleApp: ok,
          removeGoogleApp: ok,
        },
        agents: [],
        engines: { engines: [], error: null, busy: false, refresh: ok, setDefault: ok },
        labels: { labels: [], busy: false, refresh: ok, rename: ok, color: ok, remove: ok },
        update: { state: { status: "idle" }, channel: "stable", check: ok, restart: ok, setChannel: ok },
        working: false,
        shortcut: { current: null, available: [], error: null, busy: false, set: ok, clear: ok },
        recall: {
          snap: null,
          error: null,
          running: false,
          refresh: ok,
          configure: nope,
          runNow: none,
          dismissLead: ok,
          deleteCard: ok,
          reviewCard: ok,
          exportAnki: () => Promise.resolve(""),
        },
        usage: { reply: null, error: null, busy: false, refresh: ok, setRange: () => {}, setFilter: () => {} },
        returnTimes: { times: RETURN_TIMES_DEFAULT, set: () => {} },
        lanes: { lanes: [], error: null, busy: false, refresh: ok, move: ok, reorder: ok, rename: ok, remove: ok, setMode: ok },
        windowed: true,
        initialPage: "reflection",
      } as unknown as SettingsProps),
    );
    const navMatch = /<nav[^>]*aria-label="Preferences"[^>]*>/.exec(html);
    expect(navMatch?.[0]).toBeTruthy();
    expect(navMatch?.[0]).not.toContain("data-drag-region");
    expect(html).toContain('<div data-drag-region="" aria-hidden="true"');
  });
});
