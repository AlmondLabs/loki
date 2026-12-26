import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, MemoryStorage } from "@earendil-works/pi-durable";
import { exportChat, importChat } from "../daemon/chat-move.ts";
import { entrySteps } from "../core/attention/pi-steps.ts";
import { foldSteps } from "../core/attention/thread.ts";
import { switchedMark } from "../core/harness.ts";
import { AgentStore } from "../daemon/kernel/index.ts";
import { Schedules } from "../daemon/schedule.ts";
import { must } from "./fixtures/must.ts";

const ctx = BACKGROUND_CONTEXT;

async function stores() {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  const open = () => AgentStore.open({ storage: new MemoryStorage() }, { models, registry }, ctx);
  return { faux, model: { provider: faux.provider.id, modelId: faux.getModel().id }, book: await open(), mini: await open() };
}

async function said(store: AgentStore, id: string): Promise<string[]> {
  const chat = must(await store.chat(id, ctx), "the chat");
  return (await store.entries(chat, ctx)).map((e) => `${e.kind}:${JSON.stringify(e.model ?? null).slice(0, 80)}`);
}

describe("a chat moving to another Mac", () => {
  test("arrives under the same id with its whole log, title, folder, labels and mode", async () => {
    const s = await stores();
    s.faux.setResponses([fauxAssistantMessage("hello Ira"), fauxAssistantMessage("noted")]);
    const chat = await s.book.createChat("conv-1", { title: "plan the week", agent: { model: s.model, cwd: "/Users/me/home" } }, ctx);
    await (await chat.submit({ type: "input", content: "hi" }, ctx)).wait(ctx);
    await (await chat.submit({ type: "input", content: "remember the gym" }, ctx)).wait(ctx);
    await s.book.updateChat("conv-1", { labels: ["health"], mode: "plan" }, ctx);
    const moved = must(await exportChat(s.book, "agent-ira", "conv-1", { schedules: [], cursors: { reflection: 3 } }, ctx), "the export");
    // react-doctor-disable-next-line react-doctor/no-json-parse-stringify-clone
    expect(await importChat(s.mini, JSON.parse(JSON.stringify(moved)) as typeof moved, ctx)).toBe(true);
    expect(await said(s.mini, "conv-1")).toEqual(await said(s.book, "conv-1"));
    const info = must(await s.mini.chatInfo(must(await s.mini.chat("conv-1", ctx), "chat").id, ctx), "info");
    expect(info).toMatchObject({ title: "plan the week", labels: ["health"], mode: "plan" });
    const settings = (await s.mini.agentSettings(must(await s.mini.chat("conv-1", ctx), "chat").id, ctx)) as { cwd?: string };
    expect(settings.cwd).toBe("/Users/me/home");
    expect(moved.cursors).toEqual({ reflection: 3 });
  });

  test("keeps its purpose line, its saved draft and its suggestions (plan 049, U1)", async () => {
    const s = await stores();
    await s.book.createChat("conv-1", { agent: { model: s.model } }, ctx);
    const draft = { text: "check the deploy", suggestion_id: "sug-2", source: { agent_id: "agent-ira", conversation_id: "conv-9" } };
    const suggestions = [
      {
        id: "sug-1",
        title: "fix upload",
        text: "the upload test is flaky",
        target: { agent_id: "agent-ira", conversation_id: "conv-5" },
        status: "rejected" as const,
        decided_by: "desktop",
        decided_at: "2026-10-29T11:00:00.000Z",
        created_at: "2026-10-29T10:00:00.000Z",
      },
    ];
    await s.book.updateChat("conv-1", { purpose: "the website", draft, suggestions }, ctx);
    const moved = must(await exportChat(s.book, "agent-ira", "conv-1", { schedules: [], cursors: {} }, ctx), "the export");
    // react-doctor-disable-next-line react-doctor/no-json-parse-stringify-clone
    expect(await importChat(s.mini, JSON.parse(JSON.stringify(moved)) as typeof moved, ctx)).toBe(true);
    const info = must(await s.mini.chatInfo(must(await s.mini.chat("conv-1", ctx), "chat").id, ctx), "info");
    expect(info).toMatchObject({ purpose: "the website", draft, suggestions });
  });

  test("an import that fails part way leaves nothing under the chat's id: the move tried again writes it whole", async () => {
    const s = await stores();
    s.faux.setResponses([fauxAssistantMessage("hello"), fauxAssistantMessage("noted")]);
    const chat = await s.book.createChat("conv-1", { agent: { model: s.model } }, ctx);
    await (await chat.submit({ type: "input", content: "hi" }, ctx)).wait(ctx);
    await (await chat.submit({ type: "input", content: "remember the gym" }, ctx)).wait(ctx);
    const moved = must(await exportChat(s.book, "agent-ira", "conv-1", { schedules: [], cursors: {} }, ctx), "the export");
    const failing = Object.create(s.mini) as AgentStore;
    failing.importEntries = () => Promise.reject(new Error("disk full"));
    await expect(importChat(failing, moved, ctx)).rejects.toThrow("disk full");
    expect(await importChat(s.mini, moved, ctx)).toBe(true);
    expect(await said(s.mini, "conv-1")).toEqual(await said(s.book, "conv-1"));
  });

  test("moved again (a move tried twice) changes nothing, and a chat that is not there exports nothing", async () => {
    const s = await stores();
    s.faux.setResponses([fauxAssistantMessage("hello")]);
    const chat = await s.book.createChat("conv-1", { agent: { model: s.model } }, ctx);
    await (await chat.submit({ type: "input", content: "hi" }, ctx)).wait(ctx);
    const moved = must(await exportChat(s.book, "agent-ira", "conv-1", { schedules: [], cursors: {} }, ctx), "the export");
    expect(await importChat(s.mini, moved, ctx)).toBe(true);
    expect(await importChat(s.mini, moved, ctx)).toBe(false);
    expect(await exportChat(s.book, "agent-ira", "conv-9", { schedules: [], cursors: {} }, ctx)).toBeNull();
  });
});

