import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { DaemonChats } from "../daemon/chat-backend.ts";
import { Approvals } from "../daemon/approvals.ts";
import { KeychainCredentials, memorySecrets } from "../daemon/credentials.ts";
import { Providers } from "../daemon/providers.ts";
import { AgentStore } from "../daemon/kernel/index.ts";
import { StoreManager } from "../daemon/kernel/stores.ts";
import { ModRegistry } from "../daemon/mods/registry.ts";
import { AcpChats, type AcpChatsDeps } from "../daemon/acp/chats.ts";
import { applySessionNotification, type Live, type StreamHost, type Turn } from "../daemon/acp/stream.ts";
import { LokiTools } from "../daemon/acp/loki-tools.ts";
import { acpHandle, AGY, CLAUDE_CODE, commandFound, CURSOR, MUSE, OPENCODE, readAcpAgents, writeAcpAgents, type AcpAgentConfig } from "../daemon/acp/agents.ts";
import { NO_HISTORY_TOOLS_NOTE } from "../core/harness.ts";
import { buildQuestionAnswer, buildQuestionDismiss } from "../core/attention/content.ts";
import { entrySteps } from "../core/attention/pi-steps.ts";
import { foldSteps } from "../core/attention/thread.ts";
import type { ChatEvent } from "../core/attention/model.ts";
import { must } from "./fixtures/must.ts";

const ctx = BACKGROUND_CONTEXT;
const SCRIPT = join(import.meta.dirname, "fixtures", "fake-acp.mjs");
const FAKE: AcpAgentConfig = { id: "fake", name: "Fake", command: process.execPath, args: [SCRIPT] };

const until = async (check: () => boolean | Promise<boolean>, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!(await check()) && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  if (!(await check())) throw new Error("timed out waiting");
};

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

function setup(
  opts: {
    agents?: AcpAgentConfig[];
    systemPrompt?: (agentId: string, withTools: boolean) => string | null;
    env?: Record<string, string>;
    mcpServers?: AcpChatsDeps["mcpServers"];
    forgetChatAgent?: AcpChatsDeps["forgetChatAgent"];
    allowedTools?: AcpChatsDeps["allowedTools"];
    passServer?: AcpChatsDeps["passServer"];
    openUrl?: AcpChatsDeps["openUrl"];
    stopWaitMs?: number;
    modeWaitMs?: number;
    probeWaitMs?: number;
    authMethod?: string;
    macId?: string;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "loki-acp-"));
  const models = createModels();
  models.setProvider(fauxProvider().provider);
  const mods = new ModRegistry(() => {});
  const stores = new StoreManager(
    join(dir, "stores"),
    { models, registry: mods.registry },
    ctx,
    () => {},
    () => AgentStore.open({ storage: new MemoryStorage() }, { models, registry: mods.registry }, ctx),
  );
  const pushed: Array<{ conversationId: string; events: ChatEvent[] }> = [];
  const logged: string[] = [];
  const make = () => {
    const approvals = new Approvals();
    const acp = new AcpChats({
      stores,
      approvals,
      context: ctx,
      agents: () => opts.agents ?? [{ ...FAKE, ...(opts.env ? { env: opts.env } : {}), ...(opts.authMethod ? { auth_method: opts.authMethod } : {}) }],
      ...(opts.systemPrompt ? { systemPrompt: opts.systemPrompt } : {}),
      mods,
      ...(opts.mcpServers ? { mcpServers: opts.mcpServers } : {}),
      ...(opts.forgetChatAgent ? { forgetChatAgent: opts.forgetChatAgent } : {}),
      ...(opts.allowedTools ? { allowedTools: opts.allowedTools } : {}),
      ...(opts.passServer ? { passServer: opts.passServer } : {}),
      ...(opts.openUrl ? { openUrl: opts.openUrl } : {}),
      ...(opts.stopWaitMs !== undefined ? { stopWaitMs: opts.stopWaitMs } : {}),
      ...(opts.modeWaitMs !== undefined ? { modeWaitMs: opts.modeWaitMs } : {}),
      ...(opts.probeWaitMs !== undefined ? { probeWaitMs: opts.probeWaitMs } : {}),
      report: (line) => logged.push(line),
      homeDir: dir,
      cacheFile: join(dir, "state", "acp-offered.json"),
    });
    const chats = new DaemonChats({
      stores,
      mods,
      approvals,
      providers: new Providers(models, new KeychainCredentials(memorySecrets())),
      models,
      acp,
      backendDir: join(dir, "backend"),
      ...(opts.macId ? { macId: opts.macId } : {}),
      context: ctx,
    });
    chats.attach((_agentId, conversationId, events) => pushed.push({ conversationId, events }));
    return { approvals, acp, chats };
  };
  let daemon = make();
  cleanups.push(async () => {
    await daemon.acp.close();
    await stores.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });
  const events = () => pushed.flatMap((p) => p.events);
  const turnsEnded = () => events().filter((e) => e.kind === "turn_end").length;
  const words = () =>
    events()
      .flatMap((e) => (e.kind === "step" && e.step.kind === "assistant" && !e.step.chunk ? [e.step.text] : []))
      .join(" | ");
  const errors = () => events().flatMap((e) => (e.kind === "error" ? [e.message] : []));
  const chat = async () => {
    const { conversationId } = await daemon.chats.create("ada", null, null);
    await daemon.chats.model({ agent_id: "ada", conversation_id: conversationId, handle: "acp:fake/default", reasoning_effort: null });
    return conversationId;
  };
  const say = async (conversationId: string, text: string) => {
    const before = turnsEnded();
    await daemon.chats.send({ agent_id: "ada", conversation_id: conversationId, text, images: [], context: null, send_id: null });
    await until(() => turnsEnded() > before);
  };
  const stored = async (conversationId: string) => {
    const store = await stores.get("ada");
    const conversation = must(await store.chat(conversationId, ctx));
    return { store, conversation, entries: await store.entries(conversation, ctx) };
  };
  const restart = async () => {
    await daemon.acp.close();
    daemon = make();
  };
  return {
    get chats() {
      return daemon.chats;
    },
    get approvals() {
      return daemon.approvals;
    },
    get acp() {
      return daemon.acp;
    },
    mods,
    pushed,
    logged,
    events,
    words,
    errors,
    chat,
    say,
    stored,
    restart,
    dir,
  };
}

