import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, MemoryStorage, type PromptInput } from "@earendil-works/pi-durable";
import type { TranscriptRow } from "../core/attention/transcript.ts";
import { ChatProjection } from "../daemon/chats.ts";
import { historyExtension, historyTools, readRows, searchRows } from "../daemon/history-tools.ts";
import { AgentStore, type ImportedEntry } from "../daemon/kernel/index.ts";
import { sampleEntries } from "./fixtures/entries.ts";
import { must } from "./fixtures/must.ts";

const ctx = BACKGROUND_CONTEXT;

async function agentWith(chats: ChatProjection, agentId: string, chatId: string, entries = sampleEntries()) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const store = await AgentStore.open({ storage: new MemoryStorage() }, { models, registry: createRegistry() }, ctx);
  await store.setAgent({ id: agentId, name: agentId }, ctx);
  const chat = await store.createChat(chatId, { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } } }, ctx);
  await store.importEntries(chat, entries, ctx);
  await chats.attach(agentId, store);
  return { store, chat };
}

async function callRaw(
  chats: ChatProjection,
  name: string,
  args: Record<string, unknown>,
  store: AgentStore,
  conversationId: Parameters<typeof store.harness.conversation>[0],
  chatImagesDir?: string,
) {
  const tool = must(
    historyTools(chats, chatImagesDir).find((t) => t.name === name),
    name,
  );
  return tool.run(args, { read: store.harness, conversationId, callId: "call", signal: new AbortController().signal, output: () => {} }, ctx);
}

async function call(
  chats: ChatProjection,
  name: string,
  args: Record<string, unknown>,
  store: AgentStore,
  conversationId: Parameters<typeof store.harness.conversation>[0],
) {
  const result = await callRaw(chats, name, args, store, conversationId);
  return result.output?.map((o) => o.text).join("") ?? "";
}

const row = (role: TranscriptRow["role"], text: string): TranscriptRow => ({ role, text });