describe("a chat moved there and back", () => {
  test("comes back whole over the copy it left, keeps its placed mark, and the set-aside copy stays hidden", async () => {
    const s = await stores();
    s.faux.setResponses([fauxAssistantMessage("hello"), fauxAssistantMessage("on the mini"), fauxAssistantMessage("back")]);
    const chat = await s.book.createChat("conv-1", { agent: { model: s.model } }, ctx);
    await (await chat.submit({ type: "input", content: "hi" }, ctx)).wait(ctx);
    const there = must(await exportChat(s.book, "agent-friday", "conv-1", { schedules: [], cursors: {} }, ctx), "the export");
    expect(await importChat(s.mini, { ...there, info: { ...there.info, placed: true } }, ctx)).toBe(true);
    await s.book.updateChat("conv-1", { hidden: true }, ctx);
    const onMini = must(await s.mini.chat("conv-1", ctx), "on the mini");
    await (await onMini.submit({ type: "input", content: "more" }, ctx)).wait(ctx);
    const back = must(await exportChat(s.mini, "agent-friday", "conv-1", { schedules: [], cursors: {} }, ctx), "the export back");
    expect(back.info.placed).toBe(true);
    expect(await importChat(s.book, back, ctx)).toBe(true);
    expect(await said(s.book, "conv-1")).toEqual(await said(s.mini, "conv-1"));
    const info = must(await s.book.chatInfo(must(await s.book.chat("conv-1", ctx), "chat").id, ctx), "info");
    expect(info).toMatchObject({ hidden: false, placed: true });
    const all = await s.book.chats(ctx);
    expect(all.filter((c) => c.id.startsWith("conv-1~moved-")).map((c) => c.hidden)).toEqual([true]);
    expect(await importChat(s.book, back, ctx)).toBe(false);
  });
});

