import { describe, expect, test } from "bun:test";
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
const token = (block: string, name: string) => must(new RegExp(`\\s--loki-${name}:\\s*([^;]+);`).exec(block), name)[1].trim();

describe("the phone's Notion surfaces (U1)", () => {
  test("night and day each declare solid surface and edge tokens with zero blur", () => {
    for (const selector of [".loki-phone", ':root[data-theme="light"] .loki-phone']) {
      const block = blockOf(tokens, selector);
      expect(token(block, "surface")).toMatch(/^#/);
      expect(token(block, "surface-edge")).toMatch(/^#/);
      expect(block).not.toMatch(/blur\(/);
    }
    expect(blockOf(tokens, ".loki-phone")).not.toMatch(/backdrop-filter/);
  });

  test("under Increase Contrast the phone strengthens borders and surface edges to the controls' stronger border", () => {
    const idx = tokens.lastIndexOf("@media (prefers-contrast: more)");
    const media = must(/@media \(prefers-contrast: more\) \{([\s\S]*?\n\})/.exec(tokens.slice(idx)), "the contrast block")[1];
    expect(media).toMatch(/--loki-border:\s*var\(--loki-control-border\);/);
    expect(media).toMatch(/--loki-surface-edge:\s*var\(--loki-control-border\);/);
  });

  test("the tab bar is a flush 5-column Notion dock and Search/Home use matte surfaces with zero blur", () => {
    const tabBar = readPhone("tab-bar.tsx");
    expect(tabBar).toContain("grid-cols-5 border-t border-loki-border bg-loki-panel");
    expect(tabBar).toContain('"Search"');
    const home = readPhone("home.tsx");
    expect(home).not.toContain("loki-phone-compose");
    expect(home).toContain('aria-label="New chat"');
    expect(styles).not.toMatch(/loki-phone[^\n]*backdrop-filter:\s*blur\(/);
  });

  test("covers U2: bottom sheets and the phone's popover use solid surface cards", () => {
    expect(readPhone("ui.tsx")).toContain("loki-phone-sheet grid border-t border-loki-border bg-loki-bg [backdrop-filter:none]");
    expect(ruleOf(styles, '.loki-phone .loki-dock [data-slot="input-group"],\n.loki-phone .loki-popover')).toContain("background: var(--loki-surface);");
  });

  test("covers U2: full sheets stay solid as well", () => {
    const ui = readPhone("ui.tsx");
    expect(ui).toContain("PHONE_SOLID_SHEET");
    expect(ui).toContain("bg-loki-bg [backdrop-filter:none]");
  });

  test("top bars are flush solid Notion headers with zero floating gradients or scroll-under clearance", () => {
    const ui = readPhone("ui.tsx");
    expect(ui).toContain("flex-none border-b border-loki-border bg-loki-bg");
    expect(ui).not.toContain("absolute top-0 inset-x-0");
    expect(ui).not.toContain("linear-gradient");
    expect(ui).not.toContain("backdropFilter");
    expect(ui).not.toContain("PHONE_CAPSULE");
    expect(ui).not.toContain("PHONE_CIRCLE");
    expect(ui).not.toContain("useTopClearance");
    expect(blockOf(tokens, ".loki-phone")).not.toContain("--phone-top-clearance");
  });

  test("each phone scroller starts directly below its normal-flow header", () => {
    const ui = readPhone("ui.tsx");
    expect(ui).not.toContain("--phone-top-clearance");
    expect(readPhone("flow.tsx")).not.toContain("--phone-top-clearance");
    expect(readPhone("flow-card.tsx")).not.toContain("--phone-top-clearance");
    expect(readPhone("search.tsx")).not.toContain("--phone-top-clearance");
    expect(readPhone("home.tsx")).not.toContain("useTopClearance");
  });

  test("Home's header and Search's bar are flush solid bars with matte search fields", () => {
    const home = readPhone("home.tsx");
    const search = readPhone("search.tsx");
    expect(home).toContain("flex-none border-b border-loki-border bg-loki-bg");
    expect(search).toContain("flex-none flex items-center gap-1 border-b border-loki-border bg-loki-bg");
    expect(search).toContain("loki-phone-search-field");
    expect(search).toContain("surface text-loki-muted");
  });

  test("the conversation header is a flush solid bar carrying links and bare icon buttons", () => {
    const screen = readPhone("conversation-screen.tsx");
    expect(screen).toContain("flex-none border-b border-loki-border bg-loki-bg");
    expect(screen).not.toContain("PHONE_CIRCLE");
    expect(screen).not.toContain("useTopClearance");
    const header = must(/<header[\s\S]*?<\/header>/.exec(screen), "the header")[0];
    expect(header).toContain("{links}");
    expect(screen).toMatch(/links=\{\s*view\.links\?\.length \|\| view\.subagents\?\.length \? \(\s*<div className="pt-2 loki-chat-strips">/);
    expect(screen).toContain("border-0 rounded-md bg-transparent");
  });

  test("the thread ends above the dock without top scroll-under !important padding", () => {
    const thread = ruleOf(styles, ".loki-phone-convo-body [data-thread-scroll]");
    expect(thread).not.toContain("padding-top");
    expect(thread).toMatch(/padding-bottom: calc\(var\(--loki-dock-height\) \+ var\(--phone-space-4\)\) !important;/);
    expect(readPhone("conversation-screen.tsx")).toContain("loki-phone-convo-body relative");
  });

  test("covers U5: interactive controls meet 44-point touch sizing and suggestion chips expand via ::after", () => {
    expect(readPhone("search.tsx")).toContain("min-h-11");
    expect(styles).toContain(".loki-phone .loki-chip.loki-suggestion-chip::after");
    expect(styles).not.toContain(".loki-model-close");
    const docViewer = readFileSync(join(APP, "chat", "document-viewer.tsx"), "utf8");
    const filePreview = readFileSync(join(APP, "chat", "file-preview.tsx"), "utf8");
    const linkHeader = readFileSync(join(APP, "chat", "link-header.tsx"), "utf8");
    const modelPicker = readFileSync(join(APP, "chat", "model-picker.tsx"), "utf8");
    const timeline = readFileSync(join(APP, "item", "timeline.tsx"), "utf8");
    expect(docViewer).toContain("size={touch ? 44 : 32}");
    expect(filePreview).toContain("size={touch ? 44 : 32}");
    expect(linkHeader).toContain("after:-inset-2");
    expect(modelPicker).toContain("size={touch ? 44 : 28}");
    expect(timeline).toContain("in-[.loki-phone]:size-11");
  });

  test("covers U4: the jump-to-latest chip sits above the floating dock, where it can be seen and tapped", () => {
    expect(styles).toContain('.loki-phone-convo-body [data-slot="message-scroller-button"]');
    expect(styles).toContain("bottom: calc(var(--loki-dock-height) + var(--phone-space-3)) !important;");
  });

  test("a Flow card's thread ends above the card's floating dock, and its jump-to-latest chip rides above it", () => {
    const thread = ruleOf(styles, ".loki-phone-card [data-thread-scroll]");
    expect(thread).toMatch(/padding-bottom: calc\(var\(--loki-dock-height\) \+ var\(--phone-space-2\)\) !important;/);
    expect(thread).toContain("scroll-padding-bottom: var(--loki-dock-height);");
    expect(styles).toContain('.loki-phone-card [data-slot="message-scroller-button"]');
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
    expect(styles).toMatch(/\.loki-phone \.loki-phone-card \[data-day-marker\] \{\s*display: none;/);
  });
});
