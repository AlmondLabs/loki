import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { matchCommands, matchModels } from "../app/src/shell/search-sheet.tsx";
import { commandsFor, registerActions, KEYMAP } from "../app/src/shell/keymap.ts";
import { openCommandCenter, takeCommandCenter, type SharedModels } from "../app/src/shell/command-center.ts";
import { ModeSwitch, MODES } from "../app/src/chat/permission-mode.tsx";
import type { ModelEntry } from "../core/models.ts";

const ROOT = join(import.meta.dirname, "..");
const entry = (handle: string, label: string): ModelEntry => ({ id: handle, handle, label });
const models = (over: Partial<SharedModels> = {}): SharedModels => ({
  entries: [
    entry("anthropic/claude-sonnet", "Sonnet"),
    entry("openai/gpt-x", "GPT X"),
    entry("anthropic/claude-opus", "Opus"),
    entry("x/sonnet-mini", "Sonnet Mini"),
    entry("y/sonnet-max", "Sonnet Max"),
  ],
  current: "openai/gpt-x",
  currentEffort: null,
  busy: false,
  usual: [],
  agentName: "friday",
  pick: () => {},
  ...over,
});

describe("plain ⌘K's commands and models", () => {
  const release: Array<() => void> = [];
  afterEach(() => {
    for (const r of release.splice(0)) r();
  });

  test("commands are the menu-bar actions registered now and on this screen, with their keys; never ⌘K itself", () => {
    release.push(registerActions({ "chat.new": () => {}, "chat.done": () => {}, "flow.archive": () => {}, "search.open": () => {} }));
    const chats = commandsFor("chats", "macos");
    expect(chats.map((c) => `${c.label} ${c.keys ?? ""}`)).toEqual(["New Chat ⌘N", "Mark as Read ⌘⇧↵"]);
    expect(commandsFor("flow", "macos").map((c) => c.label)).toEqual(["New Chat", "Archive"]);
    expect(KEYMAP.find((b) => b.id === "search.open")?.menu).toBeTruthy();
  });

  test("a command matches when its label holds every word typed, and none show before typing", () => {
    const list = [
      { id: "chat.new", label: "New Chat…", keys: "⌘N" },
      { id: "chat.done", label: "Mark as Read", keys: null },
    ];
    expect(matchCommands(list, "")).toEqual([]);
    expect(matchCommands(list, "mark read").map((c) => c.id)).toEqual(["chat.done"]);
  });

  test("models show only with a chat open and something typed, at most three, names that start with the query first", () => {
    expect(matchModels(null, "son")).toEqual([]);
    expect(matchModels(models(), "")).toEqual([]);
    expect(matchModels(models(), "son").map((r) => r.name)).toEqual(["Sonnet", "Sonnet Mini", "Sonnet Max"]);
  });

  test("searching an ACP harness name puts it ahead of matching provider models instead of truncating it away", () => {
    const withOpenCode = models({
      entries: [
        entry("opencode/m1", "Model One"),
        entry("opencode/m2", "Model Two"),
        entry("opencode/m3", "Model Three"),
        entry("opencode/m4", "Model Four"),
        { ...entry("acp:opencode/default", "OpenCode"), is_featured: true },
      ],
      current: "opencode/m1",
    });
    expect(matchModels(withOpenCode, "opencode").map((r) => r.group.handle)).toEqual(["acp:opencode/default", "opencode/m1", "opencode/m2"]);
  });

  test("matchModels labels ACP rows with their harness name without duplicating it and leaves loki provider lines alone", () => {
    const mixed = models({
      entries: [
        entry("anthropic/claude-sonnet", "Claude Sonnet"),
        { ...entry("acp:opencode/default", "OpenCode"), description: "runs on OpenCode, signed in as you", is_featured: true },
        entry("acp:opencode/claude-sonnet", "OpenCode · Claude Sonnet"),
        { ...entry("acp:claude-code/claude-sonnet", "Claude Code · Claude Sonnet"), description: "fast coding model" },
      ],
      current: "anthropic/claude-sonnet",
    });
    const sonnet = matchModels(mixed, "sonnet");
    expect(sonnet.map((r) => [r.group.handle, r.line])).toEqual([
      ["anthropic/claude-sonnet", "anthropic"],
      ["acp:opencode/claude-sonnet", "OpenCode"],
      ["acp:claude-code/claude-sonnet", "Claude Code · fast coding model"],
    ]);
    expect(matchModels(mixed, "opencode")[0]?.line).toBe("runs on OpenCode, signed in as you");
  });
});

describe("anything opens ⌘K on a scope; the open chat's models reach it", () => {
  test("openCommandCenter reaches the shell that took it, and nothing once released", () => {
    const opened: string[] = [];
    const release = takeCommandCenter((scope) => opened.push(scope));
    expect(openCommandCenter("models")).toBe(true);
    release();
    expect(openCommandCenter("all")).toBe(false);
    expect(opened).toEqual(["models"]);
  });

  test("the conversation shares its models and modes on the desktop, ⌘⇧M and ⌘⇧P open ⌘K on their scopes; the shell passes them on", () => {
    const conversation = readFileSync(join(ROOT, "app", "src", "chat", "conversation.tsx"), "utf8");
    expect(conversation).toContain("const inCommand = !touch && hasModelPicker;");
    expect(conversation).toContain("const modesInCommand = !touch && hasModeMenu;");
    expect(conversation).toContain('<OpenScope scope="models" open={controls.pickerOpen} onOpened={controls.closePicker} />');
    expect(conversation).toContain('<OpenScope scope="permissions" open={controls.modeOpen} onOpened={controls.closeMode} />');
    expect(conversation).toContain("openCommandCenter(scope);");
    const shell = readFileSync(join(ROOT, "app", "src", "shell", "shell.tsx"), "utf8");
    expect(shell).toContain("useEffect(() => takeCommandCenter(openSearch), [openSearch]);");
    expect(shell).toMatch(/models=\{sharedModels\}\s*commands=\{commandsFor\(segment\)\}/);
    const sheet = readFileSync(join(ROOT, "app", "src", "shell", "search-sheet.tsx"), "utf8");
    expect(sheet).toContain('top="10vh"');
    expect(sheet).toContain("const MODELS_PREFIX = /^models?\\s$/i;");
  });

  test("ModeSwitch renders only the composer permission pill without a duplicate inline dropdown menu", () => {
    const permissionModeSrc = readFileSync(join(ROOT, "app", "src", "chat", "permission-mode.tsx"), "utf8");
    expect(permissionModeSrc).not.toContain("ModeMenu");
    expect(permissionModeSrc).not.toContain("Applies to this conversation");

    const out = renderToStaticMarkup(
      createElement(ModeSwitch, {
        mode: "auto",
        modes: MODES,
        controls: {
          pickerOpen: false,
          switching: false,
          modeOpen: false,
          changingMode: false,
          pickMode: () => Promise.resolve(),
          pickModel: () => Promise.resolve(),
          togglePicker: () => {},
          toggleMode: () => {},
          closePicker: () => {},
          closeMode: () => {},
        },
      }),
    );
    expect(out).toContain("loki-mode-pill");
    expect(out).not.toContain("menuitemradio");
    expect(out.match(/<button\b/g)?.length).toBe(1);
  });
});