describe("a moved chat's mark", () => {
  test("the thread keeps one quiet mark where it moved, and the agent's note counts the files that stayed behind", async () => {
    const s = await stores();
    s.faux.setResponses([fauxAssistantMessage("got it")]);
    const chat = await s.book.createChat("conv-1", { agent: { model: s.model } }, ctx);
    const gone = join(tmpdir(), "loki-not-there", "plan.pdf");
    await (
      await chat.submit({ type: "input", content: `read this <attachment kind="file" local_path="${gone}" name="plan.pdf" mime_type="application/pdf"/>` }, ctx)
    ).wait(ctx);
    const moved = must(await exportChat(s.book, "agent-ira", "conv-1", { schedules: [], cursors: {} }, ctx), "the export");
    expect(await importChat(s.mini, moved, ctx, { from: "MacBook", to: "Mac mini" }, Date.parse("2026-10-19T09:00:00Z"))).toBe(true);
    const there = must(await s.mini.chat("conv-1", ctx), "chat");
    const entries = await s.mini.entries(there, ctx);
    expect(entries.at(-1)).toMatchObject({ kind: "loki.branch" });
    expect(JSON.stringify(entries.at(-1)?.data)).toContain('<loki-moved from=\\"MacBook\\" to=\\"Mac mini\\"/>');
    expect((await s.mini.chatInfo(there.id, ctx))?.moved).toEqual({ from: "MacBook", to: "Mac mini", files_left: 1 });
  });

  test("an ACP chat exports cleanly with session_id stripped to null, keeps engine/mode/metadata, and moves there and back", async () => {
    const s = await stores();
    const chat = await s.book.createChat("conv-acp", { title: "fix build", agent: { cwd: "/Users/me/repo" } }, ctx);
    await s.book.appendEntries(
      chat,
      [{ kind: "pi.user", message: { role: "user", timestamp: 1790000001000, content: [{ type: "text", text: "from macbook" }] } }],
      null,
      ctx,
    );
    await s.book.updateChat(
      "conv-acp",
      {
        mode: "acceptEdits",
        labels: ["ops"],
        purpose: "ship release",
        engine: { kind: "acp", agent: "claude-code", model: "sonnet", effort: "high", session_id: "s-local-1", cost_so_far: 1.25 },
      },
      ctx,
    );
    const moved = must(await exportChat(s.book, "agent-ira", "conv-acp", { schedules: [], cursors: { reflection: 2 } }, ctx), "the export");
    expect(moved.info.engine).toEqual({ kind: "acp", agent: "claude-code", model: "sonnet", effort: "high", session_id: null });
    expect("cost_so_far" in (moved.info.engine ?? {})).toBe(false);
    // react-doctor-disable-next-line react-doctor/no-json-parse-stringify-clone
    expect(await importChat(s.mini, JSON.parse(JSON.stringify(moved)) as typeof moved, ctx, { from: "MacBook", to: "Mac mini" })).toBe(true);

    const onMini = must(await s.mini.chat("conv-acp", ctx), "imported chat");
    const miniInfo = must(await s.mini.chatInfo(onMini.id, ctx), "info");
    expect(miniInfo).toMatchObject({
      title: "fix build",
      mode: "acceptEdits",
      labels: ["ops"],
      purpose: "ship release",
      engine: { kind: "acp", agent: "claude-code", model: "sonnet", effort: "high", session_id: null },
      moved: { from: "MacBook", to: "Mac mini", files_left: 0 },
    });
    const miniEntries = await s.mini.entries(onMini, ctx);
    expect(miniEntries.at(-1)).toMatchObject({ kind: "loki.branch" });
    expect(JSON.stringify(miniEntries.at(-1)?.data)).toContain('<loki-moved from=\\"MacBook\\" to=\\"Mac mini\\"/>');

    await s.book.updateChat("conv-acp", { hidden: true }, ctx);
    await s.mini.updateChat(
      "conv-acp",
      { placed: true, engine: { kind: "acp", agent: "claude-code", model: "sonnet", effort: "high", session_id: "s-mini-2" } },
      ctx,
    );
    const back = must(await exportChat(s.mini, "agent-ira", "conv-acp", { schedules: [], cursors: {} }, ctx), "export back");
    expect(back.info.engine).toEqual({ kind: "acp", agent: "claude-code", model: "sonnet", effort: "high", session_id: null });
    expect(await importChat(s.book, back, ctx, { from: "Mac mini", to: "MacBook" })).toBe(true);
    const bookInfo = must(await s.book.chatInfo(must(await s.book.chat("conv-acp", ctx), "book chat").id, ctx), "book info");
    expect(bookInfo).toMatchObject({
      hidden: false,
      placed: true,
      engine: { kind: "acp", agent: "claude-code", model: "sonnet", effort: "high", session_id: null },
    });
  });

  test("a chat switched back from ACP preserves its pi.reset boundary, branch divider, and switched flag across Mac move (Covers R12)", async () => {
    const s = await stores();
    const sent: unknown[][] = [];
    s.faux.setResponses([
      (c: { messages: unknown[] }) => {
        sent.push(c.messages);
        return fauxAssistantMessage("post-move answer");
      },
    ]);
    const chat = await s.book.createChat("conv-sw", { agent: { model: s.model } }, ctx);
    await s.book.appendEntries(
      chat,
      [
        { kind: "pi.user", message: { role: "user", timestamp: 1790000001000, content: [{ type: "text", text: "from ACP" }] } },
        {
          kind: "pi.assistant",
          message: {
            role: "assistant",
            timestamp: 1790000002000,
            content: [
              { type: "thinking", thinking: "unsigned acp thought" },
              { type: "toolCall", id: "acp-1", name: "Bash", arguments: { command: "ls" } },
              { type: "text", text: "acp reply" },
            ],
          },
        },
      ],
      null,
      ctx,
    );
    await chat.reset(undefined, ctx);
    await s.book.appendBranch(chat, switchedMark("Antigravity", "loki"), ctx, 1790000003000);
    await s.book.updateChat("conv-sw", { switched: true }, ctx);

    const moved = must(await exportChat(s.book, "agent-ira", "conv-sw", { schedules: [], cursors: {} }, ctx), "the export");
    expect(moved.info.switched).toBe(true);
    expect(moved.entries.some((e) => e.kind === "pi.reset")).toBe(true);
    // react-doctor-disable-next-line react-doctor/no-json-parse-stringify-clone
    expect(await importChat(s.mini, JSON.parse(JSON.stringify(moved)) as typeof moved, ctx)).toBe(true);

    const onMini = must(await s.mini.chat("conv-sw", ctx), "imported chat");
    expect((await s.mini.chatInfo(onMini.id, ctx))?.switched).toBe(true);
    const rows = foldSteps((await s.mini.entries(onMini, ctx)).flatMap((e) => entrySteps(e)));
    expect(rows.map((r) => `${r.event ?? r.role}:${r.text}`)).toContain("switched:Switched from Antigravity to loki");
    expect(rows.some((r) => r.text === "from ACP")).toBe(true);

    await (await onMini.submit({ type: "input", content: "fresh turn on mini" }, ctx)).wait(ctx);
    const modelInput = JSON.stringify(sent[0]);
    expect(modelInput).toContain("fresh turn on mini");
    expect(modelInput).not.toContain("from ACP");
    expect(modelInput).not.toContain("unsigned acp thought");
    expect(modelInput).not.toContain("acp-1");
  });
});

