import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "bun:test";
import { harnessOf, harnesses, type ChatEngineView, type ModelEntry } from "../core/models.ts";
import { engineCommands, LOKI_COMMANDS } from "../core/attention/commands.ts";
import { applyChatEvent, emptyLive } from "../core/attention/model.ts";
import { agentModes } from "../app/src/chat/permission-mode.tsx";
import { engineControls } from "../app/src/chat/engine-controls.ts";
import { ApprovalProposal } from "../app/src/item/proposal.tsx";
import { deskConversation } from "../app/src/workspace/workspace-conversation.ts";

const CLAUDE: ChatEngineView = {
  agent: "claude-code",
  name: "Claude Code",
  model: "default",
  modes: [
    { id: "default", name: "Default", description: "asks before edits" },
    { id: "plan", name: "Plan", description: null },
    { id: "dontAsk", name: "Don't Ask", description: null },
    { id: "bypassPermissions", name: "Bypass Permissions", description: null },
  ],
  commands: [
    { name: "review", description: "review the changes", hint: "[branch]" },
    { name: "model", description: "Claude's own model command", hint: null },
  ],
};

const entry = (handle: string): ModelEntry => ({ id: handle, handle, label: handle });
const ENTRIES = [entry("anthropic/claude-fable-5"), entry("acp:claude-code/default"), entry("acp:claude-code/sonnet"), entry("acp:codex/default")];

