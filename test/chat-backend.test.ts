import { describe, expect, test, vi } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { defineExtension, defineTool, MemoryStorage } from "@earendil-works/pi-durable";
import { DaemonChats, lokiModelEntries } from "../daemon/chat-backend.ts";
import { MAIN_CHAT_ID } from "../core/chat-scope.ts";
import { readLocalAgent } from "../mod/agents.ts";
import { modelRef } from "../daemon/loki-engine.ts";
import { Approvals } from "../daemon/approvals.ts";
import { KeychainCredentials, memorySecrets } from "../daemon/credentials.ts";
import { Providers } from "../daemon/providers.ts";
import { Schedules } from "../daemon/schedule.ts";
import { AgentStore, ChatDoc } from "../daemon/kernel/index.ts";
import { StoreManager } from "../daemon/kernel/stores.ts";
import { ModRegistry } from "../daemon/mods/registry.ts";
import { applyChatEvent, emptyLive, type ChatEvent } from "../core/attention/model.ts";
import { isScheduledPrompt, TOOL_TEXT_MAX } from "../core/harness.ts";
import { daemonTimeReminder } from "../core/attention/content.ts";
import { must } from "./fixtures/must.ts";

const ctx = BACKGROUND_CONTEXT;

async function setup(
  opts: {
    tokensPerSecond?: number;
    tool?: (done: () => void) => Promise<void>;
    toolText?: string;
    passes?: ConstructorParameters<typeof DaemonChats>[0]["passes"];
    schedules?: ConstructorParameters<typeof DaemonChats>[0]["schedules"];
    background?: ConstructorParameters<typeof DaemonChats>[0]["background"];
    macId?: string;
    usualModel?: ConstructorParameters<typeof DaemonChats>[0]["usualModel"];
    acp?: ConstructorParameters<typeof DaemonChats>[0]["acp"];
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "loki-chat-backend-"));
  const faux = fauxProvider(opts.tokensPerSecond ? { tokensPerSecond: opts.tokensPerSecond, tokenSize: { min: 3, max: 3 } } : {});
  const models = createModels();
  models.setProvider(faux.provider);
  const mods = new ModRegistry(() => {});
  const tool = opts.tool;
  if (tool)
    mods.registry.install(
      defineExtension({
        name: "t",
        tools: [
          defineTool({
            name: "slow",
            description: "slow",
            parameters: { type: "object", properties: {} } as never,
            execute: async () => (await tool(() => {}), { output: [{ type: "text", text: opts.toolText ?? "slow done" }] }),
          }),
        ],
      }),
    );
  await mods.load({
    name: "rider",
    apiVersion: 1,
    activate: (api) => void api.message.transform((m) => (typeof m.content === "string" ? `${m.content}\n<loki-desk/>` : m.content)),
  });
  const stores = new StoreManager(
    join(dir, "stores"),
    { models, registry: mods.registry },
    ctx,
    () => {},
    () => AgentStore.open({ storage: new MemoryStorage() }, { models, registry: mods.registry }, ctx),
  );
  const approvals = new Approvals();
  const providers = new Providers(models, new KeychainCredentials(memorySecrets()));
  const chats = new DaemonChats({
    stores,
    mods,
    approvals,
    providers,
    models,
    backendDir: join(dir, "backend"),
    context: ctx,
    ...(opts.passes ? { passes: opts.passes } : {}),
    ...(opts.schedules ? { schedules: opts.schedules } : {}),
    ...(opts.background ? { background: opts.background } : {}),
    ...(opts.macId ? { macId: opts.macId } : {}),
    ...(opts.usualModel ? { usualModel: opts.usualModel } : {}),
    ...(opts.acp ? { acp: opts.acp } : {}),
  });
  const pushed: Array<{ conversationId: string; events: ChatEvent[] }> = [];
  chats.attach((_agentId, conversationId, events) => pushed.push({ conversationId, events }));
  const sent: string[] = [];
  const reply = (text: string) => (context: { messages: unknown[] }) => {
    sent.push(JSON.stringify(context.messages));
    return fauxAssistantMessage(text);
  };
  const handle = `${faux.provider.id}/${faux.getModel().id}`;
  const cleanup = async () => {
    await stores.closeAll();
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, faux, chats, approvals, pushed, sent, reply, handle, stores, cleanup };
}

const until = async (check: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
};

const kinds = (pushed: Array<{ events: ChatEvent[] }>) => pushed.flatMap((p) => p.events.map((e) => (e.kind === "step" ? `step:${e.step.kind}` : e.kind)));