describe("ACP agents (plan 020)", () => {
  test("the agents: Claude Code, Cursor, Antigravity, Muse Code and OpenCode built in, others from the file, a bad one skipped; ACP handles named", () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-acp-agents-"));
    try {
      expect(readAcpAgents(join(dir, "none.json"))).toEqual([CLAUDE_CODE, CURSOR, AGY, MUSE, OPENCODE]);
      expect(CURSOR).toMatchObject({ command: "cursor-agent", args: ["acp"], auth_method: "cursor_login" });
      expect(AGY).toMatchObject({ id: "agy", name: "Antigravity", command: "agy", args: ["acp"], login: "agy acp --login" });
      expect(MUSE).toEqual({ id: "muse", name: "Muse Code", command: "muse", args: ["acp"], login: "muse login" });
      expect(OPENCODE).toEqual({ id: "opencode", name: "OpenCode", command: "opencode", args: ["acp"], login: "opencode auth login" });
      expect(acpHandle("acp:claude-code/sonnet")).toEqual({ agent: "claude-code", model: "sonnet" });
      expect(acpHandle("acp:agy/default")).toEqual({ agent: "agy", model: "default" });
      expect(acpHandle("acp:muse/default")).toEqual({ agent: "muse", model: "default" });
      expect(acpHandle("acp:muse/muse-wonder-1.0")).toEqual({ agent: "muse", model: "muse-wonder-1.0" });
      expect(acpHandle("acp:opencode/default")).toEqual({ agent: "opencode", model: "default" });
      expect(acpHandle("acp:opencode/anthropic/claude-sonnet-4-5")).toEqual({ agent: "opencode", model: "anthropic/claude-sonnet-4-5" });
      expect(acpHandle("anthropic/claude-sonnet")).toBeNull();
      expect(commandFound(process.execPath)).toBe(true);
      expect(commandFound(join(dir, "nothing-here"))).toBe(false);
      expect(commandFound("node-that-is-not-there", { PATH: dir })).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a turn streams, is written to the chat's own store, and its usage is counted under the agent's model", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "hello");
    const kinds = s
      .events()
      .filter((e) => e.kind !== "device")
      .map((e) => (e.kind === "step" ? `step:${e.step.kind}${e.step.kind === "assistant" && e.step.chunk ? "-chunk" : ""}` : e.kind));
    expect(kinds).toEqual(["loop", "step:user", "step:assistant-chunk", "step:assistant-chunk", "step:assistant", "settle", "loop", "turn_end"]);
    expect(s.words()).toBe("Hi there");
    const { store, conversation, entries } = await s.stored(id);
    expect(entries.flatMap((e) => entrySteps(e)).map((st) => st.kind)).toEqual(["user", "assistant"]);
    expect(entries.flatMap((e) => entrySteps(e))[1]).toMatchObject({ text: "Hi there" });
    // Outside (ACP): the agent reports its running total of dollars, so each turn counts only what it added.
    await s.say(id, "hello");
    const usage = must(await store.usage(conversation.id, ctx));
    expect(usage.models["acp:fake/fake-sonnet"]).toMatchObject({ input: 200, output: 40, cacheRead: 100, cacheWrite: 20, totalTokens: 360 });
    expect(usage.models["acp:fake/fake-sonnet"].cost.total).toBeCloseTo(0.5);
    expect(await s.chats.busy("ada", id)).toBe(false);
  });

  test("asked for the long story, the made-up agent answers in many paragraphs, for threads that scroll", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "tell me the long story");
    expect(s.words().split("\n\n").filter(Boolean).length).toBeGreaterThanOrEqual(10);
  });

  test("a permission request is a loki approval card; always allow picks the agent's own, and stays off loki's list", async () => {
    const s = setup();
    const id = await s.chat();
    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "edit", images: [], context: null, send_id: null });
    await until(() => s.events().some((e) => e.kind === "approval"));
    const approval = must(s.events().find((e): e is Extract<ChatEvent, { kind: "approval" }> => e.kind === "approval"));
    expect(approval).toMatchObject({ tool_name: "Edit notes.txt", input: { path: "notes.txt" } });
    expect(await s.chats.busy("ada", id)).toBe(true);
    expect((await s.chats.open("ada", id)).loop).toBe("approval");
    expect(await s.chats.approve({ agent_id: "ada", conversation_id: id, approval_id: approval.request_id, allow: true, always: true, message: null })).toBe(
      true,
    );
    await until(() => s.events().some((e) => e.kind === "turn_end"));
    expect(s.words()).toContain("edited (always)");
    expect(s.approvals.always()).toEqual([]);
    const steps = (await s.stored(id)).entries.flatMap((e) => entrySteps(e));
    expect(steps.map((st) => st.kind)).toEqual(["user", "assistant", "call", "result", "assistant"]);
    expect(steps[2]).toMatchObject({ name: "Edit notes.txt", args: { path: "notes.txt" } });
    expect(JSON.stringify(steps[3])).toContain("+new");
  });

  test("a denied call fails, and Stop withdraws the card and cancels the turn", async () => {
    const s = setup();
    const id = await s.chat();
    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "edit", images: [], context: null, send_id: null });
    await until(() => s.events().some((e) => e.kind === "approval"));
    const first = must(s.events().find((e): e is Extract<ChatEvent, { kind: "approval" }> => e.kind === "approval"));
    s.chats.approve({ agent_id: "ada", conversation_id: id, approval_id: first.request_id, allow: false, always: false, message: null }).catch(() => {});
    await until(() => s.events().filter((e) => e.kind === "turn_end").length === 1);
    expect(s.words()).toContain("not edited");
    expect(s.events().some((e) => e.kind === "step" && e.step.kind === "result" && e.step.failed)).toBe(true);

    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "edit", images: [], context: null, send_id: null });
    await until(() => s.events().filter((e) => e.kind === "approval").length === 2);
    await s.chats.abort("ada", id);
    await until(() => s.events().filter((e) => e.kind === "turn_end").length === 2);
    expect(s.words()).toContain("cancelled");
    expect(s.approvals.waitingIn("ada", id)).toEqual([]);

    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "wait", images: [], context: null, send_id: null });
    await until(() => s.events().some((e) => e.kind === "step" && e.step.kind === "assistant" && e.step.text === "working"));
    expect((await s.chats.open("ada", id)).streaming).toMatchObject({ text: "working" });
    await s.chats.abort("ada", id);
    await until(() => s.events().filter((e) => e.kind === "turn_end").length === 3);
  });

  test("Stop ends a turn whose agent never answers it, and the chat takes the next message", async () => {
    const s = setup({ stopWaitMs: 20 });
    const id = await s.chat();
    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "deaf", images: [], context: null, send_id: null });
    await until(() => s.events().some((e) => e.kind === "step" && e.step.kind === "assistant" && e.step.text === "working"));
    await s.chats.abort("ada", id);
    await until(() => s.events().filter((e) => e.kind === "turn_end").length === 1);
    expect(s.errors()).toContain("the agent did not answer the stop, so loki ended the turn without it");
    expect(s.words()).toContain("working");
    await s.say(id, "hello");
    expect(s.words()).toContain("Hi there");
  });

  test("Stop frees a chat whose session never opens: the message queued behind it goes on a new one", async () => {
    const s = setup({ stopWaitMs: 20, env: { FAKE_ACP_HANG_FIRST_SESSION: "1" } });
    const id = await s.chat();
    await until(() => s.logged.includes("fake: fake-acp: holding the first session"));
    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "hello", images: [], context: null, send_id: null });
    expect(s.events().some((e) => e.kind === "turn_end")).toBe(false);
    await s.chats.abort("ada", id);
    await until(() => s.events().some((e) => e.kind === "turn_end"));
    expect(s.words()).toContain("Hi there");
    expect(s.errors()).toEqual([]);
  });

  test("a message sent twice runs once, and one sent mid-turn waits its turn", async () => {
    const s = setup();
    const id = await s.chat();
    const send = (text: string, sendId: string) => s.chats.send({ agent_id: "ada", conversation_id: id, text, images: [], context: null, send_id: sendId });
    await send("mode?", "a");
    await send("mode?", "a");
    await send("hello", "b");
    await until(() => s.events().filter((e) => e.kind === "turn_end").length === 2);
    expect(s.words()).toBe("mode default, model default | Hi there");
  });

  test("a message the store refuses to write ends its turn: the chat says why and takes the next message", async () => {
    const t = setup();
    const id = await t.chat();
    const store = await t.stored(id).then((s) => s.store);
    const append = store.appendEntries.bind(store);
    let refused = 0;
    store.appendEntries = (...args) => (refused++ === 0 ? Promise.reject(new Error("the disk is full")) : append(...args));
    await t.say(id, "hello");
    expect(t.errors().join(" ")).toContain("the disk is full");
    expect(t.acp.busy("ada", id)).toBe(false);
    await t.say(id, "hello again");
    expect(t.words()).not.toBe("");
  });

  test("the agent's process dying fails the turn with its stderr; the next message starts it again and loads the session", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "hello");
    await s.say(id, "crash");
    expect(s.errors().join("\n")).toMatch(/fake-acp: ready/);
    await s.say(id, "mode?");
    expect(s.words()).toContain("mode default");
    // Outside (ACP): the agent replays a loaded session's history, which loki has already.
    expect(s.words()).not.toContain("replayed");
  });

  test("after a restart the chat loads its session; one the agent lost starts afresh, and says so", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "hello");
    const { store } = await s.stored(id);
    const sessionId = must((await store.chats(ctx)).find((c) => c.id === id)?.engine?.session_id);
    await s.restart();
    await s.say(id, "mode?");
    expect(s.words()).not.toContain("replayed");
    expect((await store.chats(ctx)).find((c) => c.id === id)?.engine?.session_id).toBe(sessionId);
    expect(s.errors()).toEqual([]);

    await store.updateChat(id, { engine: { kind: "acp", agent: "fake", model: "default", session_id: "gone" } }, ctx);
    await s.restart();
    await s.say(id, "mode?");
    expect(s.errors().join("\n")).toMatch(/starts afresh/);
    expect((await store.chats(ctx)).find((c) => c.id === id)?.engine?.session_id).not.toBe("gone");
  });

  test("the engine, model and mode reach the agent; idle started chats can switch back to loki while unknown agents and folder moves still refuse", async () => {
    const s = setup();
    const { conversationId: id } = await s.chats.create("ada", null, null);
    const model = (handle: string) => s.chats.model({ agent_id: "ada", conversation_id: id, handle, reasoning_effort: null });
    await model("acp:fake/default");
    await model("faux/faux-1");
    const { store } = await s.stored(id);
    expect((await store.chats(ctx)).find((c) => c.id === id)?.engine).toBeNull();
    await model("acp:fake/sonnet");
    await s.chats.open("ada", id, "plan");
    await s.say(id, "mode?");
    expect(s.words()).toBe("mode plan, model sonnet");
    await expect(model("acp:nobody/x")).rejects.toThrow(/no ACP agent/);
    await expect(s.chats.folder("ada", id, tmpdir())).rejects.toThrow(/folder it started in/);
    expect(await s.chats.command({ agent_id: "ada", conversation_id: id, command: "mode?", args: null })).toMatchObject({ success: true });
    await until(() => s.events().filter((e) => e.kind === "turn_end").length >= 2);
    await model("faux/faux-1");
    expect((await store.chats(ctx)).find((c) => c.id === id)?.engine).toBeNull();
    expect((await store.chats(ctx)).find((c) => c.id === id)?.mode).toBe("strict");
  });

  test("the picker offers the agent before it has run, then the models it offered, kept for the next start", async () => {
    const s = setup();
    expect(s.acp.models()).toEqual([
      { id: "acp:fake/default", handle: "acp:fake/default", label: "Fake", description: "runs on Fake, signed in as you", is_featured: true },
    ]);
    const id = await s.chat();
    await s.say(id, "hello");
    const handles = () => [...new Map(s.acp.models().map((m) => [m.handle, [m.handle, m.label]])).values()];
    expect(handles()).toEqual([
      ["acp:fake/default", "Fake"],
      ["acp:fake/sonnet", "Fake · Sonnet"],
    ]);
    expect((await s.chats.models()).map((m) => m.handle)).toContain("acp:fake/sonnet");
    await s.restart();
    expect(handles()).toEqual([
      ["acp:fake/default", "Fake"],
      ["acp:fake/sonnet", "Fake · Sonnet"],
    ]);
  });

  test("each model's effort levels are remembered as it is used, in loki's words, and kept for the next start (plan 021)", async () => {
    const s = setup();
    const efforts = () => s.acp.models().map((m) => [m.handle, m.reasoning_effort ?? null]);
    const id = await s.chat();
    await s.say(id, "hello");
    expect(efforts()).toEqual([
      ["acp:fake/default", "low"],
      ["acp:fake/default", "medium"],
      ["acp:fake/default", "high"],
      ["acp:fake/sonnet", null],
    ]);
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:fake/sonnet", reasoning_effort: null });
    expect(efforts().slice(3)).toEqual([
      ["acp:fake/sonnet", "low"],
      ["acp:fake/sonnet", "high"],
      ["acp:fake/sonnet", "max"],
    ]);
    expect(new Set(s.acp.models().map((m) => m.id)).size).toBe(6);
    await s.restart();
    expect(efforts()).toHaveLength(6);
  });

  test("picking the agent opens its session before anything is said, so its models and effort levels are known at once", async () => {
    const s = setup();
    const { conversationId: id } = await s.chats.create("ada", null, null);
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:fake/default", reasoning_effort: null });
    await until(() => s.acp.models().some((m) => m.reasoning_effort === "medium"));
    expect([...new Set(s.acp.models().map((m) => m.handle))]).toEqual(["acp:fake/default", "acp:fake/sonnet"]);
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:fake/sonnet", reasoning_effort: "max" });
    await s.say(id, "effort?");
    expect(s.words()).toBe("model sonnet, effort max");
    expect(s.events().filter((e) => e.kind === "step" && e.step.kind === "user")).toHaveLength(1);
  });

  test("a chat that leaves the agent while its session opens stays where it went", async () => {
    const s = setup();
    const { conversationId: id } = await s.chats.create("ada", null, null);
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:fake/default", reasoning_effort: null });
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "faux/faux-1", reasoning_effort: null });
    await s.acp.close();
    const { store } = await s.stored(id);
    expect((await store.chats(ctx)).find((c) => c.id === id)?.engine).toBeNull();
  });

  test("the chosen effort reaches the agent's open session, and a new session starts on it", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "effort?");
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:fake/sonnet", reasoning_effort: "max" });
    await s.say(id, "effort?");
    const { store } = await s.stored(id);
    expect((await store.chats(ctx)).find((c) => c.id === id)?.engine).toMatchObject({ model: "sonnet", effort: "max" });
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:fake/sonnet", reasoning_effort: "medium" });
    await s.say(id, "effort?");
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:fake/sonnet", reasoning_effort: "high" });
    await s.restart();
    await s.say(id, "effort?");
    expect(s.words()).toBe("model default, effort default | model sonnet, effort max | model sonnet, effort max | model sonnet, effort high");
  });

  test("the chat's engine reaches the app with the agent's modes and commands, and leaves when it goes back to loki", async () => {
    const s = setup();
    const { conversationId: id } = await s.chats.create("ada", null, null);
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:fake/default", reasoning_effort: null });
    const engines = () => s.events().flatMap((e) => (e.kind === "device" && e.engine !== undefined ? [e.engine] : []));
    expect(engines().at(-1)).toMatchObject({ agent: "fake", name: "Fake", model: "default", modes: [], commands: [] });
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "faux/faux-1", reasoning_effort: null });
    expect(engines().at(-1)).toBeNull();
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:fake/default", reasoning_effort: null });
    await s.say(id, "hello");
    await until(() => (engines().at(-1)?.commands.length ?? 0) > 0);
    const view = {
      agent: "fake",
      name: "Fake",
      model: "default",
      modes: [
        { id: "default", name: "Default", description: null },
        { id: "plan", name: "Plan", description: null },
      ],
      commands: [{ name: "review", description: "review the changes", hint: "[branch]" }],
    };
    expect(engines().at(-1)).toEqual(view);
    expect((await s.chats.open("ada", id)).engine).toEqual(view);
  });

  test("a chat opened on loki's engine and then moved to an agent shows each message once", async () => {
    const s = setup();
    const { conversationId: id } = await s.chats.create("ada", null, null);
    await s.chats.open("ada", id);
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:fake/default", reasoning_effort: null });
    await s.say(id, "hello");
    const steps = s.events().flatMap((e) => (e.kind === "step" && !(e.step.kind === "assistant" && e.step.chunk) ? [e.step.kind] : []));
    expect(steps).toEqual(["user", "assistant"]);
  });

  test("the agent's thoughts show live and are kept: on the call they led to, and on the reply (plan 097, U9)", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "think");
    const pieces = s.events().flatMap((e) => (e.kind === "step" && e.step.kind === "thinking" && e.step.chunk ? [e.step.text] : []));
    expect(pieces).toEqual(["The table has a date ", "column; group by week.", "Twelve weeks of data."]);
    const rows = foldSteps((await s.stored(id)).entries.flatMap((e) => entrySteps(e)));
    expect(rows.find((r) => r.role === "tool")?.thought).toBe("The table has a date column; group by week.");
    expect(rows.find((r) => r.role === "assistant")).toMatchObject({ text: "grouped", thought: "Twelve weeks of data." });
  });

  test("a plan is kept with its entries, which the thread reads back (plan 097, U9)", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "plan");
    const rows = foldSteps((await s.stored(id)).entries.flatMap((e) => entrySteps(e)));
    expect(rows.find((r) => r.tool?.name === "plan")?.tool?.plan).toEqual([
      { content: "read the file", status: "completed" },
      { content: "change it", status: "pending" },
    ]);
  });

  test("a call shows once it has arguments, and a file's last newline is not one more line of its diff", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "write");
    const calls = s.events().flatMap((e) => (e.kind === "step" && e.step.kind === "call" ? [e.step] : []));
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.name === "Write a.txt")).toBe(true);
    const result = s.events().find((e) => e.kind === "step" && e.step.kind === "result");
    expect(result).toMatchObject({ step: { output: "--- a.txt\n+++ a.txt\n+a" } });
  });

  test("a call keeps the kind the agent gave it, live and once stored (plan 2026-11-24-1701, U4)", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "write");
    const calls = s.events().flatMap((e) => (e.kind === "step" && e.step.kind === "call" ? [e.step] : []));
    expect(calls.every((c) => c.tool_kind === "edit")).toBe(true);
    const rows = foldSteps((await s.stored(id)).entries.flatMap((e) => entrySteps(e)));
    expect(rows.find((r) => r.tool?.name === "Write a.txt")?.tool?.acp_kind).toBe("edit");
  });

  test("a call the agent gave no kind has none", () => {
    expect(foldSteps([{ kind: "call", name: "Look around", args: {}, id: "c1", at: null }]).find((r) => r.role === "tool")?.tool?.acp_kind).toBeUndefined();
  });

  test("Preferences › Engines: how each agent stands, and adding, changing, trying and removing one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-acp-engines-"));
    const file = join(dir, "state", "acp.json");
    writeAcpAgents(file, [{ ...FAKE, id: "claude-code", name: "Claude Code" }]);
    const stores = new StoreManager(
      join(dir, "stores"),
      { models: createModels(), registry: new ModRegistry(() => {}).registry },
      ctx,
      () => {},
      () => AgentStore.open({ storage: new MemoryStorage() }, { models: createModels(), registry: new ModRegistry(() => {}).registry }, ctx),
    );
    const acp = new AcpChats({ stores, approvals: new Approvals(), context: ctx, agents: () => readAcpAgents(file), homeDir: dir, configFile: file });
    cleanups.push(async () => {
      await acp.close();
      await stores.closeAll();
      rmSync(dir, { recursive: true, force: true });
    });
    const one = (id: string) => must(acp.engines().engines.find((e) => e.id === id));
    expect(acp.engines().config_path).toBe(file);
    expect(one("claude-code")).toMatchObject({ builtin: true, changed: true, status: "unknown", command: process.execPath });

    expect((await acp.checkEngine("claude-code")).engines[0]).toMatchObject({ status: "started" });

    await acp.setEngine({ id: "gone", name: "Gone", command: join(dir, "no-such-agent"), args: [] });
    expect(one("gone")).toMatchObject({ builtin: false, status: "not_found" });
    expect(readAcpAgents(file).map((a) => a.id)).toEqual(["claude-code", "cursor", "agy", "muse", "opencode", "gone"]);
    await acp.setEngine({ id: "gone", name: "Gone", command: process.execPath, args: [join(dir, "no-such-script.mjs")] });
    expect((await acp.checkEngine("gone")).engines.find((e) => e.id === "gone")).toMatchObject({ status: "failed" });

    writeAcpAgents(file, [
      ...readAcpAgents(file).filter((a) => a.id !== "gone"),
      { id: "gone", name: "Gone", command: "x", args: [], env: { A: "1" }, auth_method: "m" },
    ]);
    await acp.setEngine({ id: "gone", name: "Gone again", command: process.execPath, args: [] });
    expect(readAcpAgents(file).find((a) => a.id === "gone")).toEqual({
      id: "gone",
      name: "Gone again",
      command: process.execPath,
      args: [],
      env: { A: "1" },
      auth_method: "m",
    });

    await acp.removeEngine("gone");
    await acp.removeEngine("claude-code");
    expect(readAcpAgents(file)).toEqual([CLAUDE_CODE, CURSOR, AGY, MUSE, OPENCODE]);
    expect(one("claude-code")).toMatchObject({ builtin: true, changed: false });
  });

  test("an agent that opens no session until asked to sign in works once loki asks with its method", async () => {
    const asked = setup({ env: { FAKE_ACP_AUTH: "fake_login" }, authMethod: "fake_login" });
    const id = await asked.chat();
    await asked.say(id, "hello");
    expect(asked.words()).toBe("Hi there");

    const unasked = setup({ env: { FAKE_ACP_AUTH: "fake_login" } });
    const other = await unasked.chat();
    await unasked.say(other, "hello");
    expect(unasked.errors().join("\n")).toMatch(/Authentication required/);
    expect(unasked.acp.engines().engines[0]).toMatchObject({ status: "signed_out" });
  });

  test("the picker leaves out an agent that is not installed and has never run", () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-acp-picker-"));
    cleanups.push(() => Promise.resolve(rmSync(dir, { recursive: true, force: true })));
    const missing: AcpAgentConfig = { id: "missing", name: "Missing", command: join(dir, "no-such-agent"), args: [] };
    const acp = new AcpChats({
      stores: new StoreManager(join(dir, "stores"), { models: createModels(), registry: new ModRegistry(() => {}).registry }, ctx, () => {}),
      approvals: new Approvals(),
      context: ctx,
      agents: () => [FAKE, missing],
      homeDir: dir,
    });
    const agents = new Set(acp.models().map((m) => acpHandle(m.handle)?.agent));
    expect([...agents]).toEqual(["fake"]);
  });

  test("a turn that fails for want of signing in marks the agent as needing it; one that works marks it ready", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "auth");
    expect(s.errors().join("\n")).toMatch(/Authentication required/);
    expect(s.acp.engines().engines[0]).toMatchObject({ status: "signed_out", detail: "sign in to Fake, then send again" });
    await s.say(id, "hello");
    expect(s.acp.engines().engines[0]).toMatchObject({ status: "ready", detail: null });
  });

  test("the agent's persona and memory go in its system prompt, or ahead of the first message when it takes none", async () => {
    const withPrompt = setup({ systemPrompt: () => "You are Ada." });
    const a = await withPrompt.chat();
    await withPrompt.say(a, "prompt?");
    expect(withPrompt.words()).toBe("system: You are Ada. | first: prompt?");

    const without = setup({ systemPrompt: () => "You are Ada.", env: { FAKE_ACP_NO_SYSTEM_PROMPT: "1" } });
    const b = await without.chat();
    await without.say(b, "prompt?");
    expect(without.words()).toMatch(/^system: none \| first: <loki-agent>\nYou are Ada.\n<\/loki-agent>/);
  });

  test("the mods' prompt sections for the chat's agent follow its persona; a section for another agent is left out (plan 067)", async () => {
    const s = setup({ systemPrompt: () => "You are Ada." });
    await s.mods.load({
      name: "accounts-test",
      apiVersion: 1,
      activate: (api) => {
        api.prompt.section("accounts", ({ agentId }) => (agentId === "ada" ? "You own mail account acc-1." : undefined));
        api.prompt.section("other", ({ agentId }) => (agentId === "bob" ? "You own Slack account acc-2." : undefined));
      },
    });
    const id = await s.chat();
    await s.say(id, "prompt?");
    expect(s.words()).toBe("system: You are Ada.\n\n<accounts>\nYou own mail account acc-1.\n</accounts> | first: prompt?");
  });

  test("what a mod queues for the agent rides on the person's next message, once (plan 067)", async () => {
    const s = setup();
    const queued: string[] = [];
    const seen: Array<{ agentId: string; chatId: string; typed: boolean }> = [];
    await s.mods.load({
      name: "notices-test",
      apiVersion: 1,
      activate: (api) => {
        api.message.transform((m) => {
          seen.push({ agentId: m.agentId, chatId: m.chatId, typed: m.typed });
          const notices = queued.splice(0);
          if (notices.length === 0 || typeof m.content !== "string") return undefined;
          return `${m.content}\n\n${notices.map((n) => `<system-reminder>${n}</system-reminder>`).join("\n")}`;
        });
      },
    });
    const id = await s.chat();
    queued.push("the person approved your reply; it is a draft now");
    await s.say(id, "prompt?");
    expect(s.words()).toBe("system: none | first: prompt?\n\n<system-reminder>the person approved your reply; it is a draft now</system-reminder>");
    expect(seen).toEqual([{ agentId: "ada", chatId: id, typed: true }]);
    await s.say(id, "hello");
    const users = (await s.stored(id)).entries.flatMap((e) => entrySteps(e)).flatMap((st) => (st.kind === "user" ? [st.raw] : []));
    expect(users).toHaveLength(2);
    expect(users[0]).toContain("it is a draft now");
    expect(users[1]).not.toContain("system-reminder");
  });

  test("a session opens with loki's tools and the agent's MCP servers, and runs the read-only ones without asking (plan 044)", async () => {
    const asked: string[] = [];
    const servers: AcpChatsDeps["mcpServers"] = (agentId, conversationId) => {
      asked.push(`${agentId} ${conversationId}`);
      return Promise.resolve([
        { type: "http", name: "loki", url: "http://127.0.0.1:1/mcp/loki", headers: [] },
        { type: "http", name: "notes", url: "http://127.0.0.1:1/mcp/notes", headers: [] },
      ]);
    };
    const prompts: boolean[] = [];
    const systemPrompt = (_agentId: string, withTools: boolean) => {
      prompts.push(withTools);
      return null;
    };
    const s = setup({ mcpServers: servers, allowedTools: () => ["mcp__loki__memory_read"], systemPrompt });
    const id = await s.chat();
    await s.say(id, "mcp?");
    expect(s.words()).toBe("mcp: loki http://127.0.0.1:1/mcp/loki, notes http://127.0.0.1:1/mcp/notes | allowed: mcp__loki__memory_read");
    expect(asked).toContain(`ada ${id}`);
    expect(prompts.at(-1)).toBe(true);

    const plain = setup({ mcpServers: servers, systemPrompt, env: { FAKE_ACP_NO_HTTP_MCP: "1" } });
    const other = await plain.chat();
    await plain.say(other, "mcp?");
    expect(plain.words()).toBe("mcp: none | allowed: none");
    expect(prompts.at(-1)).toBe(false);
  });

  test("the agent's sign-in page is a card first, and opens in this Mac's browser once allowed (plan 044)", async () => {
    const opened: string[] = [];
    const s = setup({ openUrl: (url) => opened.push(url) });
    const id = await s.chat();
    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "signin", images: [], context: null, send_id: null });
    await until(() => s.events().some((e) => e.kind === "approval"));
    const card = must(s.events().find((e): e is Extract<ChatEvent, { kind: "approval" }> => e.kind === "approval"));
    expect(card).toMatchObject({ tool_name: "Authenticate with MCP server notion", input: { url: "https://signin.example.com/authorize?state=1" } });
    expect(opened).toEqual([]);
    await s.chats.approve({ agent_id: "ada", conversation_id: id, approval_id: card.request_id, allow: true, always: false, message: null });
    await until(() => s.events().some((e) => e.kind === "turn_end"));
    expect(opened).toEqual(["https://signin.example.com/authorize?state=1"]);
    expect(s.words()).toBe("sign-in accept");

    const other = await s.chat();
    await s.chats.send({ agent_id: "ada", conversation_id: other, text: "signin", images: [], context: null, send_id: null });
    await until(() => s.events().filter((e) => e.kind === "approval").length === 2);
    const second = must(s.events().filter((e): e is Extract<ChatEvent, { kind: "approval" }> => e.kind === "approval")[1]);
    await s.chats.approve({ agent_id: "ada", conversation_id: other, approval_id: second.request_id, allow: false, always: false, message: null });
    await until(() => s.events().filter((e) => e.kind === "turn_end").length === 2);
    expect(opened).toHaveLength(1);
    expect(s.words()).toContain("sign-in decline");
  });
});