describe("a moved chat's schedules", () => {
  test("keep their id and when they last fired, so a slot fired on the old Mac does not fire again here", () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-adopt-"));
    try {
      const book = new Schedules(join(dir, "book.json"), () => Promise.resolve(null));
      const mini = new Schedules(join(dir, "mini.json"), () => Promise.resolve(null));
      const task = book.create({
        agent_id: "agent-ira",
        conversation_id: "conv-1",
        name: "check-in",
        description: null,
        cron: "0 9 * * *",
        timezone: "UTC",
        recurring: true,
        prompt: "how was the gym?",
      });
      const fired = { ...task, last_fired_at: "2026-10-18T09:00:00.000Z", fire_count: 3 };
      mini.adopt(fired);
      mini.adopt(fired);
      expect(mini.list()).toEqual([fired]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("come back with their chat: the copy cancelled when it moved away is replaced", () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-adopt-"));
    try {
      const book = new Schedules(join(dir, "book.json"), () => Promise.resolve(null));
      const task = book.create({
        agent_id: "agent-ira",
        conversation_id: "conv-1",
        name: "check-in",
        description: null,
        cron: "0 9 * * *",
        timezone: "UTC",
        recurring: true,
        prompt: "how was the gym?",
      });
      book.cancel("agent-ira", task.id);
      const back = { ...task, last_fired_at: "2026-10-18T09:00:00.000Z", fire_count: 3 };
      book.adopt(back);
      expect(book.list()).toEqual([back]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