describe("a chat's engine in the app (plan 020)", () => {
  test("every harness is open when idle; while busy, only the chat's own", () => {
    const tabs = (chat: string | null, busy: boolean) => harnesses(ENTRIES, chat, busy).map((h) => [h.id, h.name, h.locked]);
    expect(tabs(null, false)).toEqual([
      [null, "loki", false],
      ["claude-code", "acp:claude-code/default", false],
      ["codex", "acp:codex/default", false],
    ]);
    expect(tabs("claude-code", false)).toEqual([
      [null, "loki", false],
      ["claude-code", "acp:claude-code/default", false],
      ["codex", "acp:codex/default", false],
    ]);
    expect(tabs(null, true).filter((t) => !t[2])).toEqual([[null, "loki", false]]);
    expect(tabs("claude-code", true).filter((t) => !t[2])).toEqual([["claude-code", "acp:claude-code/default", false]]);
    expect(harnesses([], null, false)).toEqual([]);
    expect([harnessOf("acp:claude-code/sonnet"), harnessOf("anthropic/claude-fable-5"), harnessOf(null), harnessOf("acp:")]).toEqual([
      "claude-code",
      null,
      null,
      null,
    ]);
  });

  test("an ACP chat's commands: loki's, the ones loki runs, then the agent's, with loki's winning a shared name", () => {
    const ids = engineCommands(CLAUDE).map((c) => c.id);
    expect(ids).toEqual([...LOKI_COMMANDS.map((c) => c.id), "reflect", "doctor", "review"]);
    expect(engineCommands(CLAUDE).find((c) => c.id === "review")).toMatchObject({ where: "harness", args: "[branch]" });
  });

  test("the agent's modes in its own words; one that lets everything run is the open door", () => {
    const modes = agentModes(CLAUDE);
    expect(modes.map((m) => [m.id, m.short, m.fill])).toEqual([
      ["default", "default", 0.5],
      ["plan", "plan", 0.5],
      ["dontAsk", "don't ask", 0.5],
      ["bypassPermissions", "bypass permissions", 0],
    ]);
    expect(modes[1].description).toBe("Claude Code's plan mode");
  });

  test("Muse Code's allowAll mode is marked as the open door while its guarded modes stay muted", () => {
    const modes = agentModes({
      agent: "muse",
      name: "Muse Code",
      model: "default",
      modes: [
        { id: "allowAll", name: "Allow all", description: null },
        { id: "promptUnmatched", name: "Ask before unmatched actions", description: null },
        { id: "onRequest", name: "Ask on request", description: null },
        { id: "denyUnmatched", name: "Deny unmatched actions", description: null },
      ],
      commands: [],
    });
    expect(modes.map((m) => [m.id, m.fill])).toEqual([
      ["allowAll", 0],
      ["promptUnmatched", 0.5],
      ["onRequest", 0.5],
      ["denyUnmatched", 0.5],
    ]);
  });

  test("OpenCode's build and plan modes stay muted and slash-containing model handles parse cleanly", () => {
    const modes = agentModes({
      agent: "opencode",
      name: "OpenCode",
      model: "default",
      modes: [
        { id: "build", name: "Build", description: null },
        { id: "plan", name: "Plan", description: null },
      ],
      commands: [],
    });
    expect(modes.map((m) => [m.id, m.fill])).toEqual([
      ["build", 0.5],
      ["plan", 0.5],
    ]);
    expect(harnessOf("acp:opencode/anthropic/claude-sonnet-4-5")).toBe("opencode");
  });

  test("the engine arrives with the chat's state and leaves when the chat goes back to loki", () => {
    const l = emptyLive();
    expect(applyChatEvent(l, { kind: "device", engine: CLAUDE }).changed).toBe(true);
    expect(l.engine).toEqual(CLAUDE);
    expect(applyChatEvent(l, { kind: "device", engine: { ...CLAUDE } }).changed).toBe(false);
    expect(applyChatEvent(l, { kind: "device", mode: "plan" }).changed).toBe(true);
    expect(l.mode).toBe("plan");
    expect(applyChatEvent(l, { kind: "device", mode: null }).changed).toBe(true);
    expect(l.mode).toBeUndefined();
    expect(l.engine).toEqual(CLAUDE);
    expect(applyChatEvent(l, { kind: "device", engine: null }).changed).toBe(true);
    expect(l.engine).toBeNull();
  });

  test("engineControls marks chats busy only when streaming, thinking, or awaiting approval or question", () => {
    expect(engineControls({ status: undefined, approval: null, question: null, engine: null, mode: "strict" }, undefined).busy).toBe(false);
    expect(engineControls({ status: "idle", approval: null, question: null, engine: null, mode: "strict" }, undefined).busy).toBe(false);
    expect(engineControls({ status: "thinking", approval: null, question: null, engine: null, mode: "strict" }, undefined).busy).toBe(true);
    expect(engineControls({ status: "streaming", approval: null, question: null, engine: null, mode: "strict" }, undefined).busy).toBe(true);
    expect(
      engineControls(
        {
          status: "idle",
          approval: { request_id: "a1", tool_name: "bash", input: {} },
          question: null,
          engine: null,
          mode: "strict",
        },
        undefined,
      ).busy,
    ).toBe(true);
    expect(
      engineControls(
        {
          status: "idle",
          approval: null,
          question: { question_id: "q1", kind: "question", title: "Choose", questions: [] },
          engine: null,
          mode: "strict",
        },
        undefined,
      ).busy,
    ).toBe(true);
    // Unmapped ACP mode string on loki is filtered out rather than passed through raw.
    expect(engineControls({ status: "idle", approval: null, question: null, engine: null, mode: "plan" }, undefined).mode).toBeNull();
  });

  test("ApprovalProposal renders labeled buttons when ACP offers multiple options per kind", () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalProposal, {
        approval: {
          requestId: "r1",
          toolName: "Ready to code?",
          input: {},
          at: "2026-12-05T00:00:00.000Z",
          options: [
            { id: "bypass", label: "Yes, bypass permissions", kind: "allow_always" },
            { id: "accept-edits", label: "Yes, auto-accept edits", kind: "allow_always" },
            { id: "no", label: "No, keep planning", kind: "reject_once" },
          ],
        },
        onApprove: () => {},
      }),
    );
    expect(html).toContain("Yes, bypass permissions");
    expect(html).toContain("Yes, auto-accept edits");
    expect(html).toContain("No, keep planning");
    expect(html).toContain('data-option-id="accept-edits"');
    expect(html).not.toContain("Always Allow…");
  });

  test("deskConversation ignores stale previous-harness desk.mode on ACP chats when cleared on deskChat", () => {
    const viewOnly = (deskMode: string | null, chatMode: string | null | undefined, engine: ChatEngineView | null) =>
      deskConversation(
        { scope: "c1", title: null, mode: deskMode, model: null, reasoningEffort: null, attention: { available: true }, desks: { list: [] } } as never,
        { commands: [] } as never,
        {
          deskRuntime: { agent_id: "ada", conversation_id: "c1" },
          deskChat: { status: "idle", mode: chatMode ?? undefined, engine, links: [], subagents: [] },
          pendingApproval: null,
          pendingQuestion: null,
        } as never,
        {},
        [],
      ).view.mode;

    expect(viewOnly("unrestricted", undefined, CLAUDE)).toBeNull();
    expect(viewOnly("plan", undefined, CLAUDE)).toBe("plan");
    expect(viewOnly("strict", undefined, null)).toBe("strict");
  });
});