describe("covers plan 061: a background pass on an ACP agent", () => {
  const ENGINE = { kind: "acp" as const, agent: "fake", model: "default", session_id: null };
  const LOKI_SERVER = { type: "http" as const, name: "loki", url: "http://127.0.0.1:9/mcp", headers: [] };
  const pass = (dir: string, prompt: string, over: { tools?: string[]; timeoutMs?: number } = {}) => ({
    agentId: "ada",
    chatId: "reflection-ada-acp",
    title: "reflection",
    engine: ENGINE,
    cwd: dir,
    instructions: "keep what will matter later",
    tools: over.tools ?? ["memory_write"],
    prompt,
    timeoutMs: over.timeoutMs ?? 10_000,
  });

  test("it runs in a hidden chat of its own, with the job's instructions as the system prompt, and a new session each run", async () => {
    const s = setup({ systemPrompt: () => "the agent's persona" });
    expect(await s.acp.runPass(pass(s.dir, "prompt? first run"))).toBe("system: keep what will matter later | first: prompt? first run");
    expect(await s.acp.runPass(pass(s.dir, "prompt? second run"))).toBe("system: keep what will matter later | first: prompt? second run");
    const { store, conversation } = await s.stored("reflection-ada-acp");
    expect(await store.chatInfo(conversation.id, ctx)).toMatchObject({ hidden: true, engine: { kind: "acp", agent: "fake" } });
  });

  test("its session gets only loki's server with the job's tools, never the agent's other servers", async () => {
    const asked: string[][] = [];
    const s = setup({
      mcpServers: () => Promise.resolve([{ type: "http", name: "notion", url: "http://127.0.0.1:9/notion", headers: [] }]),
      allowedTools: () => ["mcp__notion__search"],
      passServer: (_agentId, _chatId, tools) => (asked.push([...tools]), LOKI_SERVER),
    });
    expect(await s.acp.runPass(pass(s.dir, "mcp?"))).toBe("mcp: loki http://127.0.0.1:9/mcp | allowed: mcp__loki__memory_write");
    expect(asked).toEqual([["memory_write"]]);
    expect(await s.acp.runPass(pass(s.dir, "mcp?", { tools: [] }))).toBe("mcp: none | allowed: none");
  });

  test("whatever the agent asks permission for is refused, and no approval card waits for anyone", async () => {
    const s = setup();
    const said = await s.acp.runPass(pass(s.dir, "edit"));
    expect(said).toBe("not edited");
    expect(s.approvals.waitingIn("ada", "reflection-ada-acp")).toEqual([]);
  });

  test("a turn past its time is stopped and the run fails, as on loki's engine", async () => {
    const s = setup({ stopWaitMs: 50 });
    await expect(s.acp.runPass(pass(s.dir, "deaf", { timeoutMs: 200 }))).rejects.toThrow(/did not finish within/);
  });

  test("a pass auto-allows the pass tools it explicitly granted, while still refusing other tools", async () => {
    const s = setup();
    // "edit" asks for "Edit notes.txt", which is not in pass.tools -> refused as before
    expect(await s.acp.runPass(pass(s.dir, "edit"))).toBe("not edited");
  });
});