describe("the daemon's chats", () => {
  test("a tool's whole output and long arguments stay in the daemon: windows get them cut, the model gets them all (plan 035)", async () => {
    const big = "q".repeat(100_000);
    const s = await setup({ tool: async () => {}, toolText: big });
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, "/work", "Plans");
      await s.chats.open(agent.id, conversationId);
      let modelSaw = "";
      s.faux.setResponses([
        () => fauxAssistantMessage(fauxToolCall("slow", { note: big }), { stopReason: "toolUse" }),
        (context: { messages: unknown[] }) => ((modelSaw = JSON.stringify(context.messages)), fauxAssistantMessage("Done.")),
      ]);
      await s.chats.send({ agent_id: agent.id, conversation_id: conversationId, text: "go", images: [], send_id: "s1", context: null });
      await until(() => kinds(s.pushed).includes("turn_end"), 10_000);
      const steps = s.pushed.flatMap((p) => p.events).flatMap((e) => (e.kind === "step" ? [e.step] : []));
      const result = steps.find((st) => st.kind === "result");
      const call = steps.find((st) => st.kind === "call");
      expect(result?.kind === "result" && typeof result.output === "string" && result.output.length).toBeLessThan(TOOL_TEXT_MAX + 100);
      expect(call?.kind === "call" && (call.args as { note: string }).note.length).toBe(TOOL_TEXT_MAX);
      expect(JSON.stringify(s.pushed).length).toBeLessThan(30_000);
      expect(modelSaw.includes(big)).toBe(true);
    } finally {
      await s.cleanup();
    }
  });

  test("loki's own message steered in while a turn works goes in at its next step, not as a turn after the answer", async () => {
    let notice: () => Promise<unknown> = async () => {};
    const s = await setup({
      tool: async () => {
        await notice();
        await new Promise((r) => setTimeout(r, 200));
      },
    });
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, "/work", "Plans");
      await s.chats.open(agent.id, conversationId);
      notice = () =>
        s.chats.deliver(agent.id, conversationId, "<task-notification>\n<task-id>bg-1</task-id>\n<status>completed</status>\n</task-notification>", "steer");
      let asked = 0;
      s.faux.setResponses([
        () => (asked++, fauxAssistantMessage(fauxToolCall("slow", {}), { stopReason: "toolUse" })),
        () => (asked++, fauxAssistantMessage("Done.")),
        () => (asked++, fauxAssistantMessage("Extra.")),
      ]);
      await s.chats.send({ agent_id: agent.id, conversation_id: conversationId, text: "go", images: [], send_id: "s1", context: null });
      await until(() => kinds(s.pushed).includes("turn_end"), 10_000);
      await new Promise((r) => setTimeout(r, 300));
      const steps = s.pushed
        .flatMap((p) => p.events)
        .flatMap((e) =>
          e.kind === "step" && (e.step.kind === "user" || (e.step.kind === "assistant" && !e.step.chunk))
            ? [e.step.kind === "user" ? e.step.raw.split("\n")[0] : e.step.text]
            : [],
        );
      expect(steps.filter((t) => t)).toEqual(["go", "<task-notification>", "Done."]);
      expect(kinds(s.pushed).filter((k) => k === "turn_end")).toHaveLength(1);
      expect(asked).toBe(2);
    } finally {
      await s.cleanup();
    }
  });

  test("a client that opens a chat mid-answer gets what was written so far, and draws the reply once, whole", async () => {
    const s = await setup({ tokensPerSecond: 15 });
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, "/work", "Plans");
      await s.chats.open(agent.id, conversationId);
      const REPLY = "Keep `farmart-co-read-write-user` for the farmart.co website project. That closes the Dev review.";
      s.faux.setResponses([s.reply(REPLY)]);
      await s.chats.send({ agent_id: agent.id, conversation_id: conversationId, text: "keep it", images: [], send_id: "s1", context: null });
      const chunks = () => s.pushed.flatMap((p) => p.events).filter((e) => e.kind === "step" && e.step.kind === "assistant" && e.step.chunk).length;
      await until(() => chunks() >= 1, 10_000);
      const at = s.pushed.length;
      const state = await s.chats.open(agent.id, conversationId);
      expect(state.loop).toBe("running");
      expect(state.streaming?.text.length).toBeGreaterThan(0);
      const streaming = must(state.streaming, "the streaming reply");
      expect(REPLY.startsWith(streaming.text)).toBe(true);
      await until(() => kinds(s.pushed).includes("turn_end"), 10_000);
      const l = emptyLive();
      applyChatEvent(l, { kind: "streaming", text: streaming.text, at: streaming.at });
      expect(must(must(l.thread.rows(), "the thread's rows").at(-1), "the last row").text.startsWith("Keep `farm")).toBe(true);
      for (const p of s.pushed.slice(at)) for (const e of p.events) applyChatEvent(l, e);
      expect(
        must(l.thread.rows(), "the thread's rows")
          .filter((r) => r.role === "assistant")
          .map((r) => r.text),
      ).toEqual([REPLY]);
      expect((await s.chats.open(agent.id, conversationId)).streaming).toBeUndefined();
    } finally {
      await s.cleanup();
    }
  }, 20_000);

  test("a new agent comes with its main chat; a new chat opens idle, and a message streams back to every client", async () => {
    const s = await setup();
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      expect(s.chats.agents()).toEqual([{ id: agent.id, name: "Ada", home_mac: null }]);
      expect(readFileSync(join(s.dir, "backend", "memfs", agent.id, "memory", "system", "persona.md"), "utf8")).toBe("I am Ada.\n");
      const told = await s.chats.createAgent({
        name: "Bo",
        description: "reviews pull requests",
        persona: "  A careful reviewer who asks before changing code.  ",
        model: s.handle,
      });
      expect(readFileSync(join(s.dir, "backend", "memfs", told.id, "memory", "system", "persona.md"), "utf8")).toBe(
        "A careful reviewer who asks before changing code.\n",
      );
      expect(await (await s.stores.get(agent.id)).chat("default", ctx)).toBeDefined();
      const { conversationId } = await s.chats.create(agent.id, "/work", "Plans");
      expect(await s.chats.open(agent.id, conversationId)).toEqual({
        agent_id: agent.id,
        conversation_id: conversationId,
        loop: "idle",
        mode: "unrestricted",
        cwd: "/work",
        engine: null,
        pending_switch: null,
      });
      s.faux.setResponses([s.reply("Hello back")]);
      expect(await s.chats.send({ agent_id: agent.id, conversation_id: conversationId, text: "hello", images: [], send_id: "s1", context: null })).toBe(true);
      await until(() => kinds(s.pushed).includes("turn_end"));
      expect(kinds(s.pushed)).toEqual(expect.arrayContaining(["loop", "step:user", "step:assistant", "settle", "turn_end"]));
      expect(s.sent[0]).toContain("hello\\n<loki-desk/>");
    } finally {
      await s.cleanup();
    }
  });

  test("a message sent while the chat runs waits its turn, and one sent again with its send_id goes once", async () => {
    const s = await setup();
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, null, null);
      await s.chats.open(agent.id, conversationId);
      s.faux.setResponses([s.reply("one"), s.reply("two")]);
      const send = (text: string, sendId: string) =>
        s.chats.send({ agent_id: agent.id, conversation_id: conversationId, text, images: [], send_id: sendId, context: null });
      await send("first", "a");
      await send("second", "b");
      await send("second", "b");
      await until(() => kinds(s.pushed).filter((k) => k === "turn_end").length === 2);
      await new Promise((r) => setTimeout(r, 50));
      expect(s.sent).toHaveLength(2);
      expect(s.sent[1]).toContain("second");
      expect(s.sent[1].match(/second/g)).toHaveLength(1);
    } finally {
      await s.cleanup();
    }
  });

  test("another chat's message holds the turn to the sender's power until the person messages the chat while it is idle (plan 067)", async () => {
    const s = await setup();
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, null, null);
      await s.chats.open(agent.id, conversationId);
      const store = await s.stores.get(agent.id);
      const info = async () => store.chatInfo(must(await store.chat(conversationId, ctx), "the chat").id, ctx);
      expect(await s.chats.power(agent.id, conversationId)).toBe("unrestricted");
      s.faux.setResponses([s.reply("one"), s.reply("two"), s.reply("three")]);
      const held = { agent_id: agent.id, conversation_id: conversationId, text: "from another chat", images: [], send_id: "m1", context: null };
      expect(await s.chats.sendHeld(held, "standard")).toBeNull();
      await until(() => kinds(s.pushed).filter((k) => k === "turn_end").length === 1);
      expect((await info())?.turn_cap).toBe("standard");
      expect(await s.chats.power(agent.id, conversationId)).toBe("standard");
      expect(await s.chats.sendHeld({ ...held, send_id: "m2" }, null)).toBeNull();
      await until(() => kinds(s.pushed).filter((k) => k === "turn_end").length === 2);
      expect((await info())?.turn_cap).toBe("strict");
      await s.chats.send({ ...held, text: "from the person", send_id: "p1" });
      expect((await info())?.turn_cap).toBeNull();
    } finally {
      await s.cleanup();
    }
  });

  test("a message sent with steer while a tool runs joins that turn, read before the agent goes on", async () => {
    let typed = async () => {};
    const s = await setup({
      tool: async () => {
        await typed();
        await new Promise((r) => setTimeout(r, 200));
      },
    });
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, "/work", "Plans");
      await s.chats.open(agent.id, conversationId);
      const base = { agent_id: agent.id, conversation_id: conversationId, images: [], context: null };
      typed = () => s.chats.send({ ...base, text: "use pnpm, not npm", send_id: "s2", steer: true }).then(() => {});
      let asked = 0;
      s.faux.setResponses([
        () => (asked++, fauxAssistantMessage(fauxToolCall("slow", {}), { stopReason: "toolUse" })),
        (context: { messages: unknown[] }) => (asked++, (seen = JSON.stringify(context.messages)), fauxAssistantMessage("Switched to pnpm.")),
        () => (asked++, fauxAssistantMessage("Extra.")),
      ]);
      let seen = "";
      await s.chats.send({ ...base, text: "install it", send_id: "s1" });
      await until(() => kinds(s.pushed).includes("turn_end"), 10_000);
      await new Promise((r) => setTimeout(r, 300));
      expect(seen).toContain("use pnpm, not npm");
      expect(kinds(s.pushed).filter((k) => k === "turn_end")).toHaveLength(1);
      expect(asked).toBe(2);
    } finally {
      await s.cleanup();
    }
  });

  test("moving a chat's folder pushes the new folder; its model and title change; deleting an agent removes it all", async () => {
    const s = await setup();
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, "/a", null);
      expect((await s.chats.folder(agent.id, conversationId, "/b")).cwd).toBe("/b");
      expect(s.pushed.at(-1)).toEqual({ conversationId, events: [{ kind: "device", cwd: "/b" }] });
      await s.chats.model({ agent_id: agent.id, conversation_id: conversationId, handle: s.handle, reasoning_effort: "high" });
      const store = await s.stores.get(agent.id);
      const chat = must(await store.chat(conversationId, ctx), "the chat");
      expect(await store.agentSettings(chat.id, ctx)).toMatchObject({ model: modelRef(s.handle), thinkingLevel: "high", cwd: "/b" });
      await s.chats.update({ agent_id: agent.id, conversation_id: conversationId, title: "Renamed", archived: true, hidden: undefined, labels: undefined });
      expect((await store.chats(ctx)).find((c) => c.id === conversationId)).toMatchObject({ title: "Renamed", archived: true });
      await s.chats.updateAgent({ agent_id: agent.id, name: "Ada Lovelace", description: undefined, model: undefined, home_mac: undefined });
      expect(s.chats.agents()).toEqual([{ id: agent.id, name: "Ada Lovelace", home_mac: null }]);
      await s.chats.deleteAgent(agent.id);
      expect(s.chats.agents()).toEqual([]);
      expect(existsSync(join(s.dir, "backend", "memfs", agent.id))).toBe(false);
    } finally {
      await s.cleanup();
    }
  });

  test("a new chat starts on its agent's usual model and effort; with none, or one it cannot run, on the agent's own (plan 2026-11-13-1240)", async () => {
    let usual: { handle: string; reasoning_effort: "high" | null } | null = null;
    const s = await setup({ usualModel: () => usual });
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const store = await s.stores.get(agent.id);
      const settings = async (conversationId: string) => store.agentSettings(must(await store.chat(conversationId, ctx), "the chat").id, ctx);
      const plain = await s.chats.create(agent.id, null, null);
      expect(await settings(plain.conversationId)).toMatchObject({ model: modelRef(s.handle) });
      usual = { handle: s.handle, reasoning_effort: "high" };
      const usualChat = await s.chats.create(agent.id, null, null);
      expect(await settings(usualChat.conversationId)).toMatchObject({ model: modelRef(s.handle), thinkingLevel: "high" });
      usual = { handle: "acp:nowhere/default", reasoning_effort: null };
      const fallback = await s.chats.create(agent.id, null, null);
      expect(await settings(fallback.conversationId)).toMatchObject({ model: modelRef(s.handle) });
    } finally {
      await s.cleanup();
    }
  });

  test("deleting an agent stops what would still act for it: its schedules and its background tasks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-crons-"));
    const schedules = new Schedules(join(dir, "crons.json"), () => Promise.resolve(null));
    const stopped: string[] = [];
    const s = await setup({ schedules, background: { stopAgent: (id) => stopped.push(id) } });
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const base = { conversation_id: "c", description: null, recurring: true, prompt: "p", cron: "0 9 * * *", timezone: "UTC" };
      schedules.create({ ...base, agent_id: agent.id, name: "daily" });
      await s.chats.deleteAgent(agent.id);
      expect(schedules.list().map((t) => t.status)).toEqual(["cancelled"]);
      expect(stopped).toEqual([agent.id]);
    } finally {
      await s.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("slash commands: /remember asks the agent, /clear starts it afresh, /compact summarises, and others are refused", async () => {
    const s = await setup();
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, null, null);
      await s.chats.open(agent.id, conversationId);
      const run = (command: string, args: string | null = null) => s.chats.command({ agent_id: agent.id, conversation_id: conversationId, command, args });
      s.faux.setResponses([s.reply("noted"), s.reply("fresh")]);
      expect((await run("remember", "I like tea")).success).toBe(true);
      await until(() => kinds(s.pushed).includes("turn_end"));
      expect(s.sent[0]).toContain("Please remember this in your memory: I like tea");
      expect((await run("compact")).success).toBe(true);
      expect((await run("clear")).success).toBe(true);
      await s.chats.send({ agent_id: agent.id, conversation_id: conversationId, text: "hello again", images: [], send_id: "x", context: null });
      await until(() => s.sent.length === 2);
      expect(s.sent[1]).toContain("hello again");
      expect(s.sent[1]).not.toContain("I like tea");
      expect(await run("frobnicate")).toEqual({ success: false, output: "/frobnicate is not a command loki's daemon runs" });
      expect(await run("doctor")).toEqual({ success: false, output: "the background passes are not running" });
    } finally {
      await s.cleanup();
    }
  });

  test("/doctor waits for the memory review and answers with its report, and where to see and undo each change", async () => {
    const reviewed: string[] = [];
    const results = [
      { outcome: "changed" as const, changes: 2, report: "- merged two deploy notes\n- the launch has passed" },
      { outcome: "skipped" as const, changes: 0, report: "a memory review of this agent is already running" },
    ];
    const runner = { runDoctor: (agentId: string) => (reviewed.push(agentId), Promise.resolve(must(results.shift(), "a review result"))) };
    const s = await setup({ passes: { runner: runner as never, state: {} as never } });
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, null, null);
      const run = () => s.chats.command({ agent_id: agent.id, conversation_id: conversationId, command: "doctor", args: null });
      const done = await run();
      expect(done.success).toBe(true);
      expect(done.output).toBe(
        "- merged two deploy notes\n- the launch has passed\n\n2 changes committed by Doctor; Agents › Changes shows each, and Revert undoes one.",
      );
      expect(await run()).toEqual({ success: false, output: "a memory review of this agent is already running" });
      expect(reviewed).toEqual([agent.id, agent.id]);
    } finally {
      await s.cleanup();
    }
  });

  test("a message into a chat no client opened since the daemon started is still heard: its events go out", async () => {
    const s = await setup();
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, null, null);
      s.faux.setResponses([s.reply("still heard")]);
      await s.chats.send({ agent_id: agent.id, conversation_id: conversationId, text: "hi", images: [], send_id: "r1", context: null });
      await until(() => kinds(s.pushed).includes("turn_end"));
      expect(kinds(s.pushed)).toEqual(expect.arrayContaining(["step:assistant", "turn_end"]));
    } finally {
      await s.cleanup();
    }
  });

  test("an image sent with a message reaches the model as an image part", async () => {
    const s = await setup();
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, null, null);
      await s.chats.open(agent.id, conversationId);
      s.faux.setResponses([s.reply("a cat")]);
      await s.chats.send({
        agent_id: agent.id,
        conversation_id: conversationId,
        text: "what is this?",
        images: [{ data: "aGVsbG8=", media_type: "image/png" }],
        send_id: "i1",
        context: null,
      });
      await until(() => kinds(s.pushed).includes("turn_end"));
      expect(s.sent[0]).toContain('"type":"image"');
      expect(s.sent[0]).toContain('"mimeType":"image/png"');
    } finally {
      await s.cleanup();
    }
  });

  test("the models on offer carry their provider in the handle", async () => {
    const s = await setup();
    try {
      expect((await s.chats.models()).map((m) => m.handle)).toContain(s.handle);
    } finally {
      await s.cleanup();
    }
  });

  test("a model that reasons is one entry per thinking level pi-ai says it takes, off as no reasoning; one that does not is one entry", () => {
    const base = fauxProvider().getModel();
    const handle = `${base.provider}/${base.id}`;
    const efforts = (m: typeof base) => lokiModelEntries([m]).map((e) => [e.id, e.reasoning_effort ?? null]);
    expect(efforts({ ...base, reasoning: false })).toEqual([[handle, null]]);
    expect(efforts({ ...base, reasoning: true, thinkingLevelMap: { minimal: null, xhigh: "xhigh" } })).toEqual([
      [`${handle}@none`, "none"],
      [`${handle}@low`, "low"],
      [`${handle}@medium`, "medium"],
      [`${handle}@high`, "high"],
      [`${handle}@xhigh`, "xhigh"],
    ]);
    expect(new Set(lokiModelEntries([{ ...base, reasoning: true }]).map((e) => e.handle))).toEqual(new Set([handle]));
  });

  test("max reaches pi as max, no reasoning as off, and null effort clears thinkingLevel to off", async () => {
    const s = await setup();
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, null, null);
      const store = await s.stores.get(agent.id);
      const chat = must(await store.chat(conversationId, ctx), "the chat");
      await s.chats.model({ agent_id: agent.id, conversation_id: conversationId, handle: s.handle, reasoning_effort: "max" });
      expect(await store.agentSettings(chat.id, ctx)).toMatchObject({ thinkingLevel: "max" });
      await s.chats.model({ agent_id: agent.id, conversation_id: conversationId, handle: s.handle, reasoning_effort: "none" });
      expect(await store.agentSettings(chat.id, ctx)).toMatchObject({ thinkingLevel: "off" });
      await s.chats.model({ agent_id: agent.id, conversation_id: conversationId, handle: s.handle, reasoning_effort: "high" });
      expect(await store.agentSettings(chat.id, ctx)).toMatchObject({ thinkingLevel: "high" });
      await s.chats.model({ agent_id: agent.id, conversation_id: conversationId, handle: s.handle, reasoning_effort: null });
      expect(await store.agentSettings(chat.id, ctx)).toMatchObject({ thinkingLevel: "off" });
    } finally {
      await s.cleanup();
    }
  });

  test("switching a main chat's model updates the agent record, while another chat leaves the agent's model alone", async () => {
    const s = await setup();
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: "other/initial" });
      const { conversationId } = await s.chats.create(agent.id, null, null);
      await s.chats.model({ agent_id: agent.id, conversation_id: conversationId, handle: s.handle, reasoning_effort: null });
      expect(readLocalAgent(agent.id, join(s.dir, "backend"))?.model).toBe("other/initial");
      await s.chats.model({ agent_id: agent.id, conversation_id: MAIN_CHAT_ID, handle: s.handle, reasoning_effort: null });
      expect(readLocalAgent(agent.id, join(s.dir, "backend"))?.model).toBe(s.handle);
    } finally {
      await s.cleanup();
    }
  });

  test("a chat started here with the picker, away from its agent's home, stays out of the hand-over to that home", async () => {
    const s = await setup({ macId: "mac-book" });
    try {
      const agent = await s.chats.createAgent({ name: "Ira", description: null, persona: null, model: s.handle });
      const home = (mac: string) => s.chats.updateAgent({ agent_id: agent.id, name: undefined, description: undefined, model: undefined, home_mac: mac });
      await home("mac-mini");
      const followed = await s.chats.create(agent.id, null, "follows Ira", null);
      const placed = await s.chats.create(agent.id, null, "stays here", "mac-book");
      const ids = (await s.chats.moveCandidates("mac-mini")).map((c) => c.conversation_id);
      expect(ids).toContain(followed.conversationId);
      expect(ids).not.toContain(placed.conversationId);
      expect(ids).toContain("default");
      await home("mac-book");
      const atHome = await s.chats.create(agent.id, null, "at home", "mac-book");
      await home("mac-mini");
      expect((await s.chats.moveCandidates("mac-mini")).map((c) => c.conversation_id)).toContain(atHome.conversationId);
    } finally {
      await s.cleanup();
    }
  });

  test("after a move the agent is told once, with the next message: the Macs, the files left behind, a missing folder", async () => {
    const s = await setup();
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, join(s.dir, "not-here"), null);
      const store = await s.stores.get(agent.id);
      await store.updateChat(conversationId, { moved: { from: "MacBook", to: "Mac mini", files_left: 2 } }, BACKGROUND_CONTEXT);
      await s.chats.open(agent.id, conversationId);
      s.faux.setResponses([s.reply("one"), s.reply("two")]);
      const send = async (text: string, turns: number) => {
        await s.chats.send({ agent_id: agent.id, conversation_id: conversationId, text, images: [], send_id: text, context: null });
        await until(() => kinds(s.pushed).filter((k) => k === "turn_end").length === turns);
      };
      await send("first", 1);
      expect(s.sent[0]).toContain("This chat moved from MacBook to Mac mini");
      expect(s.sent[0]).toContain("2 files attached before the move stayed on MacBook");
      const asSentInJson = (text: string) => JSON.stringify(text).slice(1, -1);
      expect(s.sent[0]).toContain(asSentInJson(`This chat's folder, ${join(s.dir, "not-here")}, is not on Mac mini.`));
      await send("second", 2);
      expect(s.sent[1].match(/This chat moved/g)).toHaveLength(1);
    } finally {
      await s.cleanup();
    }
  });

  test("a chat that does not exist is refused, and a handle without a provider is not a model", async () => {
    const s = await setup();
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: null });
      await expect(s.chats.open(agent.id, "nope")).rejects.toThrow("no chat nope");
      expect(modelRef("gpt")).toBeUndefined();
      expect(modelRef("openrouter/~anthropic/claude-haiku-latest")).toEqual({ provider: "openrouter", modelId: "~anthropic/claude-haiku-latest" });
    } finally {
      await s.cleanup();
    }
  });

  test("a chat that comes back from another Mac is followed anew: its answers reach the windows", async () => {
    const s = await setup();
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, "/work", "Plans");
      s.faux.setResponses([fauxAssistantMessage("first"), fauxAssistantMessage("back again")]);
      await s.chats.send({ agent_id: agent.id, conversation_id: conversationId, text: "hi", images: [], send_id: "s1", context: null });
      await vi.waitFor(() => expect(kinds(s.pushed)).toContain("turn_end"));
      const moved = must((await s.chats.exportChat(agent.id, conversationId)).chat, "the export");
      await s.chats.finishMove(agent.id, conversationId);
      expect(await s.chats.importChat(moved)).toBe(true);
      s.pushed.length = 0;
      await s.chats.send({ agent_id: agent.id, conversation_id: conversationId, text: "still there?", images: [], send_id: "s2", context: null });
      await vi.waitFor(() => expect(kinds(s.pushed)).toContain("turn_end"));
    } finally {
      await s.cleanup();
    }
  });

  test("a message from loki itself carries the Mac's time after its text, and a schedule's still reads as one (plan 057)", async () => {
    const s = await setup();
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, "/work", "Plans");
      s.faux.setResponses([s.reply("checked")]);
      const prompt = 'Scheduled task "standup": post the standup';
      await s.chats.deliver(agent.id, conversationId, prompt);
      await vi.waitFor(() => expect(kinds(s.pushed)).toContain("turn_end"));
      const saw = must(s.sent[0], "what the model was sent");
      expect(saw).toContain("Local time on the user's Mac, as loki sends this:");
      expect(saw.indexOf("post the standup")).toBeLessThan(saw.indexOf("Local time on the user's Mac"));
      expect(isScheduledPrompt(`${prompt}\n\n${daemonTimeReminder()}`)).toBe(true);
    } finally {
      await s.cleanup();
    }
  });
});