describe("history_search and history_read", () => {
  test("find a turn from before the compaction by its row in the thread, and read it back", async () => {
    const chats = new ChatProjection(ctx, () => null);
    const { store, chat } = await agentWith(chats, "agent-a", "c");
    try {
      const thread = chats.thread("c", "agent-a");
      const asked = thread.findIndex((r) => r.role === "user" && r.text.includes("readme"));
      expect(asked).toBeGreaterThanOrEqual(0);
      const foundRaw = await callRaw(chats, "history_search", { query: "README" }, store, chat.id);
      const found = foundRaw.output?.map((o) => o.text).join("") ?? "";
      expect(found).toContain(`#${asked} person`);
      expect(found).toContain("What is in the readme?");
      expect(foundRaw.structuredOutput).toMatchObject({ conversation_id: "c", query: "README", total: 4 });
      const readRaw = await callRaw(chats, "history_read", { from: asked, to: asked }, store, chat.id);
      const read = readRaw.output?.map((o) => o.text).join("") ?? "";
      expect(read.startsWith(`#${asked} person`)).toBe(true);
      expect(read).toContain("What is in the readme?");
      expect(readRaw.structuredOutput).toMatchObject({ conversation_id: "c", from: asked, to: asked });
    } finally {
      await store.close(ctx);
    }
  });

  test("conversation_id reads another chat of the same agent but never another agent's chat", async () => {
    const chats = new ChatProjection(ctx, () => null);
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const store = await AgentStore.open({ storage: new MemoryStorage() }, { models, registry: createRegistry() }, ctx);
    await store.setAgent({ id: "agent-a", name: "agent-a" }, ctx);
    const first = await store.createChat("c1", { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } } }, ctx);
    const second = await store.createChat("c2", { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } } }, ctx);
    await store.importEntries(second, sampleEntries(), ctx);
    await chats.attach("agent-a", store);
    const b = await agentWith(chats, "agent-b", "secret-chat", [
      {
        sourceId: "s1",
        line: 1,
        kind: "pi.user",
        model: [{ role: "user", timestamp: 1790848801000, content: [{ type: "text", text: "agent-b secret" }] }],
      },
    ]);
    try {
      expect(await call(chats, "history_search", { query: "README", conversation_id: "c2" }, store, first.id)).toContain("What is in the readme?");
      expect(await call(chats, "history_search", { query: "secret", conversation_id: "secret-chat" }, store, first.id)).toContain(
        "No row of this conversation",
      );
    } finally {
      await store.close(ctx);
      await b.store.close(ctx);
    }
  });

  test("read only the calling agent's chat, though another agent has a chat of the same id", async () => {
    const chats = new ChatProjection(ctx, () => null);
    const a = await agentWith(chats, "agent-a", "c");
    const b = await agentWith(chats, "agent-b", "c", [
      {
        sourceId: "s1",
        line: 1,
        kind: "pi.user",
        model: [{ role: "user", timestamp: 1790848801000, content: [{ type: "text", text: "the other agent's secret" }] }],
      },
    ]);
    try {
      expect(await call(chats, "history_search", { query: "secret" }, a.store, a.chat.id)).toContain("No row of this conversation");
      expect(await call(chats, "history_search", { query: "secret" }, b.store, b.chat.id)).toContain("#0 person");
    } finally {
      await a.store.close(ctx);
      await b.store.close(ctx);
    }
  });

  test("words match across a line break and in any case", () => {
    const rows = [row("user", "the Deploy\n  failed again"), row("assistant", "deploy worked")];
    expect(searchRows(rows, "deploy   FAILED")).toBe('1 row contains "deploy   FAILED":\n#0 person: the Deploy failed again');
  });

  test("a search shows the newest 10 hits and says how many there were", () => {
    const rows = Array.from({ length: 15 }, (_, n) => row(n % 2 ? "assistant" : "user", `step ${n} of the deploy`));
    const found = searchRows(rows, "deploy");
    expect(found.split("\n")[0]).toContain("15 rows contain");
    expect(found.split("\n")[0]).toContain("newest 10");
    expect(
      found
        .split("\n")
        .slice(1)
        .map((l) => /^#(\d+)/.exec(l)?.[1]),
    ).toEqual(["14", "13", "12", "11", "10", "9", "8", "7", "6", "5"]);
    expect(() => searchRows(rows, "  ")).toThrow("needs words");
  });

  test("a tool row is found by its input and output, and named by its tool", () => {
    const rows: TranscriptRow[] = [{ role: "tool", text: "ran a command", tool: { name: "bash", input: "npm test", output: "3 failed" } }];
    expect(searchRows(rows, "3 failed")).toContain("#0 tool bash");
    expect(readRows(rows, 0)).toBe("#0 tool bash: input: npm test\noutput: 3 failed");
  });

  test("an event row preserves its summary in history_read and history_search", () => {
    const rows: TranscriptRow[] = [
      { role: "event", text: "Switched from loki to Custom ACP", summary: "Earlier turns are not searchable by this harness", event: "switched" },
    ];
    expect(readRows(rows, 0)).toBe("#0 event: Switched from loki to Custom ACP (Earlier turns are not searchable by this harness)");
    expect(searchRows(rows, "not searchable")).toContain("Custom ACP");
  });

  test("a long read stops and says where to go on; a read past the end says which rows there are", () => {
    const rows = Array.from({ length: 5 }, (_, n) => row("assistant", `${n}`.repeat(3000)));
    const read = readRows(rows, 0);
    expect(read).toContain("[stopped before #2; read on with history_read from 2]");
    expect(read).not.toContain("#2 you");
    expect(readRows(rows, 9)).toBe("Nothing at #9: this conversation's rows are #0 to #4.");
    expect(readRows([], 0)).toBe("This conversation has no rows yet.");
  });

  test("user images (named and unnamed), tool-result images, and attached files surface in search and read", () => {
    const dir = join("tmp", "chat-images");
    const rows: TranscriptRow[] = [
      {
        role: "user",
        text: "look at this",
        at: "2026-12-10T10:00:00.000Z",
        images: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.jpg"],
        image_names: ["Screenshot 2026-12-10.png", ""],
        files: [{ path: join("tmp", "uploads", "report.pdf"), name: "report.pdf", size: 42, mime: "application/pdf" }],
      },
      {
        role: "tool",
        text: "read · chart.png",
        at: "2026-12-10T10:05:00.000Z",
        tool: { name: "read", input: "chart.png", output: "loaded", images: ["cccccccccccccccccccccccccccccccc.png"] },
      },
      { role: "assistant", text: "looks good", at: "2026-12-10T10:06:00.000Z" },
    ];
    const read = readRows(rows, 0, 1, { chatImagesDir: dir });
    expect(read).toContain(`[image: Screenshot 2026-12-10.png (${join(dir, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png")})]`);
    expect(read).toContain(`[image: ${join(dir, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.jpg")}]`);
    expect(read).toContain(`[file: report.pdf (${join("tmp", "uploads", "report.pdf")})]`);
    expect(read).toContain(`[image: ${join(dir, "cccccccccccccccccccccccccccccccc.png")}]`);
    expect(searchRows(rows, "screenshot", { chatImagesDir: dir })).toContain("#0 person");
    expect(searchRows(rows, "report.pdf", { chatImagesDir: dir })).toContain("#0 person");
    expect(searchRows(rows, "", { hasImages: true, chatImagesDir: dir })).toContain("2 matching rows");
    expect(searchRows(rows, "", { hasFiles: true, chatImagesDir: dir })).toContain("1 matching row");
  });

  test("event detail, command, subagent_chat, and full failed tool output are searchable and readable", () => {
    const rows: TranscriptRow[] = [
      {
        role: "event",
        text: "subagent kestrel completed",
        summary: "Audit finished",
        command: "npm run audit --all",
        subagent_chat: "c1~subagent~kestrel",
        detail: "Found race condition in cache refresh.",
      },
      {
        role: "tool",
        text: "bash · npm test",
        tool: { name: "bash", input: "npm test", failed: true, error: "exit code 1", output: "FAIL test/auth.test.ts\nExpected 200 got 500\nexit code 1" },
      },
    ];
    expect(searchRows(rows, "race condition")).toContain("#0 event");
    expect(searchRows(rows, "c1~subagent~kestrel")).toContain("#0 event");
    expect(searchRows(rows, "audit --all")).toContain("#0 event");
    expect(searchRows(rows, "Expected 200 got 500")).toContain("#1 tool bash");
    expect(readRows(rows, 1)).toContain("failed: exit code 1\noutput: FAIL test/auth.test.ts\nExpected 200 got 500\nexit code 1");
  });

  test("supports multi-word AND matching, quoted phrases, role, date bounds, and offset pagination", () => {
    const rows: TranscriptRow[] = [
      { role: "user", text: "deploy the green screenshot now", at: "2026-12-01T12:00:00.000Z" },
      { role: "assistant", text: "screenshot of the blue deploy", at: "2026-12-05T12:00:00.000Z" },
      { role: "assistant", text: "deploy screenshot ready", at: "2026-12-10T12:00:00.000Z" },
      { role: "tool", text: "bash", tool: { name: "bash", output: "deploy ok" }, at: "2026-12-11T12:00:00.000Z" },
    ];
    expect(searchRows(rows, "deploy screenshot")).toContain("3 rows contain");
    expect(searchRows(rows, '"deploy screenshot"')).toContain("1 row contains");
    expect(searchRows(rows, "deploy", { role: "assistant" })).toContain("2 rows contain");
    expect(searchRows(rows, "deploy", { afterMs: Date.parse("2026-12-05T00:00:00.000Z"), beforeMs: Date.parse("2026-12-10T23:59:59.999Z") })).toContain(
      "2 rows contain",
    );
    const page2 = searchRows(rows, "deploy", { limit: 2, offset: 2 });
    expect(page2).toContain("4 matching rows (showing 3–4, offset 2):");
    expect(page2).toContain("#1 you");
    expect(page2).toContain("#0 person");
  });

  test("history_read with full: true reads uncapped tool output from SQLite and paginates with char_offset", async () => {
    const longOutput = `${"A".repeat(4500)}TAIL_MARKER_${"B".repeat(2000)}`;
    const entries: ImportedEntry[] = [
      {
        sourceId: "s1",
        line: 1,
        kind: "pi.assistant",
        model: [{ role: "assistant", timestamp: 1790848801000, content: [{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "dump" } }] }],
      },
      {
        sourceId: "s2",
        line: 2,
        kind: "pi.tool-result",
        model: [{ role: "toolResult", toolCallId: "t1", toolName: "bash", timestamp: 1790848802000, content: [{ type: "text", text: longOutput }] }],
      },
    ];
    const chats = new ChatProjection(ctx, () => null);
    const { store, chat } = await agentWith(chats, "agent-a", "c", entries);
    try {
      const capped = await callRaw(chats, "history_read", { from: 0, to: 0 }, store, chat.id);
      expect(capped.output?.map((o) => o.text).join("") ?? "").not.toContain("TAIL_MARKER_");
      const full = await callRaw(chats, "history_read", { from: 0, to: 0, full: true }, store, chat.id);
      expect(full.output?.map((o) => o.text).join("") ?? "").toContain("TAIL_MARKER_");

      const giant = [row("assistant", `${"X".repeat(9000)}END_MARKER`)];
      const part1 = readRows(giant, 0, 0, { charOffset: 0 });
      expect(part1).toContain("cut at char 8000");
      expect(part1).not.toContain("END_MARKER");
      const part2 = readRows(giant, 0, 0, { charOffset: 8000 });
      expect(part2).toContain("END_MARKER");
    } finally {
      await store.close(ctx);
    }
  });

  test("all_chats searches open and archived non-hidden chats of the calling agent and rejects invalid combinations", async () => {
    const chats = new ChatProjection(ctx, () => null);
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const store = await AgentStore.open({ storage: new MemoryStorage() }, { models, registry: createRegistry() }, ctx);
    await store.setAgent({ id: "agent-a", name: "agent-a" }, ctx);
    const c1 = await store.createChat("c1", { title: "Open chat", agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } } }, ctx);
    const c2 = await store.createChat("c2", { title: "Old chat", agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } } }, ctx);
    await store.updateChat("c2", { archived: true }, ctx);
    const hidden = await store.createChat(
      "reflection-agent-a",
      { hidden: true, agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } } },
      ctx,
    );
    await store.importEntries(
      c1,
      [
        {
          sourceId: "u1",
          line: 1,
          kind: "pi.user",
          model: [{ role: "user", timestamp: Date.parse("2026-12-10T00:00:00.000Z"), content: [{ type: "text", text: "needle open" }] }],
        },
      ],
      ctx,
    );
    await store.importEntries(
      c2,
      [
        {
          sourceId: "u2",
          line: 1,
          kind: "pi.user",
          model: [{ role: "user", timestamp: Date.parse("2026-12-08T00:00:00.000Z"), content: [{ type: "text", text: "needle archived" }] }],
        },
      ],
      ctx,
    );
    await store.importEntries(
      hidden,
      [
        {
          sourceId: "u3",
          line: 1,
          kind: "pi.user",
          model: [{ role: "user", timestamp: Date.parse("2026-12-12T00:00:00.000Z"), content: [{ type: "text", text: "needle hidden" }] }],
        },
      ],
      ctx,
    );
    await chats.attach("agent-a", store);
    const other = await agentWith(chats, "agent-b", "b1", [
      {
        sourceId: "b1",
        line: 1,
        kind: "pi.user",
        model: [{ role: "user", timestamp: Date.parse("2026-12-15T00:00:00.000Z"), content: [{ type: "text", text: "needle other agent" }] }],
      },
    ]);
    try {
      const res = await callRaw(chats, "history_search", { query: "needle", all_chats: true }, store, c1.id);
      const text = res.output?.map((o) => o.text).join("") ?? "";
      expect(text).toContain('c1 "Open chat"');
      expect(text).toContain('c2 "Old chat" (archived)');
      expect(text).not.toContain("hidden");
      expect(text).not.toContain("other agent");
      expect(res.structuredOutput).toMatchObject({ all_chats: true, total: 2, offset: 0, has_more: false });

      const afterRes = await callRaw(chats, "history_search", { query: "needle", all_chats: true, after: "2026-12-09" }, store, c1.id);
      expect(afterRes.structuredOutput).toMatchObject({ total: 1 });

      await expect(callRaw(chats, "history_search", { query: "needle", all_chats: true, conversation_id: "c2" }, store, c1.id)).rejects.toThrow("not both");
      await expect(callRaw(chats, "history_search", {}, store, c1.id)).rejects.toThrow("needs words");
      await expect(callRaw(chats, "history_search", { after: "not-a-date" }, store, c1.id)).rejects.toThrow("invalid after date");
    } finally {
      await store.close(ctx);
      await other.store.close(ctx);
    }
  });
});