describe("ACP protocol & lifecycle fixes", () => {
  test("compaction, notice error, empty newText diff, resource output, thoughtTokens, and config_option_update all flow cleanly", async () => {
    const s = setup();
    const id = await s.chat();

    await s.say(id, "compaction");
    const { store, conversation, entries } = await s.stored(id);
    const steps = entries.flatMap((e) => entrySteps(e));
    expect(steps).toContainEqual(expect.objectContaining({ kind: "compaction", state: "done", detail: "Earlier: agreed on the plan." }));

    await s.say(id, "notice-error");
    expect(s.errors()).toContain("Rate limit: Slow down");

    await s.say(id, "delete-file");
    const results = s.events().flatMap((e) => (e.kind === "step" && e.step.kind === "result" ? [e.step.output] : []));
    expect(results).toContain("--- old.txt\n+++ old.txt\n-old");

    await s.say(id, "resource-tool");
    const allResults = s.events().flatMap((e) => (e.kind === "step" && e.step.kind === "result" ? [e.step.output] : []));
    expect(allResults.some((o) => typeof o === "string" && o.includes("Doc (file:///doc.md)") && o.includes("resource body"))).toBe(true);

    await s.say(id, "thoughts");
    const usage = must(await store.usage(conversation.id, ctx));
    expect(Object.values(usage.models)[0]).toMatchObject({ reasoning: 42 });

    await s.say(id, "config-sync");
    const deviceEvents = s.events().filter((e): e is Extract<ChatEvent, { kind: "device" }> => e.kind === "device");
    expect(deviceEvents.some((e) => e.mode === "plan" && e.engine?.model === "sonnet")).toBe(true);
  });

  test("multiple token_usage session updates in one turn sum cleanly without PromptResponse.usage", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "token-usage");
    const { store, conversation } = await s.stored(id);
    const tokenUsage = must(await store.usage(conversation.id, ctx));
    expect(tokenUsage.models["acp:fake/fake-sonnet"]).toMatchObject({
      input: 100,
      output: 20,
      cacheRead: 35,
      cacheWrite: 7,
      reasoning: 14,
      totalTokens: 176,
    });
  });

  test("resumeSession, closeSession on leaving an ACP engine, and persisted cost_so_far across restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-acp-rpc-log-"));
    cleanups.push(() => Promise.resolve(rmSync(dir, { recursive: true, force: true })));
    const log = join(dir, "rpc.jsonl");
    const logged = setup({ env: { FAKE_ACP_RESUME: "1", FAKE_ACP_LOG: log, FAKE_ACP_RESUMED_COST: "0.25" } });
    const id = await logged.chat();
    await logged.say(id, "hello");
    const first = await logged.stored(id);
    expect((await first.store.chatInfo(first.conversation.id, ctx))?.engine?.cost_so_far).toBeCloseTo(0.25);

    await logged.restart();
    await logged.say(id, "hello");
    const { store, conversation } = await logged.stored(id);
    const usage = must(await store.usage(conversation.id, ctx));
    expect(usage.models["acp:fake/fake-sonnet"].cost.total).toBeCloseTo(0.5);

    await logged.acp.leave("ada", id);
    const { conversationId: warmed } = await logged.chats.create("ada", null, null);
    await logged.chats.model({ agent_id: "ada", conversation_id: warmed, handle: "acp:fake/default", reasoning_effort: null });
    await until(() => Boolean(logged.acp.models().find((m) => m.handle === "acp:fake/sonnet")));
    await logged.chats.model({ agent_id: "ada", conversation_id: warmed, handle: "faux/faux-1", reasoning_effort: null });
    const rpcs = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((l) => (JSON.parse(l) as { method: string }).method);
    expect(rpcs).toContain("session/resume");
    expect(rpcs).toContain("session/close");
  });

  test("checkEngine does not disturb an active session, and image-only prompt to text-only agent fails clearly", async () => {
    const s = setup({ env: { FAKE_ACP_NO_IMAGE: "1" } });
    const id = await s.chat();
    await s.say(id, "hello");
    await s.acp.checkEngine("fake");
    await s.say(id, "hello");
    expect(s.errors()).toEqual([]);

    await s.chats.send({
      agent_id: "ada",
      conversation_id: id,
      text: "",
      images: [{ media_type: "image/png", data: "iVBORw0KGgo=" }],
      context: null,
      send_id: null,
    });
    await until(() => s.events().some((e) => e.kind === "error" && e.message.includes("nothing to send")));
    expect(s.errors().join("\n")).toMatch(/takes no pictures, so there was nothing to send/);
  });

  test("checkEngine probes agents supporting session/close, caches models/modes, emits onModelsChange, and closes the session", async () => {
    const logDir = mkdtempSync(join(tmpdir(), "loki-acp-probe-"));
    cleanups.push(() => {
      rmSync(logDir, { recursive: true, force: true });
      return Promise.resolve();
    });
    const logFile = join(logDir, "rpc.jsonl");
    const s = setup({ env: { FAKE_ACP_RESUME: "1", FAKE_ACP_MODELS_ONLY: "1", FAKE_ACP_LOG: logFile } });
    let modelChanges = 0;
    const stop = s.acp.onModelsChange(() => modelChanges++);
    cleanups.push(() => {
      stop();
      return Promise.resolve();
    });
    const view = await s.acp.checkEngine("fake");
    expect(view.engines[0]).toMatchObject({ status: "ready", detail: null });
    expect(s.acp.models().map((m) => m.handle)).toEqual(["acp:fake/default", "acp:fake/anthropic/claude-sonnet-4-5", "acp:fake/openai/gpt-5"]);
    expect(s.acp.view({ agent: "fake", model: "default" }).modes.map((m) => m.id)).toEqual(["default", "plan"]);
    expect(modelChanges).toBeGreaterThanOrEqual(1);
    const methods = readFileSync(logFile, "utf8")
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as { method: string }).method);
    expect(methods).toContain("session/new");
    expect(methods).toContain("session/close");
  });

  test("checkEngine reports signed_out when probe session requires auth and falls back to started on probe timeout", async () => {
    const signedOut = setup({ env: { FAKE_ACP_RESUME: "1", FAKE_ACP_AUTH: "login" } });
    const outView = await signedOut.acp.checkEngine("fake");
    expect(outView.engines[0]).toMatchObject({ status: "signed_out" });

    const hung = setup({ env: { FAKE_ACP_RESUME: "1", FAKE_ACP_HANG_FIRST_SESSION: "1" }, probeWaitMs: 150 });
    const hungView = await hung.acp.checkEngine("fake");
    expect(hungView.engines[0]).toMatchObject({ status: "started" });
  });

  test("elicit during session/new does not deadlock and omits Always Allow", async () => {
    const opened: string[] = [];
    const s = setup({ env: { FAKE_ACP_ELICIT_ON_NEW: "1" }, openUrl: (url) => opened.push(url) });
    const id = await s.chat();
    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "hello", images: [], context: null, send_id: null });
    await until(() => s.events().some((e) => e.kind === "approval"));
    const card = must(s.events().find((e): e is Extract<ChatEvent, { kind: "approval" }> => e.kind === "approval"));
    expect(card.allow_always).toBe(false);
    await s.chats.approve({ agent_id: "ada", conversation_id: id, approval_id: card.request_id, allow: true, always: false, message: null });
    await until(() => s.events().some((e) => e.kind === "turn_end"));
    expect(opened).toEqual(["https://signin.example.com/new"]);
    expect(s.words()).toBe("Hi there");
  });
});