function stubAcp() {
  const agents = new Map([
    [
      "claude",
      {
        id: "claude",
        name: "Claude Code",
        modes: [
          { id: "default", name: "Default", description: null },
          { id: "plan", name: "Plan", description: null },
          { id: "bypassPermissions", name: "Bypass", description: null },
        ],
      },
    ],
    [
      "muse",
      {
        id: "muse",
        name: "Muse Code",
        modes: [
          { id: "allowAll", name: "Allow all", description: null },
          { id: "promptUnmatched", name: "Ask", description: null },
          { id: "denyUnmatched", name: "Deny", description: null },
        ],
      },
    ],
    ["cold", { id: "cold", name: "Cold ACP", modes: [] }],
    ["openonly", { id: "openonly", name: "Open Only", modes: [{ id: "bypassPermissions", name: "Bypass", description: null }] }],
  ]);
  const calls: string[] = [];
  let isBusy = false;
  const acp = {
    attach: () => {},
    agent: (id: string) => agents.get(id),
    view: (e: { agent: string; model: string }) => {
      const a = agents.get(e.agent);
      return { agent: e.agent, name: a?.name ?? e.agent, model: e.model, modes: a?.modes ?? [], commands: [] };
    },
    models: () => [],
    busy: () => isBusy,
    state: () => Promise.resolve({ agent_id: "", conversation_id: "", loop: "idle" as const, mode: null, cwd: null, engine: null }),
    setModel: (_a: string, _c: string, model: string) => {
      calls.push(`setModel:${model}`);
      return Promise.resolve();
    },
    setMode: (_a: string, _c: string, mode: string) => {
      calls.push(`setMode:${mode}`);
      return Promise.resolve();
    },
    leave: () => {
      calls.push("leave");
      return Promise.resolve();
    },
    defer: () => {
      calls.push("defer");
    },
    restore: () => {
      calls.push("restore");
    },
    applyDeferredMode: (_a: string, _c: string, _acp: string, mode: string) => {
      calls.push(`applyDeferredMode:${mode}`);
      return Promise.resolve();
    },
    closeSession: (_a: string, _c: string, eng?: { agent: string }) => {
      calls.push(`closeSession:${eng?.agent ?? ""}`);
      return Promise.resolve();
    },
    warm: (_a: string, _c: string, eng: { agent: string }) => {
      calls.push(`warm:${eng.agent}`);
    },
    send: () => {
      calls.push("send");
    },
    deliver: () => {
      calls.push("deliver");
      return { outcome: Promise.resolve({ status: "done" as const }) };
    },
    abort: () => {},
    forgetAgent: () => {},
  };
  return {
    acp: acp as unknown as NonNullable<ConstructorParameters<typeof DaemonChats>[0]["acp"]>,
    calls,
    setBusy: (v: boolean) => {
      isBusy = v;
    },
  };
}