describe("the history section", () => {
  async function render(chats: ChatProjection, store: AgentStore, conversationId: PromptInput["conversationId"], tools: string[]) {
    const section = must(historyExtension(chats).sections?.[0], "the history section");
    const input = { conversationId, read: store.harness, agent: { tools: tools.map((name) => ({ name })) }, env: undefined, shown: {} };
    return section.render(input as unknown as PromptInput, ctx);
  }

  test("shows once the chat has been compacted, and only where scripts, which call the history tools, are offered (plan 099)", async () => {
    const chats = new ChatProjection(ctx, () => null);
    const compacted = await agentWith(chats, "agent-a", "c");
    const whole = await agentWith(
      chats,
      "agent-b",
      "c",
      sampleEntries().filter((e) => e.kind !== "pi.compaction"),
    );
    try {
      expect(await render(chats, compacted.store, compacted.chat.id, ["codemode"])).toContain("history_search");
      expect(await render(chats, compacted.store, compacted.chat.id, ["memory_read"])).toBeUndefined();
      expect(await render(chats, whole.store, whole.chat.id, ["codemode"])).toBeUndefined();
    } finally {
      await compacted.store.close(ctx);
      await whole.store.close(ctx);
    }
  });

  test("shows with non-summary wording when switched is true without compaction, while compactedSince stays false (Covers AE3)", async () => {
    const chats = new ChatProjection(ctx, () => null);
    const switched = await agentWith(
      chats,
      "agent-s",
      "c",
      sampleEntries().filter((e) => e.kind !== "pi.compaction"),
    );
    try {
      await switched.store.updateChat("c", { switched: true }, ctx);
      expect(chats.compactedSince("c", "agent-s", 0)).toBe(false);
      const text = await render(chats, switched.store, switched.chat.id, ["codemode"]);
      expect(text).toContain("outside your active context");
      expect(text).toContain("history_search");
      expect(text).toContain("history_read");
      expect(text).not.toContain("summarized");
    } finally {
      await switched.store.close(ctx);
    }
  });

  test("shows after /clear (pi.reset) only when prior rows exist", async () => {
    const chats = new ChatProjection(ctx, () => null);
    const withPrior = await agentWith(chats, "agent-r1", "c", [
      { sourceId: "u1", line: 1, kind: "pi.user", model: [{ role: "user", timestamp: 1790848801000, content: [{ type: "text", text: "before clear" }] }] },
      { sourceId: "r1", line: 2, kind: "pi.reset" },
    ]);
    const emptyReset = await agentWith(chats, "agent-r2", "c", [{ sourceId: "r1", line: 1, kind: "pi.reset" }]);
    try {
      expect(chats.hasReset("c", "agent-r1")).toBe(true);
      expect(chats.hasReset("c", "agent-r2")).toBe(false);
      const shown = await render(chats, withPrior.store, withPrior.chat.id, ["codemode"]);
      expect(shown).toContain("outside your active context");
      expect(shown).toContain("history_search");
      expect(await render(chats, emptyReset.store, emptyReset.chat.id, ["codemode"])).toBeUndefined();
    } finally {
      await withPrior.store.close(ctx);
      await emptyReset.store.close(ctx);
    }
  });

  test("ownsChatImage hydrates lazily and isolates user and tool-result images per agent", async () => {
    const userHash = "11111111111111111111111111111111.png";
    const toolHash = "22222222222222222222222222222222.png";
    const unknownHash = "33333333333333333333333333333333.png";
    const nameImage = (img: { data: string; mimeType: string }) => (img.data === "user-img" ? userHash : img.data === "tool-img" ? toolHash : null);
    const chats = new ChatProjection(ctx, () => null, nameImage);
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const store = await AgentStore.open({ storage: new MemoryStorage() }, { models, registry: createRegistry() }, ctx);
    await store.setAgent({ id: "agent-a", name: "agent-a" }, ctx);
    const chat = await store.createChat("c", { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } } }, ctx);
    const filler: ImportedEntry[] = Array.from({ length: 25 }, (_, i) => ({
      sourceId: `f-${i}`,
      line: i + 3,
      kind: "pi.user",
      model: [{ role: "user", timestamp: 1790848803000 + i * 1000, content: [{ type: "text", text: `turn ${i}` }] }],
    }));
    await store.importEntries(
      chat,
      [
        {
          sourceId: "u-img",
          line: 1,
          kind: "pi.user",
          model: [
            {
              role: "user",
              timestamp: 1790848801000,
              content: [{ type: "image", data: "user-img", mimeType: "image/png" }],
            },
          ],
        },
        {
          sourceId: "t-img",
          line: 2,
          kind: "pi.tool-result",
          model: [
            {
              role: "toolResult",
              toolCallId: "call-img",
              toolName: "read",
              timestamp: 1790848802000,
              content: [{ type: "image", data: "tool-img", mimeType: "image/png" }],
            },
          ],
        },
        ...filler,
      ],
      ctx,
    );
    await chats.attach("agent-a", store, { eagerEntries: false });
    try {
      expect(await chats.ownsChatImage("agent-a", userHash)).toBe(true);
      expect(await chats.ownsChatImage("agent-a", toolHash)).toBe(true);
      expect(await chats.ownsChatImage("agent-b", userHash)).toBe(false);
      expect(await chats.ownsChatImage("agent-a", unknownHash)).toBe(false);
    } finally {
      await store.close(ctx);
    }
  });
});