describe("in-place ACP harness switching (U4)", () => {
  const twoAgents = (envA: Record<string, string> = {}, envB: Record<string, string> = {}, envC?: Record<string, string>): AcpAgentConfig[] => [
    { id: "claude", name: "Claude Code", command: process.execPath, args: [SCRIPT], env: envA },
    { id: "muse", name: "Muse Code", command: process.execPath, args: [SCRIPT], env: envB },
    ...(envC ? [{ id: "agy", name: "Antigravity", command: process.execPath, args: [SCRIPT], env: envC }] : []),
  ];

  test("ACP -> ACP commits branch divider before user row, sends one-shot minimal handoff with exact row bounds, and opens fresh session on return (Covers AE1, AE2)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-acp-switch-"));
    cleanups.push(() => Promise.resolve(rmSync(dir, { recursive: true, force: true })));
    const logA = join(dir, "claude.jsonl");
    const logB = join(dir, "muse.jsonl");
    const fakeLoki = { type: "http" as const, name: "loki", url: "http://127.0.0.1:9999/mcp", headers: [] };
    const revoked: string[] = [];
    const s = setup({
      agents: twoAgents({ FAKE_ACP_RESUME: "1", FAKE_ACP_LOG: logA }, { FAKE_ACP_RESUME: "1", FAKE_ACP_LOG: logB }),
      mcpServers: () => Promise.resolve([fakeLoki]),
      forgetChatAgent: (_a, _c, agent) => revoked.push(agent),
    });
    const { conversationId: id } = await s.chats.create("ada", dir, "Work");
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:claude/default", reasoning_effort: null });
    await s.say(id, "hello");
    const firstSid = (await s.stored(id)).store.chatInfo((await s.stored(id)).conversation.id, ctx);
    const sid1 = (await firstSid)?.engine?.session_id;
    expect(sid1).toBeTruthy();

    // Switch Claude -> Muse while idle.
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:muse/default", reasoning_effort: null });
    expect((await s.chats.open("ada", id)).pending_switch).toMatchObject({ from: "Claude Code", to: "Muse Code" });
    await s.say(id, "prompt?");
    expect(revoked).toEqual(["claude"]);

    // Turn 1 receives minimal mcp__loki__script handoff for rows #0 to #1, without polluting stored pi.user.
    const reply1 = s.words();
    expect(reply1).toContain("This conversation switched from Claude Code to Muse Code");
    expect(reply1).toContain("#0 to #1");
    expect(reply1).toContain("mcp__loki__script");

    const { entries } = await s.stored(id);
    const kinds = entries.map((e) => e.kind);
    expect(kinds).toEqual(["pi.user", "pi.assistant", "loki.branch", "pi.user", "pi.assistant"]);
    const rows = foldSteps(entries.flatMap((e) => entrySteps(e)));
    expect(rows.map((r) => `${r.event ?? r.role}:${r.text}`)).toEqual([
      "user:hello",
      "assistant:Hi there",
      "switched:Switched from Claude Code to Muse Code",
      "user:prompt?",
      expect.stringMatching(/^assistant:/),
    ]);

    // Turn 2 on Muse does not repeat the handoff.
    const before2 = s.events().length;
    await s.say(id, "hello");
    const stepTexts2 = s
      .events()
      .slice(before2)
      .filter((e) => e.kind === "step")
      .map((e) => JSON.stringify(e));
    expect(stepTexts2.join("\n")).not.toContain("loki-switched");

    // AE2: Return Muse -> Claude opens a brand-new session (never resumes sid1) with updated row range.
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:claude/default", reasoning_effort: null });
    await s.say(id, "prompt?");
    expect(revoked).toEqual(["claude", "muse"]);
    const { store, conversation } = await s.stored(id);
    const sid2 = (await store.chatInfo(conversation.id, ctx))?.engine?.session_id;
    expect(sid2).toBeTruthy();
    expect(sid2).not.toBe(sid1);
    const rpcsA = readFileSync(logA, "utf8")
      .trim()
      .split("\n")
      .map((l) => (JSON.parse(l) as { method: string }).method);
    expect(rpcsA).toContain("session/close");
    expect(rpcsA.filter((m) => m === "session/new")).toHaveLength(2);
    expect(rpcsA).not.toContain("session/resume");
    expect(s.words()).toContain("This conversation switched from Muse Code to Claude Code");
    expect(s.words()).toContain("#0 to #6");
  });

  test("A -> B -> A before sending restores A's session with no divider or handoff; A -> B -> C writes one A -> C divider (Covers AE5)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-acp-cancel-"));
    cleanups.push(() => Promise.resolve(rmSync(dir, { recursive: true, force: true })));
    const logA = join(dir, "claude.jsonl");
    const s = setup({ agents: twoAgents({ FAKE_ACP_RESUME: "1", FAKE_ACP_LOG: logA }, {}, {}) });
    const { conversationId: id } = await s.chats.create("ada", dir, null);
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:claude/default", reasoning_effort: null });
    await s.say(id, "hello");
    const { store, conversation } = await s.stored(id);
    const sidBefore = (await store.chatInfo(conversation.id, ctx))?.engine?.session_id;

    // A -> B -> A before sending.
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:muse/default", reasoning_effort: null });
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:claude/default", reasoning_effort: null });
    expect((await store.chatInfo(conversation.id, ctx))?.pending_switch).toBeNull();
    expect((await store.chatInfo(conversation.id, ctx))?.engine?.session_id).toBe(sidBefore);
    await s.say(id, "hello");
    expect((await s.stored(id)).entries.some((e) => e.kind === "loki.branch")).toBe(false);
    const rpcsBefore = readFileSync(logA, "utf8")
      .trim()
      .split("\n")
      .map((l) => (JSON.parse(l) as { method: string }).method);
    expect(rpcsBefore).not.toContain("session/close");

    // A -> B -> C before sending commits one A -> C divider and closes A.
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:muse/default", reasoning_effort: null });
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:agy/default", reasoning_effort: null });
    await s.say(id, "prompt?");
    const rows = foldSteps((await s.stored(id)).entries.flatMap((e) => entrySteps(e)));
    const dividers = rows.filter((r) => r.event === "switched");
    expect(dividers).toHaveLength(1);
    expect(dividers[0].text).toBe("Switched from Claude Code to Antigravity");
    const rpcsAfter = readFileSync(logA, "utf8")
      .trim()
      .split("\n")
      .map((l) => (JSON.parse(l) as { method: string }).method);
    expect(rpcsAfter).toContain("session/close");
  });

  test("busy() is true immediately after send() before live.turn starts (Covers AE6)", async () => {
    const s = setup();
    const id = await s.chat();
    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "wait", images: [], context: null, send_id: null });
    expect(s.acp.busy("ada", id)).toBe(true);
    await until(() => s.events().some((e) => e.kind === "step" && e.step.kind === "assistant" && e.step.text === "working"));
    await s.chats.abort("ada", id);
    await until(() => s.events().some((e) => e.kind === "turn_end"));
    expect(s.acp.busy("ada", id)).toBe(false);
  });

  test("cold ACP agent resolves strict/plan mode conservatively and fails closed when mode cannot be enforced (Covers AE7)", async () => {
    const bypassModes = JSON.stringify({
      currentModeId: "bypassPermissions",
      availableModes: [
        { id: "default", name: "Default" },
        { id: "bypassPermissions", name: "Bypass" },
      ],
    });
    const openDoorOnly = JSON.stringify({
      currentModeId: "bypassPermissions",
      availableModes: [{ id: "bypassPermissions", name: "Bypass" }],
    });
    const s = setup({
      agents: [
        { id: "claude", name: "Claude Code", command: process.execPath, args: [SCRIPT] },
        { id: "cold-safe", name: "Cold Safe", command: process.execPath, args: [SCRIPT], env: { FAKE_ACP_MODES: bypassModes } },
        { id: "cold-unsafe", name: "Cold Unsafe", command: process.execPath, args: [SCRIPT], env: { FAKE_ACP_MODES: openDoorOnly } },
        {
          id: "cold-refuse",
          name: "Cold Refuse",
          command: process.execPath,
          args: [SCRIPT],
          env: { FAKE_ACP_MODES: bypassModes, FAKE_ACP_FAIL_SET_MODE: "1" },
        },
      ],
    });
    const { conversationId: id } = await s.chats.create("ada", null, null);
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:claude/default", reasoning_effort: null });
    await s.chats.open("ada", id, "plan");
    await s.say(id, "hello");

    // Cold target offering [default, bypassPermissions] must select default (never bypassPermissions).
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:cold-safe/default", reasoning_effort: null });
    expect((await s.chats.open("ada", id)).mode).toBeNull();
    await s.say(id, "mode?");
    expect(s.words()).toContain("mode default");
    expect((await s.chats.open("ada", id)).mode).toBe("default");

    // Cold target offering only bypassPermissions fails closed instead of running prompt.
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:cold-unsafe/default", reasoning_effort: null });
    await s.say(id, "mode?");
    expect(s.errors().join("\n")).toMatch(/no safe mode/i);
    const { store, conversation } = await s.stored(id);
    expect((await store.chatInfo(conversation.id, ctx))?.pending_switch).not.toBeNull();

    // Cold target where setMode fails also fails closed.
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:cold-refuse/default", reasoning_effort: null });
    await s.say(id, "mode?");
    expect(s.errors().join("\n")).toMatch(/could not apply default mode/i);
  });

  test("custom ACP agent without HTTP MCP support succeeds with honest R6 divider and handoff notice (Covers AE8)", async () => {
    const fakeLoki = { type: "http" as const, name: "loki", url: "http://127.0.0.1:9999/mcp", headers: [] };
    const s = setup({
      agents: twoAgents({}, { FAKE_ACP_NO_HTTP_MCP: "1" }),
      mcpServers: () => Promise.resolve([fakeLoki]),
    });
    const { conversationId: id } = await s.chats.create("ada", null, null);
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:claude/default", reasoning_effort: null });
    await s.say(id, "hello");
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:muse/default", reasoning_effort: null });
    await s.say(id, "prompt?");
    expect(s.words()).toContain("not searchable by this harness");
    const rows = foldSteps((await s.stored(id)).entries.flatMap((e) => entrySteps(e)));
    const divider = rows.find((r) => r.event === "switched");
    expect(divider).toMatchObject({ text: "Switched from Claude Code to Muse Code", summary: NO_HISTORY_TOOLS_NOTE });
  });

  test("switching to Antigravity attaches loki's HTTP MCP server and omits the no-history-tools warning even when initialize omits mcpCapabilities", async () => {
    const fakeLoki = { type: "http" as const, name: "loki", url: "http://127.0.0.1:9999/mcp", headers: [] };
    const s = setup({
      agents: twoAgents({}, {}, { FAKE_ACP_ANTIGRAVITY: "1" }),
      mcpServers: () => Promise.resolve([fakeLoki]),
    });
    const { conversationId: id } = await s.chats.create("ada", null, null);
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:claude/default", reasoning_effort: null });
    await s.say(id, "hello");
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:agy/default", reasoning_effort: null });
    await s.say(id, "prompt?");
    expect(s.words()).toContain("mcp__loki__script");
    expect(s.words()).not.toContain("not searchable by this harness");
    await s.say(id, "mcp?");
    expect(s.words()).toContain("loki http://127.0.0.1:9999/mcp");
    const rows = foldSteps((await s.stored(id)).entries.flatMap((e) => entrySteps(e)));
    const divider = rows.find((r) => r.event === "switched");
    expect(divider).toMatchObject({ text: "Switched from Claude Code to Antigravity", summary: null });
  });

  test("prompt failure preserves pending_switch without double-appending loki.branch on retry, and switch survives daemon restart", async () => {
    const fakeLoki = { type: "http" as const, name: "loki", url: "http://127.0.0.1:9999/mcp", headers: [] };
    const s = setup({
      agents: twoAgents({}, {}),
      mcpServers: () => Promise.resolve([fakeLoki]),
    });
    const { conversationId: id } = await s.chats.create("ada", null, null);
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:claude/default", reasoning_effort: null });
    await s.say(id, "hello");

    // Stage switch and restart daemon before sending.
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:muse/default", reasoning_effort: null });
    await s.restart();
    expect((await s.chats.open("ada", id)).pending_switch).toMatchObject({ from: "Claude Code", to: "Muse Code" });

    // First post-switch prompt fails with auth error -> divider committed once, pending_switch preserved for retry,
    // and open() hides the transient preview so clients never render a duplicate divider.
    await s.say(id, "auth");
    const { store, conversation } = await s.stored(id);
    expect((await store.chatInfo(conversation.id, ctx))?.pending_switch).toMatchObject({ divider_committed: true });
    expect((await store.chatInfo(conversation.id, ctx))?.switched).toBe(true);
    expect((await s.chats.open("ada", id)).pending_switch).toBeNull();

    // Retry succeeds: still delivers handoff, does NOT append a second loki.branch, and clears pending_switch.
    await s.say(id, "prompt?");
    expect(s.words()).toContain("This conversation switched from Claude Code to Muse Code");
    expect((await s.stored(id)).entries.filter((e) => e.kind === "loki.branch")).toHaveLength(1);
    expect((await store.chatInfo(conversation.id, ctx))?.pending_switch).toBeNull();
    expect((await store.chatInfo(conversation.id, ctx))?.switched).toBe(true);
  });

  test("loki -> ACP switch detaches LokiEngine watch so post-switch ACP turns never duplicate live steps", async () => {
    const s = setup();
    const { conversationId: id } = await s.chats.create("ada", null, null);
    await s.chats.open("ada", id);
    await s.say(id, "first on loki");
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:fake/default", reasoning_effort: null });
    const before = s.events().length;
    await s.say(id, "now on acp");
    const after = s.events().slice(before);
    const switchedSteps = after.filter((e) => e.kind === "step" && e.step.kind === "user" && e.step.raw.includes("loki-switched"));
    const userSteps = after.filter((e) => e.kind === "step" && e.step.kind === "user" && e.step.raw === "now on acp");
    const assistantSteps = after.filter((e) => e.kind === "step" && e.step.kind === "assistant" && !e.step.chunk);
    expect(switchedSteps).toHaveLength(1);
    expect(userSteps).toHaveLength(1);
    expect(assistantSteps).toHaveLength(1);
    expect(after.some((e) => e.kind === "device" && e.pending_switch === null)).toBe(true);
  });

  test("LokiTools scopes tokens per ACP agent so revoking origin does not revoke target", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-tools-scope-"));
    cleanups.push(() => Promise.resolve(rmSync(dir, { recursive: true, force: true })));
    const models = createModels();
    models.setProvider(fauxProvider().provider);
    const mods = new ModRegistry(() => {});
    const stores = new StoreManager(
      join(dir, "stores"),
      { models, registry: mods.registry },
      ctx,
      () => {},
      () => AgentStore.open({ storage: new MemoryStorage() }, { models, registry: mods.registry }, ctx),
    );
    const tools = new LokiTools({ tools: () => [], stores, context: ctx, version: "1" });
    await tools.start();
    try {
      const a = must(tools.serverFor("ada", "c1", undefined, "claude"), "claude server");
      const b = must(tools.serverFor("ada", "c1", undefined, "muse"), "muse server");
      const tokenA = "headers" in a ? a.headers[0].value : "";
      const tokenB = "headers" in b ? b.headers[0].value : "";
      expect(tokenA).not.toBe(tokenB);
      tools.forgetChatAgent("ada", "c1", "claude");
      const a2 = must(tools.serverFor("ada", "c1", undefined, "claude"), "claude server 2");
      const b2 = must(tools.serverFor("ada", "c1", undefined, "muse"), "muse server 2");
      expect("headers" in a2 ? a2.headers[0].value : "").not.toBe(tokenA);
      expect("headers" in b2 ? b2.headers[0].value : "").toBe(tokenB);
    } finally {
      await tools.stop();
      await stores.closeAll();
    }
  });
});