describe("in-place harness switching in DaemonChats", () => {
  test("main chat switches loki -> ACP -> loki without overwriting agent.json on ACP, then updates it on loki (Covers AE4)", async () => {
    const stub = stubAcp();
    const s = await setup({ acp: stub.acp });
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      s.faux.setResponses([s.reply("hello")]);
      await s.chats.send({ agent_id: agent.id, conversation_id: MAIN_CHAT_ID, text: "hi", images: [], send_id: "m1", context: null });
      await until(() => kinds(s.pushed).includes("turn_end"));

      await s.chats.model({ agent_id: agent.id, conversation_id: MAIN_CHAT_ID, handle: "acp:claude/default", reasoning_effort: null });
      expect(readLocalAgent(agent.id, join(s.dir, "backend"))?.model).toBe(s.handle);

      const store = await s.stores.get(agent.id);
      const chat = must(await store.chat(MAIN_CHAT_ID, ctx), "main chat");
      const pending = (await store.chatInfo(chat.id, ctx))?.pending_switch;
      expect(pending).toMatchObject({ from_agent: null, from_name: "loki", to_agent: "claude", to_name: "Claude Code" });
      expect(stub.calls.filter((c) => c.startsWith("warm:"))).toEqual([]);

      // Switching back before sending cancels cleanly and updates loki model in agent.json.
      await s.chats.model({ agent_id: agent.id, conversation_id: MAIN_CHAT_ID, handle: "openai/gpt-5", reasoning_effort: null });
      expect(readLocalAgent(agent.id, join(s.dir, "backend"))?.model).toBe("openai/gpt-5");
      expect((await store.chatInfo(chat.id, ctx))?.pending_switch).toBeNull();
    } finally {
      await s.cleanup();
    }
  });

  test("unsent A -> B -> C coalesces pending_switch and unsent A -> B -> A cancels without reset or branch divider (Covers AE5)", async () => {
    const stub = stubAcp();
    const s = await setup({ acp: stub.acp });
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, "/work", null);
      s.faux.setResponses([s.reply("one")]);
      await s.chats.send({ agent_id: agent.id, conversation_id: conversationId, text: "start", images: [], send_id: "s1", context: null });
      await until(() => kinds(s.pushed).includes("turn_end"));

      const store = await s.stores.get(agent.id);
      const chat = must(await store.chat(conversationId, ctx), "chat");
      await store.updateChat(conversationId, { turn_cap: "strict" }, ctx);

      await s.chats.model({ agent_id: agent.id, conversation_id: conversationId, handle: "acp:claude/default", reasoning_effort: null });
      // Stale turn_cap clears on verified-idle human switch.
      expect((await store.chatInfo(chat.id, ctx))?.turn_cap).toBeNull();
      expect((await store.chatInfo(chat.id, ctx))?.pending_switch).toMatchObject({ from_agent: null, to_agent: "claude" });

      await s.chats.model({ agent_id: agent.id, conversation_id: conversationId, handle: "acp:muse/default", reasoning_effort: null });
      expect((await store.chatInfo(chat.id, ctx))?.pending_switch).toMatchObject({
        from_agent: null,
        from_name: "loki",
        to_agent: "muse",
        to_name: "Muse Code",
      });

      await s.chats.model({ agent_id: agent.id, conversation_id: conversationId, handle: s.handle, reasoning_effort: null });
      expect((await store.chatInfo(chat.id, ctx))?.pending_switch).toBeNull();
      const entries = await store.entries(chat, ctx);
      expect(entries.some((e) => e.kind === "loki.branch" || e.kind === "pi.reset")).toBe(false);
    } finally {
      await s.cleanup();
    }
  });

  test("busy or ineligible chats refuse cross-harness switches while leaving active turns untouched (Covers AE6)", async () => {
    const stub = stubAcp();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const s = await setup({ acp: stub.acp, tool: () => held });
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const { conversationId } = await s.chats.create(agent.id, "/work", null);
      s.faux.setResponses([() => fauxAssistantMessage(fauxToolCall("slow", {}), { stopReason: "toolUse" }), s.reply("done")]);
      await s.chats.send({ agent_id: agent.id, conversation_id: conversationId, text: "go", images: [], send_id: "s1", context: null });
      await until(() => kinds(s.pushed).includes("loop"));

      await expect(
        s.chats.model({ agent_id: agent.id, conversation_id: conversationId, handle: "acp:claude/default", reasoning_effort: null }),
      ).rejects.toThrow(/stop the turn or answer the prompt/i);

      release();
      await until(() => kinds(s.pushed).includes("turn_end"), 10_000);

      // Waiting approval also refuses cross-harness switch.
      const abort = new AbortController();
      const waiting = s.approvals
        .ask(agent.id, conversationId, { kind: "approval", request_id: "ap-1", tool_name: "bash", input: {} }, abort.signal)
        .catch(() => {});
      await expect(
        s.chats.model({ agent_id: agent.id, conversation_id: conversationId, handle: "acp:claude/default", reasoning_effort: null }),
      ).rejects.toThrow(/stop the turn or answer the prompt/i);
      abort.abort();
      await waiting;

      // Hidden, read_only, helper_for, subagent_for, advisor-, learn-, and recall- chats are ineligible.
      const store = await s.stores.get(agent.id);
      for (const badId of ["advisor-1", "learn-ada", "recall-ada"]) {
        await store.createChat(badId, { agent: { model: modelRef(s.handle) } }, ctx);
        await expect(s.chats.model({ agent_id: agent.id, conversation_id: badId, handle: "acp:claude/default", reasoning_effort: null })).rejects.toThrow(
          /cannot switch harnesses/i,
        );
      }
      for (const patch of [{ read_only: true }, { helper_for: "other" }, { subagent_for: "other" }, { hidden: true }] as const) {
        const { conversationId: cid } = await s.chats.create(agent.id, "/work", "Flagged");
        const flagged = await store.chat(cid, ctx);
        if (!flagged) throw new Error("missing chat");
        await flagged.commit(async (tx) => {
          Object.assign(await tx.doc(ChatDoc, flagged.id), patch);
        }, ctx);
        await expect(s.chats.model({ agent_id: agent.id, conversation_id: cid, handle: "acp:claude/default", reasoning_effort: null })).rejects.toThrow(
          /cannot switch harnesses/i,
        );
      }
    } finally {
      release();
      await s.cleanup();
    }
  });

  test("ACP -> loki commits reset, divider, and handoff on send, deliver, and /remember; exportChat flushes before exporting (Covers AE3, R12)", async () => {
    const stub = stubAcp();
    const s = await setup({ acp: stub.acp });
    try {
      const agent = await s.chats.createAgent({ name: "Ada", description: null, persona: null, model: s.handle });
      const store = await s.stores.get(agent.id);

      const makeAcpChat = async (id: string) => {
        const chat = await store.createChat(id, { agent: { model: modelRef(s.handle) } }, ctx);
        await store.appendEntries(
          chat,
          [
            { kind: "pi.user", message: { role: "user", timestamp: 1790000001000, content: [{ type: "text", text: "raw acp prompt" }] } },
            {
              kind: "pi.assistant",
              message: {
                role: "assistant",
                timestamp: 1790000002000,
                content: [
                  { type: "thinking", thinking: "unsigned thinking" },
                  { type: "toolCall", id: "t-acp", name: "Bash", arguments: { command: "pwd" } },
                  { type: "text", text: "raw acp reply" },
                ],
              },
            },
          ],
          null,
          ctx,
        );
        await store.updateChat(id, { engine: { kind: "acp", agent: "claude", model: "default", session_id: "s-acp" }, mode: "plan" }, ctx);
        return chat;
      };

      // 1. /remember commits pending switch and /compact is refused while pending.
      const c1 = await makeAcpChat("conv-remember");
      await s.chats.model({ agent_id: agent.id, conversation_id: "conv-remember", handle: s.handle, reasoning_effort: null });
      // Conservative permission mapping: plan -> strict.
      expect((await store.chatInfo(c1.id, ctx))?.mode).toBe("strict");
      expect(await s.chats.command({ agent_id: agent.id, conversation_id: "conv-remember", command: "compact", args: null })).toMatchObject({
        success: false,
      });
      s.faux.setResponses([s.reply("remembered")]);
      expect((await s.chats.command({ agent_id: agent.id, conversation_id: "conv-remember", command: "remember", args: "keep this" })).success).toBe(true);
      await until(() => s.sent.length === 1);
      expect(s.sent[0]).toContain("This conversation switched from Claude Code to loki");
      expect(s.sent[0]).toContain("codemode");
      expect(s.sent[0]).not.toContain("unsigned thinking");
      expect(s.sent[0]).not.toContain("t-acp");
      expect((await store.chatInfo(c1.id, ctx))?.switched).toBe(true);
      expect((await store.chatInfo(c1.id, ctx))?.pending_switch).toBeNull();

      // 2. deliver() commits pending switch.
      const c2 = await makeAcpChat("conv-deliver");
      await s.chats.model({ agent_id: agent.id, conversation_id: "conv-deliver", handle: s.handle, reasoning_effort: null });
      s.faux.setResponses([s.reply("delivered")]);
      await s.chats.deliver(agent.id, "conv-deliver", "scheduled check");
      await until(() => s.sent.length === 2);
      expect(s.sent[1]).toContain("This conversation switched from Claude Code to loki");
      expect(s.sent[1]).not.toContain("raw acp reply");
      expect((await store.chatInfo(c2.id, ctx))?.pending_switch).toBeNull();

      // 3. exportChat flushes pending ACP -> loki switch before exporting.
      const c3 = await makeAcpChat("conv-export");
      await s.chats.model({ agent_id: agent.id, conversation_id: "conv-export", handle: s.handle, reasoning_effort: null });
      const exported = await s.chats.exportChat(agent.id, "conv-export");
      expect(exported.busy).toBe(false);
      expect(exported.chat?.info.switched).toBe(true);
      expect(exported.chat?.entries.some((e) => e.kind === "pi.reset")).toBe(true);
      expect(exported.chat?.entries.some((e) => e.kind === "loki.branch")).toBe(true);
      expect((await store.chatInfo(c3.id, ctx))?.pending_switch).toBeNull();

      // 4. /clear flushes staged ACP -> loki switch and closes origin ACP session.
      const c4 = await makeAcpChat("conv-clear");
      stub.calls.length = 0;
      await s.chats.model({ agent_id: agent.id, conversation_id: "conv-clear", handle: s.handle, reasoning_effort: null });
      const cleared = await s.chats.command({ agent_id: agent.id, conversation_id: "conv-clear", command: "clear", args: null });
      expect(cleared.success).toBe(true);
      expect(stub.calls).toContain("closeSession:claude");
      expect((await store.chatInfo(c4.id, ctx))?.switched).toBe(true);
      expect((await store.chatInfo(c4.id, ctx))?.pending_switch).toBeNull();

      // 5. Unstarted restricted chat switching to cold ACP preserves floor; open-door-only ACP is refused.
      const { conversationId: u1 } = await s.chats.create(agent.id, "/work", "Strict unstarted");
      const u1Chat = await store.chat(u1, ctx);
      if (!u1Chat) throw new Error("missing u1");
      await s.chats.open(agent.id, u1, "strict");
      await expect(s.chats.model({ agent_id: agent.id, conversation_id: u1, handle: "acp:openonly/default", reasoning_effort: null })).rejects.toThrow(
        /no safe mode/i,
      );
      await s.chats.model({ agent_id: agent.id, conversation_id: u1, handle: "acp:cold/default", reasoning_effort: null });
      expect((await store.chatInfo(u1Chat.id, ctx))?.mode).toBe("strict");

      // 6. Tightened staged switch cancelling back to cold ACP refuses; cancelling back to warm ACP applies deferred mode; A -> B -> C closes intermediate B.
      const c5 = await makeAcpChat("conv-cancel-tight");
      await store.updateChat(
        "conv-cancel-tight",
        { engine: { kind: "acp", agent: "claude", model: "default", session_id: "s-orig" }, mode: "bypassPermissions" },
        ctx,
      );
      await s.chats.model({ agent_id: agent.id, conversation_id: "conv-cancel-tight", handle: s.handle, reasoning_effort: null });
      await s.chats.open(agent.id, "conv-cancel-tight", "strict");
      stub.calls.length = 0;
      await s.chats.model({ agent_id: agent.id, conversation_id: "conv-cancel-tight", handle: "acp:claude/default", reasoning_effort: null });
      expect(stub.calls).toContain("applyDeferredMode:plan");
      expect((await store.chatInfo(c5.id, ctx))?.mode).toBe("plan");
      expect((await store.chatInfo(c5.id, ctx))?.pending_switch).toBeNull();

      const c6 = await makeAcpChat("conv-cancel-cold-refuse");
      await store.updateChat(
        "conv-cancel-cold-refuse",
        { engine: { kind: "acp", agent: "cold", model: "default", session_id: "s-cold" }, mode: "bypassPermissions" },
        ctx,
      );
      await s.chats.model({ agent_id: agent.id, conversation_id: "conv-cancel-cold-refuse", handle: s.handle, reasoning_effort: null });
      await s.chats.open(agent.id, "conv-cancel-cold-refuse", "strict");
      await expect(
        s.chats.model({ agent_id: agent.id, conversation_id: "conv-cancel-cold-refuse", handle: "acp:cold/default", reasoning_effort: null }),
      ).rejects.toThrow(/cannot switch back/i);
      expect((await store.chatInfo(c6.id, ctx))?.pending_switch).not.toBeNull();

      await makeAcpChat("conv-coalesce-close");
      stub.calls.length = 0;
      await s.chats.model({ agent_id: agent.id, conversation_id: "conv-coalesce-close", handle: "acp:muse/default", reasoning_effort: null });
      await s.chats.model({ agent_id: agent.id, conversation_id: "conv-coalesce-close", handle: "acp:cold/default", reasoning_effort: null });
      expect(stub.calls.filter((x) => x === "defer")).toHaveLength(1);
      expect(stub.calls).toContain("closeSession:muse");

      // 7. sendHeld refuses a chat staged on a cold ACP harness (mode: null).
      await makeAcpChat("conv-held-cold");
      await s.chats.model({ agent_id: agent.id, conversation_id: "conv-held-cold", handle: "acp:cold/default", reasoning_effort: null });
      const refused = await s.chats.sendHeld(
        { agent_id: agent.id, conversation_id: "conv-held-cold", text: "ping", images: [], send_id: "h1", context: null },
        "standard",
      );
      expect(refused).toMatch(/more power/i);

      // 8. Unstarted unrestricted chat keeps unrestricted after cold ACP -> loki; started restricted refuses warm open-door-only ACP upfront; loki open(mode) pushes device event.
      const { conversationId: uFree } = await s.chats.create(agent.id, "/work", "Unrestricted unstarted");
      const uFreeChat = await store.chat(uFree, ctx);
      if (!uFreeChat) throw new Error("missing uFree");
      await s.chats.model({ agent_id: agent.id, conversation_id: uFree, handle: "acp:cold/default", reasoning_effort: null });
      await s.chats.model({ agent_id: agent.id, conversation_id: uFree, handle: s.handle, reasoning_effort: null });
      expect((await store.chatInfo(uFreeChat.id, ctx))?.mode).toBe("unrestricted");

      const cStrict = await makeAcpChat("conv-started-openonly");
      await s.chats.open(agent.id, "conv-started-openonly", "plan");
      await expect(
        s.chats.model({ agent_id: agent.id, conversation_id: "conv-started-openonly", handle: "acp:openonly/default", reasoning_effort: null }),
      ).rejects.toThrow(/no safe mode/i);
      expect((await store.chatInfo(cStrict.id, ctx))?.pending_switch).toBeUndefined();

      const { conversationId: cPush } = await s.chats.create(agent.id, "/work", "Loki push mode");
      await s.chats.open(agent.id, cPush, "strict");
      expect(s.pushed.some((p) => p.conversationId === cPush && p.events.some((e) => e.kind === "device" && e.mode === "strict"))).toBe(true);
    } finally {
      await s.cleanup();
    }
  });
});
