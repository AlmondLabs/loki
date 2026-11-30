import { describe, expect, test } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { must } from "./fixtures/must.ts";

const APP = join(import.meta.dirname, "..", "app", "src");
const tokens = "\n" + readFileSync(join(APP, "kit", "tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const styles = "\n" + readFileSync(join(APP, "styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const readPhone = (file: string) => readFileSync(join(APP, "phone", file), "utf8");

const blockOf = (css: string, selector: string) => {
  const start = css.lastIndexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`no block for ${selector}`);
  return css.slice(start, css.indexOf("\n}", start + 1));
};
const ruleOf = (css: string, selector: string) => must(new RegExp(`\\n${selector.replace(/[.[\]()]/g, "\\$&")} \\{([^}]*)\\}`).exec(css), selector)[1];
const alpha = (rgba: string) => Number(must(/rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/.exec(rgba), rgba)[1]);
const token = (block: string, name: string) => must(new RegExp(`\\s--loki-${name}:\\s*([^;]+);`).exec(block), name)[1].trim();

describe("the phone's glass (U1)", () => {
  test("night and day each declare the phone's own translucent glass, strong glass and blur", () => {
    for (const selector of [".loki-phone", ':root[data-theme="light"] .loki-phone']) {
      const block = blockOf(tokens, selector);
      for (const name of ["glass", "glass-strong"]) {
        const value = token(block, name);
        expect(value).toMatch(/^rgba\(/);
        expect(alpha(value)).toBeLessThan(1);
      }
      expect(alpha(token(block, "glass"))).toBeLessThan(alpha(token(block, "glass-strong")));
      expect(token(block, "glass-blur")).toMatch(/^blur\(/);
      expect(token(block, "glass-hi")).toMatch(/^rgba\(/);
    }
    expect(blockOf(tokens, ".loki-phone")).not.toMatch(/backdrop-filter/);
  });

  test("under Increase Contrast the glass is the phone's panel, with no blur and the controls' stronger edge", () => {
    const idx = tokens.lastIndexOf("@media (prefers-contrast: more)");
    const media = must(/@media \(prefers-contrast: more\) \{([\s\S]*?\n\})/.exec(tokens.slice(idx)), "the contrast block")[1];
    expect(media).toMatch(/--loki-glass:\s*var\(--loki-panel\);/);
    expect(media).toMatch(/--loki-glass-strong:\s*var\(--loki-panel\);/);
    expect(media).toMatch(/--loki-glass-blur:\s*none;/);
    expect(media).toMatch(/--loki-glass-edge:\s*var\(--loki-control-border\);/);
    expect(media).toMatch(/--loki-glass-hi:\s*transparent;/);
  });

  test("the tab bar, Search and compose draw from the glass utility, never a blur of their own", () => {
    expect(readPhone("tab-bar.tsx")).toContain("glass shadow-float");
    expect(readPhone("home.tsx")).toContain("loki-phone-compose");
    expect(readPhone("home.tsx")).toContain("glass shadow-float");
    expect(styles).not.toMatch(/loki-phone[^\n]*backdrop-filter:\s*blur\(/);
  });

  test("covers U2: bottom sheets and the phone's popover use glass-strong", () => {
    expect(readPhone("ui.tsx")).toContain("loki-phone-sheet grid !border-0 glass-strong");
    expect(ruleOf(styles, '.loki-phone .loki-dock [data-slot="input-group"],\n.loki-phone .loki-popover')).toContain("background: var(--loki-glass-strong);");
  });

  test("covers U2: the sheets that fill the screen stay solid, as iOS's large sheets are", () => {
    const ui = readPhone("ui.tsx");
    expect(ui).toContain("PHONE_SOLID_SHEET");
    expect(ui).toContain("bg-loki-bg [backdrop-filter:none]");
  });

  test("covers U3: the top bar floats over its screen on a fade of the ground, with no blur of its own", () => {
    const ui = readPhone("ui.tsx");
    expect(ui).toContain("absolute top-0 inset-x-0");
    expect(ui).toContain("linear-gradient(var(--loki-bg) 75%, transparent)");
    expect(ui).not.toContain("backdropFilter");
  });

  test("covers U3: the bar's back and actions are glass capsules drawn from the utility", () => {
    expect(readPhone("ui.tsx")).toContain('PHONE_CAPSULE = "flex-none flex items-center rounded-full glass"');
  });

  test("covers U3: each screen's scroller starts below its own bar, and every page starts with none", () => {
    const ui = readPhone("ui.tsx");
    expect(ui).toContain('flush ? "var(--phone-top-clearance)" : "calc(var(--phone-top-clearance) + var(--phone-space-3))"');
    expect(readPhone("flow.tsx")).toContain("calc(var(--phone-top-clearance) + var(--phone-space-1))");
    expect(blockOf(tokens, ".loki-phone")).toContain("--phone-top-clearance: 0px;");
  });

  test("covers U3: Home's header and Search's bar float the same way, each measuring itself", () => {
    const home = readPhone("home.tsx");
    const search = readPhone("search.tsx");
    expect(home).toContain("<header\n      ref={top}");
    expect(search).toContain("<header\n        ref={top}");
    for (const source of [home, search]) expect(source).toContain("const top = useTopClearance<HTMLElement>();");
  });

  test("covers U3: Home's menu pill and the search field are glass", () => {
    expect(readPhone("home.tsx")).toContain("flex items-center flex-none pr-1 rounded-full glass");
    expect(readPhone("search.tsx")).toContain("loki-phone-search-field");
    expect(readPhone("search.tsx")).toContain("glass text-loki-muted");
  });

  test("covers U4: the conversation's header floats like a top bar, its links row riding inside it", () => {
    const screen = readPhone("conversation-screen.tsx");
    expect(screen).toContain("<header\n      ref={top}");
    const header = must(/<header\s+ref=\{top\}[\s\S]*?<\/header>/.exec(screen), "the header")[0];
    expect(header).toContain("{links}");
    expect(screen).toMatch(/links=\{\s*view\.links\?\.length \|\| view\.subagents\?\.length \? \(\s*<div className="pt-2 loki-chat-strips">/);
  });

  test("covers U4: back and actions are glass circles; the agent's name is bare between them", () => {
    expect(readPhone("ui.tsx")).toContain("PHONE_CIRCLE");
    expect(readPhone("ui.tsx")).toContain("rounded-full glass");
    const screen = readPhone("conversation-screen.tsx");
    expect(screen).toContain("border-0 rounded-full bg-transparent");
  });

  test("covers U4: the thread runs under the header and the dock, padded by both their heights", () => {
    const thread = ruleOf(styles, ".loki-phone-convo-body [data-thread-scroll]");
    expect(thread).toMatch(/padding-top: calc\(var\(--phone-top-clearance\) \+ var\(--phone-space-4\)\) !important;/);
    expect(thread).toMatch(/padding-bottom: calc\(var\(--loki-dock-height\) \+ var\(--phone-space-4\)\) !important;/);
    expect(readPhone("conversation-screen.tsx")).toContain("loki-phone-convo-body relative");
  });

  test("covers U5: interactive controls meet 44-point touch sizing and small faces expand via ::after", () => {
    expect(readPhone("search.tsx")).toContain("min-h-11");
    for (const sel of [
      ".loki-phone .loki-msg-action::after",
      ".loki-phone .loki-file-chip-remove::after",
      ".loki-phone :is(.loki-steps-line, .loki-steps-failure)::after",
      ".loki-phone .loki-chip.loki-suggestion-chip::after",
    ]) {
      expect(styles).toContain(sel);
    }
  });

  test("covers U4: the jump-to-latest chip sits above the floating dock, where it can be seen and tapped", () => {
    expect(styles).toContain(".loki-phone-convo-body .loki-latest-chip");
    expect(styles).toContain("bottom: calc(var(--loki-dock-height) + var(--phone-space-3)) !important;");
  });

  test("a Flow card's thread ends above the card's floating dock, and its jump-to-latest chip rides above it", () => {
    const thread = ruleOf(styles, ".loki-phone-card [data-thread-scroll]");
    expect(thread).toMatch(/padding-bottom: calc\(var\(--loki-dock-height\) \+ var\(--phone-space-2\)\) !important;/);
    expect(thread).toContain("scroll-padding-bottom: var(--loki-dock-height);");
    expect(styles).toContain(".loki-phone-card .loki-latest-chip");
  });

  test("the old navigation material is gone from the app", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : [path];
      });
    const users = files(APP).filter((path) => /--phone-nav-(surface|border)/.test(readFileSync(path, "utf8")));
    expect(users).toEqual([]);
  });
});

describe("a Flow card that is all message (plan 2026-11-19-2250)", () => {
  test("the folded reply box hands iOS no gesture, so it can drag up; the card body still scrolls (R3, R5)", () => {
    expect(ruleOf(styles, ".loki-phone-card [data-reply-handle]")).toMatch(/touch-action:\s*none;/);
    expect(ruleOf(styles, ".loki-phone-card [data-reply-handle] textarea")).toMatch(/pointer-events:\s*none;/);
    expect(readPhone("flow-card.tsx")).toContain("touch-pan-y");
    expect(readPhone("flow-card.tsx")).toContain("overflow-y-auto");
  });
  test("an email, Slack or Jira card keeps its reply box at the bottom while the thread scrolls above it", () => {
    const card = readPhone("flow-card.tsx");
    expect(card).toContain("overflow-y-auto overscroll-contain touch-pan-y");
    expect(card).toContain("flex-none pt-2 px-4 pb-3");
  });
  test("the card's ⋯ is a full touch target, and its thread shows no day pill (R8, R18)", () => {
    expect(readPhone("flow-card.tsx")).toContain("w-11 h-11");
    expect(styles).toMatch(
      /\.loki-phone \.loki-phone-card \.loki-msg-day-pill-wrap,\s*\.loki-phone \.loki-phone-card \.loki-msg-day::before \{\s*display: none;/,
    );
  });
});