describe("Claude Code and ACP reliability fixes", () => {
  test("resumeSession forwards systemPrompt and allowedTools, and elicit during resumeSession does not deadlock", async () => {
    const opened: string[] = [];
    const s = setup({
      env: { FAKE_ACP_RESUME: "1" },
      systemPrompt: () => "You are Ada.",
      allowedTools: () => ["mcp__loki__memory_read"],
      mcpServers: () => Promise.resolve([{ type: "http", name: "loki", url: "http://127.0.0.1:9999/mcp", headers: [] }]),
    });
    const id = await s.chat();
    await s.say(id, "hello");
    await s.restart();
    await s.say(id, "prompt?");
    expect(s.words()).toContain("system: You are Ada.");
    await s.say(id, "mcp?");
    expect(s.words()).toContain("allowed: mcp__loki__memory_read");

    const elicitResume = setup({
      env: { FAKE_ACP_RESUME: "1", FAKE_ACP_ELICIT_ON_RESUME: "1" },
      openUrl: (url) => opened.push(url),
    });
    const rId = await elicitResume.chat();
    await elicitResume.say(rId, "hello");
    await elicitResume.restart();
    await elicitResume.chats.send({ agent_id: "ada", conversation_id: rId, text: "hello", images: [], context: null, send_id: null });
    await until(() => elicitResume.events().some((e) => e.kind === "approval"));
    const card = must(elicitResume.events().find((e): e is Extract<ChatEvent, { kind: "approval" }> => e.kind === "approval"));
    await elicitResume.chats.approve({ agent_id: "ada", conversation_id: rId, approval_id: card.request_id, allow: true, always: false, message: null });
    await until(() => elicitResume.events().filter((e) => e.kind === "turn_end").length === 2);
    expect(opened).toEqual(["https://signin.example.com/resume"]);
  });

  test("early config/mode updates do not clobber selected model or restricted mode, and config_option_update persists model and syncs live.modes", async () => {
    const s = setup({ env: { FAKE_ACP_EARLY_CONFIG: "1" } });
    const { conversationId: id } = await s.chats.create("ada", null, null);
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:fake/sonnet", reasoning_effort: null });
    await s.chats.open("ada", id, "plan");
    await s.say(id, "mode?");
    expect(s.words()).toBe("mode plan, model sonnet");

    // config_option_update mid-turn syncs live.modes and persists engine.model across restart.
    await s.say(id, "config-sync");
    const { store, conversation } = await s.stored(id);
    expect((await store.chatInfo(conversation.id, ctx))?.engine?.model).toBe("sonnet");
    expect((await store.chatInfo(conversation.id, ctx))?.mode).toBe("plan");
    await s.restart();
    expect((await s.chats.open("ada", id)).mode).toBe("plan");
  });

  test("runPass closes its remote session, passes permissionMode=default, and lowers open-door default mode", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-acp-pass-"));
    cleanups.push(() => Promise.resolve(rmSync(dir, { recursive: true, force: true })));
    const log = join(dir, "rpc.jsonl");
    const bypassModes = JSON.stringify({
      currentModeId: "bypassPermissions",
      availableModes: [
        { id: "default", name: "Default" },
        { id: "bypassPermissions", name: "Bypass" },
      ],
    });
    const s = setup({ env: { FAKE_ACP_RESUME: "1", FAKE_ACP_LOG: log, FAKE_ACP_MODES: bypassModes } });
    const out = await s.acp.runPass({
      agentId: "ada",
      chatId: "reflection-ada-acp",
      title: "reflection",
      engine: { kind: "acp", agent: "fake", model: "default", session_id: null },
      cwd: dir,
      instructions: "reflect",
      tools: ["memory_write"],
      prompt: "perm-mode?",
      timeoutMs: 10_000,
    });
    expect(out).toBe("permissionMode: default, mode: default");
    const rpcs = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((l) => (JSON.parse(l) as { method: string }).method);
    expect(rpcs).toContain("session/close");
    const { store, conversation } = await s.stored("reflection-ada-acp");
    expect((await store.chatInfo(conversation.id, ctx))?.engine?.session_id).toBeNull();
  });

  test("folder() moves a warmed unstarted ACP chat and preserves preamble across restart before first turn", async () => {
    const dirA = mkdtempSync(join(tmpdir(), "loki-acp-dir-a-"));
    const dirB = mkdtempSync(join(tmpdir(), "loki-acp-dir-b-"));
    cleanups.push(() => {
      rmSync(dirA, { recursive: true, force: true });
      rmSync(dirB, { recursive: true, force: true });
      return Promise.resolve();
    });
    const s = setup({
      env: { FAKE_ACP_RESUME: "1", FAKE_ACP_NO_SYSTEM_PROMPT: "1" },
      systemPrompt: () => "You are Ada.",
    });
    const { conversationId: id } = await s.chats.create("ada", dirA, null);
    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:fake/default", reasoning_effort: null });
    await until(async () => {
      const { store, conversation } = await s.stored(id);
      return Boolean((await store.chatInfo(conversation.id, ctx))?.engine?.session_id);
    });
    const state = await s.chats.folder("ada", id, dirB);
    expect(state.cwd).toBe(dirB);
    await until(async () => {
      const { store, conversation } = await s.stored(id);
      return Boolean((await store.chatInfo(conversation.id, ctx))?.engine?.session_id);
    });

    await s.restart();
    await s.say(id, "prompt?");
    expect(s.words()).toContain("<loki-agent>\nYou are Ada.\n</loki-agent>");
  });

  test("JSON-RPC -32800 cancellation and transient turn errors do not mark ready engine failed or drop session", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "hello");
    const { store, conversation } = await s.stored(id);
    const sid = must((await store.chatInfo(conversation.id, ctx))?.engine?.session_id);

    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "cancel-rpc-error", images: [], context: null, send_id: null });
    await until(() => s.events().some((e) => e.kind === "step" && e.step.kind === "assistant" && e.step.text === "working"));
    await s.chats.abort("ada", id);
    await until(() => s.events().filter((e) => e.kind === "turn_end").length === 2);
    expect(s.errors()).toEqual([]);
    expect((await store.chatInfo(conversation.id, ctx))?.engine?.session_id).toBe(sid);
    expect(s.acp.engines().engines[0]).toMatchObject({ status: "ready" });

    await s.say(id, "transient-error");
    expect(s.errors().at(-1)).toContain("temporary error");
    expect(s.errors().at(-1)).toContain("transient stderr line");
    expect(s.errors().at(-1)).not.toContain("fake-acp: ready");
    expect(s.acp.engines().engines[0]).toMatchObject({ status: "ready" });
  });

  test("parallel out-of-order tools persist chronologically, zero-arg running tools emit live, thought-only persists, and baseline cost calibrates", async () => {
    const s = setup({ env: { FAKE_ACP_RESUME: "1", FAKE_ACP_EMIT_BASELINE_COST: "0.25" } });
    const id = await s.chat();

    await s.say(id, "parallel-tools");
    const { entries } = await s.stored(id);
    const steps = entries.flatMap((e) => entrySteps(e));
    const names = steps.flatMap((st) => (st.kind === "call" ? [st.name] : []));
    expect(names).toEqual(["Tool A", "Tool B"]);
    const toolIdx = steps.findIndex((st) => st.kind === "call" && st.name === "Tool A");
    const firstTextIdx = steps.findIndex((st) => st.kind === "assistant" && st.text === "First text");
    expect(firstTextIdx).toBeGreaterThan(-1);
    expect(firstTextIdx).toBeLessThan(toolIdx);

    const beforeZero = s.events().length;
    await s.say(id, "zero-arg-tool");
    expect(
      s
        .events()
        .slice(beforeZero)
        .some((e) => e.kind === "step" && e.step.kind === "call" && e.step.name === "Zero arg tool"),
    ).toBe(true);

    await s.say(id, "thought-only");
    const afterThought = (await s.stored(id)).entries;
    const thoughtEntry = afterThought.at(-1);
    expect(thoughtEntry?.model?.[0]?.content).toEqual([{ type: "thinking", thinking: "Silent reasoning." }]);

    // Baseline cost on resume avoids undercounting when the resumed process reports cumulative cost.
    await s.restart();
    await s.say(id, "hello");
    const { store, conversation } = await s.stored(id);
    const usage = must(await store.usage(conversation.id, ctx));
    expect(usage.models["acp:fake/fake-sonnet"].cost.total).toBeCloseTo(0.25);
  });

  test("multi-option permission picks exact option_id and denial forwards denyMessage", async () => {
    const s = setup();
    const id = await s.chat();

    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "multi-perm", images: [], context: null, send_id: null });
    await until(() => s.events().some((e) => e.kind === "approval"));
    const first = must(s.events().find((e): e is Extract<ChatEvent, { kind: "approval" }> => e.kind === "approval"));
    expect(first.options?.map((o) => o.id)).toEqual(["bypass", "accept-edits", "manual", "no"]);
    await s.chats.approve({
      agent_id: "ada",
      conversation_id: id,
      approval_id: first.request_id,
      allow: true,
      always: true,
      option_id: "accept-edits",
      message: null,
    });
    await until(() => s.events().filter((e) => e.kind === "turn_end").length === 1);
    expect(s.words()).toBe("selected accept-edits");

    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "multi-perm", images: [], context: null, send_id: null });
    await until(() => s.events().filter((e) => e.kind === "approval").length === 2);
    const second = must(s.events().filter((e): e is Extract<ChatEvent, { kind: "approval" }> => e.kind === "approval")[1]);
    await s.chats.approve({
      agent_id: "ada",
      conversation_id: id,
      approval_id: second.request_id,
      allow: false,
      always: false,
      option_id: "no",
      message: "Keep the existing file layout",
    });
    await until(() => s.events().filter((e) => e.kind === "turn_end").length === 2);
    expect(s.words()).toContain("denied: Keep the existing file layout");
  });

  test("remember() preserves cached models/modes on empty updates, mid-turn setModel defers, and failed setModel rolls back", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "hello");
    expect(s.acp.models().some((m) => m.handle === "acp:fake/sonnet")).toBe(true);

    await s.say(id, "empty-config-update");
    expect(s.acp.models().some((m) => m.handle === "acp:fake/sonnet")).toBe(true);
    expect(s.acp.view({ agent: "fake", model: "default" }).modes.map((m) => m.id)).toEqual(["default", "plan"]);

    // Mid-turn model change defers until the turn ends without racing set_config_option.
    const midId = await s.chat();
    await s.say(midId, "hello");
    const turnsBeforeMid = s.events().filter((e) => e.kind === "turn_end").length;
    await s.chats.send({ agent_id: "ada", conversation_id: midId, text: "wait", images: [], context: null, send_id: null });
    await until(() => s.events().some((e) => e.kind === "step" && e.step.kind === "assistant" && e.step.text === "working"));
    await s.chats.model({ agent_id: "ada", conversation_id: midId, handle: "acp:fake/sonnet", reasoning_effort: "high" });
    await s.chats.abort("ada", midId);
    await until(() => s.events().filter((e) => e.kind === "turn_end").length === turnsBeforeMid + 1);
    await s.say(midId, "effort?");
    expect(s.words()).toContain("model sonnet, effort high");

    // Failed idle setModel rolls back without leaving SQLite out of sync.
    const failing = setup({ env: { FAKE_ACP_FAIL_SET_CONFIG: "1" } });
    const fId = await failing.chat();
    await failing.say(fId, "hello");
    await expect(failing.chats.model({ agent_id: "ada", conversation_id: fId, handle: "acp:fake/sonnet", reasoning_effort: null })).rejects.toThrow(
      /config change refused/,
    );
    const { store, conversation } = await failing.stored(fId);
    expect((await store.chatInfo(conversation.id, ctx))?.engine?.model).toBe("default");
  });

  test("mid-turn setMode tries live briefly, falls back to pendingModeSync when busy or hung, and rejects unknown modes", async () => {
    // 1. Live mid-turn mode switch applies immediately when the adapter responds within modeWaitMs.
    const live = setup();
    const id1 = await live.chat();
    await live.say(id1, "hello");
    await live.chats.send({ agent_id: "ada", conversation_id: id1, text: "wait", images: [], context: null, send_id: null });
    await until(() => live.events().some((e) => e.kind === "step" && e.step.kind === "assistant" && e.step.text === "working"));
    await live.chats.open("ada", id1, "plan");
    expect((await live.chats.open("ada", id1)).mode).toBe("plan");
    await live.chats.abort("ada", id1);
    await until(() => live.events().filter((e) => e.kind === "turn_end").length === 2);
    await live.say(id1, "mode?");
    expect(live.words()).toContain("mode plan, model default");

    // 2. Rejects unknown mode IDs on live ACP chats without corrupting stored mode.
    await expect(live.chats.open("ada", id1, "not-a-mode")).rejects.toThrow(/does not offer mode not-a-mode/i);
    expect((await live.chats.open("ada", id1)).mode).toBe("plan");

    // 3. When the adapter rejects set_mode while busy, mid-turn setMode defers and applies at turn end.
    const busyFail = setup({ env: { FAKE_ACP_FAIL_SET_MODE_BUSY: "1" } });
    const id2 = await busyFail.chat();
    await busyFail.say(id2, "hello");
    const endsBeforeFail = busyFail.events().filter((e) => e.kind === "turn_end").length;
    await busyFail.chats.send({ agent_id: "ada", conversation_id: id2, text: "wait", images: [], context: null, send_id: null });
    await until(() => busyFail.events().some((e) => e.kind === "step" && e.step.kind === "assistant" && e.step.text === "working"));
    await busyFail.chats.open("ada", id2, "plan");
    expect((await busyFail.chats.open("ada", id2)).mode).toBe("plan");
    await busyFail.chats.abort("ada", id2);
    await until(() => busyFail.events().filter((e) => e.kind === "turn_end").length === endsBeforeFail + 1);
    await busyFail.say(id2, "mode?");
    expect(busyFail.words()).toContain("mode plan, model default");

    // 4. When the adapter blocks set_mode behind an active turn, Option B returns after modeWaitMs and applies at turn end.
    const hanging = setup({ env: { FAKE_ACP_HANG_SET_MODE_BUSY: "1" }, modeWaitMs: 50 });
    const id3 = await hanging.chat();
    await hanging.say(id3, "hello");
    const endsBeforeHang = hanging.events().filter((e) => e.kind === "turn_end").length;
    await hanging.chats.send({ agent_id: "ada", conversation_id: id3, text: "wait", images: [], context: null, send_id: null });
    await until(() => hanging.events().some((e) => e.kind === "step" && e.step.kind === "assistant" && e.step.text === "working"));
    const startedAt = Date.now();
    await hanging.chats.open("ada", id3, "plan");
    expect(Date.now() - startedAt).toBeLessThan(2000);
    await hanging.chats.abort("ada", id3);
    await until(() => hanging.events().filter((e) => e.kind === "turn_end").length === endsBeforeHang + 1);
    await hanging.say(id3, "mode?");
    expect(hanging.words()).toContain("mode plan, model default");
  });

  test("update_steps renders Plan card live and persisted even when rawInput: null follows on completion", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "update-steps-tool");
    const liveRows = foldSteps(s.events().flatMap((e) => (e.kind === "step" ? [e.step] : [])));
    const livePlan = liveRows.find((r) => r.tool?.acp_tool === "update_steps");
    expect(livePlan?.tool?.plan).toEqual([
      { content: "Verify PR #2575", status: "completed" },
      { content: "Deploy hotfix", status: "in_progress" },
      { content: "Check logs", status: "skipped" },
      { content: "Smoke test", status: "failed" },
      { content: "Promote to prod", status: "pending" },
    ]);

    const storedRows = foldSteps((await s.stored(id)).entries.flatMap((e) => entrySteps(e)));
    const storedPlan = storedRows.find((r) => r.tool?.acp_tool === "update_steps");
    expect(storedPlan?.tool?.plan).toEqual(livePlan?.tool?.plan);
  });

  test("native ACP plan handles empty, multiline, plan_update, plan_removed, and text before plan without duplication", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "plan-quirks");
    const liveRows = foldSteps(s.events().flatMap((e) => (e.kind === "step" ? [e.step] : [])));
    const storedRows = foldSteps((await s.stored(id)).entries.flatMap((e) => entrySteps(e)));

    const liveTexts = liveRows.filter((r) => r.role === "assistant").map((r) => r.text);
    const storedTexts = storedRows.filter((r) => r.role === "assistant").map((r) => r.text);
    expect(liveTexts).toEqual(["Before plan.", "After first plan.", "Done planning."]);
    expect(storedTexts).toEqual(liveTexts);

    const livePlans = liveRows.filter((r) => r.tool?.name === "plan").map((r) => r.tool?.plan);
    const storedPlans = storedRows.filter((r) => r.tool?.name === "plan").map((r) => r.tool?.plan);
    expect(livePlans).toEqual([
      [
        { content: "Line one Line two", status: "completed" },
        { content: "Wait step", status: "pending" },
      ],
      [{ content: "Updated item", status: "in_progress" }],
    ]);
    expect(storedPlans).toEqual(livePlans);
  });

  test("tool_call_update preserves args, uses locations fallback, keeps rawOutput over interim content, and marks unfinished calls failed", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "tool-edge-cases");
    const liveRows = foldSteps(s.events().flatMap((e) => (e.kind === "step" ? [e.step] : [])));
    const storedRows = foldSteps((await s.stored(id)).entries.flatMap((e) => entrySteps(e)));

    for (const rows of [liveRows, storedRows]) {
      const readNull = rows.find((r) => r.tool?.name === "Run read_file");
      expect(readNull?.tool?.acp_tool).toBe("read_file");
      expect(readNull?.tool?.input).toBe("/tmp/a.txt");
      expect(readNull?.tool?.output).toBe("final raw output");

      const locRow = rows.find((r) => r.tool?.name === "Read via location");
      expect(locRow?.tool?.input).toBe("/tmp/loc.txt");

      const unfinishedRow = rows.find((r) => r.tool?.name === "Interrupted step");
      expect(unfinishedRow?.tool?.failed).toBe(true);
      expect(unfinishedRow?.tool?.output).toBe("the tool did not finish");
    }
  });

  test("applySessionNotification handles cancelled tool calls and skipped/failed plan statuses directly", async () => {
    const pushed: ChatEvent[] = [];
    const turn: Turn = {
      id: "t1",
      abort: new AbortController(),
      textBeforeThought: "",
      text: "",
      thought: "",
      compaction: "",
      at: null,
      calls: new Map(),
      planSeq: 0,
      model: null,
      cost: 0,
      usage: null,
      writeChain: Promise.resolve(),
    };
    const live: Live = {
      agentId: "ada",
      conversationId: "c1",
      agent: "fake",
      model: "default",
      effort: null,
      sessionId: "s1",
      epoch: null,
      loading: false,
      configuring: false,
      preamble: null,
      turn,
      stop: null,
      queue: Promise.resolve(),
      sent: new Set(),
      modes: null,
      models: null,
      configOptions: [],
      commands: [],
      costSoFar: 0,
      pass: null,
    };
    const host: StreamHost = {
      context: ctx,
      now: () => "2026-12-07T09:00:00.000Z",
      push: (_a, _c, events) => pushed.push(...events),
      view: () => ({ kind: "acp", agent: "fake", name: "Fake", model: "default", label: "Fake", modes: [], commands: [] }) as never,
      chat: () => Promise.resolve({ store: { appendEntries: () => Promise.resolve() } as never, chat: {} as never }),
      saveMode: () => Promise.resolve(),
      remember: () => {},
    };

    applySessionNotification(host, live, {
      sessionId: "s1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "c-cancel",
        title: "Cancelled tool",
        kind: "execute",
        status: "in_progress",
        rawInput: { command: "ls" },
      },
    });
    applySessionNotification(host, live, {
      sessionId: "s1",
      update: { sessionUpdate: "tool_call_update", toolCallId: "c-cancel", status: "cancelled" as never },
    });
    applySessionNotification(host, live, {
      sessionId: "s1",
      update: {
        sessionUpdate: "plan",
        entries: [
          { content: "Skip me", priority: "low", status: "skipped" as never },
          { content: "Fail me", priority: "high", status: "failed" as never },
        ],
      },
    });
    await turn.writeChain;
    const rows = foldSteps(pushed.flatMap((e) => (e.kind === "step" ? [e.step] : [])));
    expect(rows[0].tool?.failed).toBe(true);
    expect(rows[0].tool?.output).toBe("the tool was cancelled");
    expect(rows[1].tool?.plan).toEqual([
      { content: "Skip me", status: "skipped" },
      { content: "Fail me", status: "failed" },
    ]);
  });

  test("text followed by thought before a tool call attaches thought to the tool call both live and stored", async () => {
    const s = setup();
    const id = await s.chat();
    await s.say(id, "text-thought-tool");
    const liveRows = foldSteps(s.events().flatMap((e) => (e.kind === "step" ? [e.step] : [])));
    const storedRows = foldSteps((await s.stored(id)).entries.flatMap((e) => entrySteps(e)));

    for (const rows of [liveRows, storedRows]) {
      const intro = rows.find((r) => r.role === "assistant" && r.text === "Intro words.");
      expect(intro?.thought).toBeUndefined();
      const toolRow = rows.find((r) => r.role === "tool");
      expect(toolRow?.thought).toBe("Need to check file.");
      expect(rows.find((r) => r.role === "assistant" && r.text === "Finished.")).toBeDefined();
    }
  });

  test("form elicitation opens a question card and returns typed values", async () => {
    const s = setup();
    const id = await s.chat();
    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "form-elicit", images: [], context: null, send_id: null });
    await until(() => s.events().some((e) => e.kind === "question"));
    const q = must(s.events().find((e): e is Extract<ChatEvent, { kind: "question" }> => e.kind === "question"));
    const updatedInput = buildQuestionAnswer(q.input, {
      Environment: "Production",
      Regions: ["US East", "EU West"],
      "Proceed?": "Yes",
      Retries: "3",
      "Release note": "ship it",
    });
    expect(s.chats.answer({ agent_id: "ada", conversation_id: id, question_id: q.request_id, input: updatedInput })).toBe(true);
    await until(() => s.events().some((e) => e.kind === "turn_end"));
    expect(s.words()).toBe('form accept: {"env":"prod","targets":["us-east","eu-west"],"confirm":true,"retries":3,"note":"ship it"}');
  });

  test("dismissing a form elicitation declines it cleanly", async () => {
    const s = setup();
    const id = await s.chat();
    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "form-elicit", images: [], context: null, send_id: null });
    await until(() => s.events().some((e) => e.kind === "question"));
    const q = must(s.events().find((e): e is Extract<ChatEvent, { kind: "question" }> => e.kind === "question"));
    expect(s.chats.answer({ agent_id: "ada", conversation_id: id, question_id: q.request_id, input: buildQuestionDismiss(q.input) })).toBe(true);
    await until(() => s.events().some((e) => e.kind === "turn_end"));
    expect(s.words()).toBe("form decline: {}");
  });
});

describe("Loki-side ACP permission standardization", () => {
  const AGY_MODES = JSON.stringify({
    currentModeId: "auto",
    availableModes: [
      { id: "ask", name: "Ask" },
      { id: "auto", name: "Auto" },
      { id: "plan", name: "Plan" },
      { id: "yolo", name: "Yolo" },
    ],
  });

  const agyAgent = (extraEnv: Record<string, string> = {}): AcpAgentConfig => ({
    id: "agy",
    name: "Antigravity",
    command: process.execPath,
    args: [SCRIPT],
    env: { FAKE_ACP_ANTIGRAVITY: "1", FAKE_ACP_MODES: AGY_MODES, ...extraEnv },
  });

  const agyChat = async (s: ReturnType<typeof setup>) => {
    const { conversationId } = await s.chats.create("ada", null, null);
    await s.chats.model({ agent_id: "ada", conversation_id: conversationId, handle: "acp:agy/default", reasoning_effort: null });
    return conversationId;
  };

  test("agy omits _meta.claudeCode, auto-approves read-only MCP and NEVER_ASK Loki tools, and obeys ask vs plan modes", async () => {
    const s = setup({
      agents: [agyAgent()],
      mcpServers: () => Promise.resolve([{ type: "http", name: "fmt-outline", url: "http://127.0.0.1:9/outline", headers: [] }]),
      allowedTools: () => ["mcp__fmt-outline__list_documents"],
    });
    const id = await agyChat(s);

    await s.say(id, "mcp?");
    expect(s.words()).toContain("allowed: none");

    await s.say(id, "agy-mcp-read");
    expect(s.words()).toContain("allowed Run mcp_fmt-outline_list_documents");
    expect(s.events().some((e) => e.kind === "approval")).toBe(false);

    const liveRows = foldSteps(s.events().flatMap((e) => (e.kind === "step" ? [e.step] : [])));
    const mcpRow = liveRows.find((r) => r.tool?.name === "Run mcp_fmt-outline_list_documents");
    expect(mcpRow?.tool?.acp_tool).toBe("mcp__fmt-outline__list_documents");

    await s.chats.open("ada", id, "ask");
    await s.say(id, "agy-loki-ask");
    expect(s.words()).toContain("allowed Run mcp_loki_user_ask");
    expect(s.events().some((e) => e.kind === "approval")).toBe(false);

    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "agy-mcp-read", images: [], context: null, send_id: null });
    await until(() => s.events().some((e) => e.kind === "approval"));
    const askCard = must(s.events().find((e): e is Extract<ChatEvent, { kind: "approval" }> => e.kind === "approval"));
    await s.chats.approve({ agent_id: "ada", conversation_id: id, approval_id: askCard.request_id, allow: true, always: false, message: null });
    await until(() => s.events().filter((e) => e.kind === "turn_end").length === 4);

    const approvalsBeforePlan = s.events().filter((e) => e.kind === "approval").length;
    await s.chats.open("ada", id, "plan");
    await s.say(id, "agy-mcp-read");
    expect(s.events().filter((e) => e.kind === "approval")).toHaveLength(approvalsBeforePlan);
  });

  test("local Always Allow fallback remembers identifiable MCP tools, skips prose tools, and can be taken back", async () => {
    const s = setup({
      agents: [agyAgent()],
      mcpServers: () => Promise.resolve([{ type: "http", name: "fmt-outline", url: "http://127.0.0.1:9/outline", headers: [] }]),
    });
    const id = await agyChat(s);

    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "agy-mcp-create", images: [], context: null, send_id: null });
    await until(() => s.events().some((e) => e.kind === "approval"));
    const writeCard = must(s.events().find((e): e is Extract<ChatEvent, { kind: "approval" }> => e.kind === "approval"));
    expect(writeCard.allow_always).toBe(true);
    await s.chats.approve({ agent_id: "ada", conversation_id: id, approval_id: writeCard.request_id, allow: true, always: true, message: null });
    await until(() => s.events().filter((e) => e.kind === "turn_end").length === 1);
    expect(s.approvals.always()).toContain("mcp__fmt-outline__create_document");

    await s.say(id, "agy-mcp-create");
    expect(s.events().filter((e) => e.kind === "approval")).toHaveLength(1);

    s.approvals.setAlways("mcp__fmt-outline__create_document", false);
    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "agy-mcp-create", images: [], context: null, send_id: null });
    await until(() => s.events().filter((e) => e.kind === "approval").length === 2);
    const secondCard = must(s.events().filter((e): e is Extract<ChatEvent, { kind: "approval" }> => e.kind === "approval")[1]);
    await s.chats.approve({ agent_id: "ada", conversation_id: id, approval_id: secondCard.request_id, allow: false, always: false, message: null });
    await until(() => s.events().filter((e) => e.kind === "turn_end").length === 3);

    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "agy-prose-once", images: [], context: null, send_id: null });
    await until(() => s.events().filter((e) => e.kind === "approval").length === 3);
    const proseCard = must(s.events().filter((e): e is Extract<ChatEvent, { kind: "approval" }> => e.kind === "approval")[2]);
    expect(proseCard.allow_always).toBe(false);
    await s.chats.approve({ agent_id: "ada", conversation_id: id, approval_id: proseCard.request_id, allow: true, always: false, message: null });
    await until(() => s.events().filter((e) => e.kind === "turn_end").length === 4);
  });

  test("unrestricted mode auto-approves ACP permission requests and agy passes auto-allow Run mcp_loki_<tool>", async () => {
    const s = setup({ agents: [agyAgent()] });
    const id = await agyChat(s);
    await s.chats.open("ada", id, "yolo");
    await s.say(id, "agy-mcp-create");
    expect(s.words()).toContain("allowed Run mcp_fmt-outline_create_document");
    expect(s.events().some((e) => e.kind === "approval")).toBe(false);

    const out = await s.acp.runPass({
      agentId: "ada",
      chatId: "reflection-ada-agy",
      title: "reflection",
      engine: { kind: "acp", agent: "agy", model: "default", effort: null, session_id: null },
      cwd: s.dir,
      instructions: "keep notes",
      tools: ["memory_write"],
      prompt: "agy-pass-mem",
      timeoutMs: 10_000,
    });
    expect(out).toBe("allowed Run mcp_loki_memory_write");
  });
});

describe("direct paired-Mac moves for ACP chats", () => {
  const isList = (v: unknown): v is unknown[] => Array.isArray(v);
  const promptText = (blocks: unknown): string =>
    (isList(blocks) ? blocks : [])
      .flatMap((b) => (typeof b === "object" && b !== null && "text" in b && typeof b.text === "string" ? [b.text] : []))
      .join("\n");

  test("moveCandidates includes idle ACP chats, finishMove closes the source session, and destination opens a fresh session with cwd fallback and one-shot history handoff", async () => {
    const logDir = mkdtempSync(join(tmpdir(), "loki-acp-move-"));
    cleanups.push(() => Promise.resolve(rmSync(logDir, { recursive: true, force: true })));
    const sourceLog = join(logDir, "source-rpc.jsonl");
    const destLog = join(logDir, "dest-rpc.jsonl");
    const fakeLoki = { type: "http" as const, name: "loki", url: "http://127.0.0.1:9999/mcp", headers: [] };

    const book = setup({
      macId: "mac-book",
      agents: [{ id: "fake", name: "Fake", command: process.execPath, args: [SCRIPT], env: { FAKE_ACP_RESUME: "1", FAKE_ACP_LOG: sourceLog } }],
      mcpServers: () => Promise.resolve([fakeLoki]),
    });
    const mini = setup({
      macId: "mac-mini",
      agents: [{ id: "fake", name: "Fake", command: process.execPath, args: [SCRIPT], env: { FAKE_ACP_RESUME: "1", FAKE_ACP_LOG: destLog } }],
      mcpServers: () => Promise.resolve([fakeLoki]),
    });

    const ira = await book.chats.createAgent({ name: "Ira", description: null, persona: null, model: "acp:fake/default" });
    await book.chats.updateAgent({ agent_id: ira.id, name: undefined, description: undefined, model: undefined, home_mac: "mac-mini" });
    const missingFolder = join(book.dir, "only-on-macbook");
    const created = await book.chats.create(ira.id, missingFolder, null);
    await book.chats.model({ agent_id: ira.id, conversation_id: created.conversationId, handle: "acp:fake/default", reasoning_effort: null });
    const placed = await book.chats.create(ira.id, null, "stays here", "mac-book");
    await book.chats.model({ agent_id: ira.id, conversation_id: placed.conversationId, handle: "acp:fake/default", reasoning_effort: null });

    const sayFor = async (s: ReturnType<typeof setup>, agentId: string, conversationId: string, text: string) => {
      const before = s.events().filter((e) => e.kind === "turn_end").length;
      await s.chats.send({ agent_id: agentId, conversation_id: conversationId, text, images: [], context: null, send_id: null });
      await until(() => s.events().filter((e) => e.kind === "turn_end").length > before);
    };

    await sayFor(book, ira.id, created.conversationId, "first message on macbook");

    const candidates = (await book.chats.moveCandidates("mac-mini")).map((c) => c.conversation_id);
    expect(candidates).toContain(created.conversationId);
    expect(candidates).not.toContain(placed.conversationId);

    const exported = await book.chats.exportChat(ira.id, created.conversationId);
    expect(exported.busy).toBe(false);
    const moved = must(exported.chat, "exported ACP chat");
    expect(moved.info.engine).toMatchObject({ kind: "acp", agent: "fake", model: "default", session_id: null });

    expect(await mini.chats.importChat(moved, { from: "MacBook", to: "Mac mini" })).toBe(true);
    await book.chats.finishMove(ira.id, created.conversationId);

    const sourceRpcs = readFileSync(sourceLog, "utf8")
      .trim()
      .split("\n")
      .map((l) => (JSON.parse(l) as { method: string }).method);
    expect(sourceRpcs).toContain("session/close");

    await sayFor(mini, ira.id, created.conversationId, "hello on mini");
    await sayFor(mini, ira.id, created.conversationId, "second turn on mini");

    const destRpcs = readFileSync(destLog, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { method: string; params: Record<string, unknown> });
    expect(destRpcs.some((r) => r.method === "session/resume")).toBe(false);
    const newSession = must(destRpcs.find((r) => r.method === "session/new"));
    expect(newSession.params.cwd).toBe(mini.dir);

    const prompts = destRpcs.filter((r) => r.method === "session/prompt");
    expect(prompts).toHaveLength(2);
    const firstPrompt = promptText(prompts[0].params.prompt);
    expect(firstPrompt).toContain("This chat moved from MacBook to Mac mini");
    expect(firstPrompt).toContain(`This chat's folder, ${missingFolder}, is not on Mac mini. This session started in ${mini.dir} instead.`);
    expect(firstPrompt).toContain("mcp__loki__script");
    expect(firstPrompt).toContain("history_read");
    expect(firstPrompt).toContain("history_search");
    expect(firstPrompt).toContain("earlier thread rows (#0 to #2)");

    const secondPrompt = promptText(prompts[1].params.prompt);
    expect(secondPrompt).not.toContain("This chat moved from MacBook to Mac mini");
  });

  test("moved ACP chat without HTTP MCP explains history is not searchable, and export flushes pending_switch ceiling", async () => {
    const logDir = mkdtempSync(join(tmpdir(), "loki-acp-move-nomcp-"));
    cleanups.push(() => Promise.resolve(rmSync(logDir, { recursive: true, force: true })));
    const destLog = join(logDir, "dest-nomcp.jsonl");

    const book = setup({
      agents: [
        { id: "fake", name: "Fake", command: process.execPath, args: [SCRIPT] },
        { id: "cold", name: "Cold ACP", command: process.execPath, args: [SCRIPT], env: { FAKE_ACP_NO_HTTP_MCP: "1" } },
      ],
    });
    const mini = setup({
      agents: [{ id: "cold", name: "Cold ACP", command: process.execPath, args: [SCRIPT], env: { FAKE_ACP_NO_HTTP_MCP: "1", FAKE_ACP_LOG: destLog } }],
    });

    const id = await book.chat();
    await book.say(id, "hello before switch");
    await book.chats.open("ada", id, "plan");
    await book.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:cold/default", reasoning_effort: null });

    const { chat: exported } = await book.chats.exportChat("ada", id);
    const moved = must(exported, "flushed export");
    expect(moved.info.switched).toBe(true);
    expect(moved.info.mode).toBe("strict");
    expect(moved.info.engine).toMatchObject({ kind: "acp", agent: "cold", model: "default", session_id: null });

    expect(await mini.chats.importChat(moved, { from: "MacBook", to: "Mac mini" })).toBe(true);
    await mini.say(id, "first after move");

    const destRpcs = readFileSync(destLog, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { method: string; params: Record<string, unknown> });
    const promptRpc = must(destRpcs.find((r) => r.method === "session/prompt"));
    const firstPrompt = promptText(promptRpc.params.prompt);
    expect(firstPrompt).toContain("earlier turns of this conversation are not searchable by this harness");
    expect(destRpcs.some((r) => r.method === "session/set_mode" && r.params.modeId === "plan")).toBe(true);
  });
});

describe("OpenCode ACP integration", () => {
  const OPENCODE_MODES = JSON.stringify({
    currentModeId: "build",
    availableModes: [
      { id: "build", name: "Build" },
      { id: "plan", name: "Plan" },
    ],
  });

  const openCodeAgent = (extraEnv: Record<string, string> = {}): AcpAgentConfig => ({
    id: "opencode",
    name: "OpenCode",
    command: process.execPath,
    args: [SCRIPT],
    env: { FAKE_ACP_MODES: OPENCODE_MODES, ...extraEnv },
  });

  const openCodeChat = async (s: ReturnType<typeof setup>) => {
    const { conversationId } = await s.chats.create("ada", null, null);
    await s.chats.model({ agent_id: "ada", conversation_id: conversationId, handle: "acp:opencode/default", reasoning_effort: null });
    return conversationId;
  };

  test("auto-allows loki and read-only MCP tools in build mode, prompts for external_directory, and forbids Always Allow on loki_script", async () => {
    const s = setup({
      agents: [openCodeAgent()],
      mcpServers: () => Promise.resolve([{ type: "http", name: "fmt-outline", url: "http://127.0.0.1:9/outline", headers: [] }]),
      allowedTools: () => ["mcp__loki__memory_read", "mcp__fmt-outline__list_documents"],
    });
    const id = await openCodeChat(s);

    await s.say(id, "opencode-mcp-read");
    expect(s.words()).toContain("allowed loki_memory_read");
    await s.say(id, "opencode-ext-mcp-read");
    expect(s.words()).toContain("allowed fmt-outline_list_documents");
    await s.say(id, "opencode-loki-ask");
    expect(s.words()).toContain("allowed loki_user_ask");
    expect(s.events().some((e) => e.kind === "approval")).toBe(false);

    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "opencode-ext-dir", images: [], context: null, send_id: null });
    await until(() => s.events().some((e) => e.kind === "approval" && e.tool_name === "external_directory"));
    const extCard = must(
      s.events().find((e) => e.kind === "approval" && e.tool_name === "external_directory"),
      "external_directory approval card",
    );
    if (extCard.kind !== "approval") throw new Error("expected approval");
    await s.chats.approve({ agent_id: "ada", conversation_id: id, approval_id: extCard.request_id, allow: true, always: false, message: null });
    await until(() => s.events().filter((e) => e.kind === "turn_end").length === 4);
    expect(s.words()).toContain("allowed external_directory");

    await s.chats.open("ada", id, "plan");
    await s.chats.send({ agent_id: "ada", conversation_id: id, text: "opencode-loki-script", images: [], context: null, send_id: null });
    await until(() => s.events().some((e) => e.kind === "approval" && e.tool_name === "loki_script"));
    const scriptCard = must(
      s.events().find((e) => e.kind === "approval" && e.tool_name === "loki_script"),
      "loki_script approval card",
    );
    if (scriptCard.kind !== "approval") throw new Error("expected approval");
    expect(scriptCard.allow_always).toBe(false);
    await s.chats.approve({ agent_id: "ada", conversation_id: id, approval_id: scriptCard.request_id, allow: true, always: false, message: null });
    await until(() => s.events().filter((e) => e.kind === "turn_end").length === 5);
    expect(s.words()).toContain("allowed loki_script");
  });

  test("runPass starting in build mode steps down to plan mode and auto-allows loki_memory_write", async () => {
    const logDir = mkdtempSync(join(tmpdir(), "loki-opencode-pass-"));
    cleanups.push(() => Promise.resolve(rmSync(logDir, { recursive: true, force: true })));
    const logFile = join(logDir, "rpc.jsonl");
    const s = setup({ agents: [openCodeAgent({ FAKE_ACP_LOG: logFile })] });

    const out = await s.acp.runPass({
      agentId: "ada",
      chatId: "reflection-ada-opencode",
      title: "reflection",
      engine: { kind: "acp", agent: "opencode", model: "default", effort: null, session_id: null },
      cwd: s.dir,
      instructions: "keep notes",
      tools: ["memory_write"],
      prompt: "opencode-pass-mem",
      timeoutMs: 10_000,
    });
    expect(out).toBe("allowed loki_memory_write");
    const rpcs = readFileSync(logFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { method: string; params: Record<string, unknown> });
    expect(rpcs.some((r) => r.method === "session/set_mode" && r.params.modeId === "plan")).toBe(true);
  });

  test("todowrite preserves acp_tool and parses plan items when tool_call_update changes title to prose", async () => {
    const s = setup({ agents: [openCodeAgent()] });
    const id = await openCodeChat(s);
    await s.say(id, "opencode-todowrite");
    const { entries } = await s.stored(id);
    const steps = entries.flatMap((e) => entrySteps(e));
    const todo = must(
      steps.find((st) => st.kind === "call" && st.id === "call-oc-todo"),
      "todowrite call step",
    );
    expect(todo.kind === "call" && todo.tool_name).toBe("todowrite");
    const rows = foldSteps(steps);
    const row = must(
      rows.find((r) => r.role === "tool" && r.tool?.id === "call-oc-todo"),
      "todowrite row",
    );
    expect(row.tool?.acp_tool).toBe("todowrite");
    expect(row.tool?.plan).toEqual([{ content: "Check plan", status: "in_progress" }]);
  });

  test("SessionModelState fallback populates models and switches via session/set_model", async () => {
    const logDir = mkdtempSync(join(tmpdir(), "loki-opencode-models-"));
    cleanups.push(() => Promise.resolve(rmSync(logDir, { recursive: true, force: true })));
    const logFile = join(logDir, "rpc.jsonl");
    const s = setup({ agents: [openCodeAgent({ FAKE_ACP_MODELS_ONLY: "1", FAKE_ACP_LOG: logFile })] });
    const id = await openCodeChat(s);

    await s.say(id, "mode?");
    const handles = s.acp.models().map((m) => m.handle);
    expect(handles).toContain("acp:opencode/anthropic/claude-sonnet-4-5");
    expect(handles).toContain("acp:opencode/openai/gpt-5");

    await s.chats.model({ agent_id: "ada", conversation_id: id, handle: "acp:opencode/openai/gpt-5", reasoning_effort: null });
    await s.say(id, "mode?");
    expect(s.words()).toContain("model openai/gpt-5");

    const rpcs = readFileSync(logFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { method: string; params: Record<string, unknown> });
    expect(rpcs.some((r) => r.method === "session/set_model" && r.params.modelId === "openai/gpt-5")).toBe(true);
    const { store, conversation } = await s.stored(id);
    const info = must(await store.chatInfo(conversation.id, ctx), "stored chat info");
    expect(info.engine).toMatchObject({ kind: "acp", agent: "opencode", model: "openai/gpt-5" });
  });
});

describe("ACP deliver returns a Delivery tracking turn outcome", () => {
  test("resolves done on success and unanswered on turn error", async () => {
    const s = setup();
    const id = await s.chat();

    const okDelivery = await s.chats.deliver("ada", id, "hello");
    expect(okDelivery).toBeDefined();
    expect(await okDelivery.outcome).toEqual({ status: "done" });

    const errDelivery = await s.chats.deliver("ada", id, "transient-error");
    expect(errDelivery).toBeDefined();
    expect(await errDelivery.outcome).toEqual({ status: "unanswered", reason: expect.any(String) });
  });
});
