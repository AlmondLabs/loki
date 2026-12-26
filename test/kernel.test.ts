import { describe, expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, MemoryStorage } from "@earendil-works/pi-durable";
import { AgentStore } from "../daemon/kernel/index.ts";
import { switchedMark } from "../core/harness.ts";
import { entrySteps } from "../core/attention/pi-steps.ts";
import { foldSteps } from "../core/attention/thread.ts";
import { branchEntries, sampleEntries } from "./fixtures/entries.ts";

const ctx = BACKGROUND_CONTEXT;

async function fauxStore() {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const sent: unknown[][] = [];
  const reply = (text: string) => (context: { messages: unknown[] }) => {
    sent.push(context.messages);
    return fauxAssistantMessage(text);
  };
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  const store = await AgentStore.open({ storage: new MemoryStorage() }, { models, registry: createRegistry() }, ctx);
  return { store, faux, sent, reply, model };
}

describe("agent store", () => {
  test("a chat is found again by loki's id, and listed with its info", async () => {
    const { store, model } = await fauxStore();
    try {
      await store.createChat("local-conv-1", { title: "Plans", agent: { model }, createdAt: "2026-10-01T00:00:00.000Z" }, ctx);
      await store.createChat("default", { agent: { model } }, ctx);
      expect(await store.chat("local-conv-1", ctx)).toBeDefined();
      expect(await store.chat("missing", ctx)).toBeUndefined();
      const listed = await store.chats(ctx);
      expect(listed.map((c) => c.id).sort()).toEqual(["default", "local-conv-1"]);
      expect(listed.find((c) => c.id === "local-conv-1")).toMatchObject({ title: "Plans", archived: false, createdAt: "2026-10-01T00:00:00.000Z" });
      await expect(store.createChat("local-conv-1", {}, ctx)).rejects.toThrow("already exists");
    } finally {
      await store.close(ctx);
    }
  });

  test("entries written into a chat read back as the same rows, and it continues with its history sent to the model", async () => {
    const { store, faux, sent, reply, model } = await fauxStore();
    try {
      const chat = await store.createChat("local-conv-test", { agent: { model } }, ctx);
      const converted = sampleEntries();
      const lines = await store.importEntries(chat, converted, ctx);
      expect([...lines.keys()]).toEqual([1, 2, 3, 4, 5, 6]);

      const imported = await store.entries(chat, ctx);
      expect(foldSteps(imported.flatMap((e) => entrySteps(e)))).toEqual(foldSteps(converted.flatMap((e) => entrySteps(e))));

      faux.setResponses([reply("You are welcome.")]);
      const submission = await chat.submit({ type: "input", content: "One more thing", requestId: "r1" }, ctx);
      const settled = await submission.wait(ctx);
      expect(settled.status).toBe("done");

      const request = JSON.stringify(sent[0]);
      expect(request).toContain("Asked about the readme.");
      expect(request).toContain("It is the loki readme.");
      expect(request).toContain("One more thing");
      expect(request).not.toContain("What is in the readme?");

      const after = foldSteps((await store.entries(chat, ctx)).flatMap((e) => entrySteps(e)));
      expect(after.at(-1)).toMatchObject({ role: "assistant", text: "You are welcome." });
    } finally {
      await store.close(ctx);
    }
  });

  test("a branch entry (a reply the person saw, the model never did) shows in the thread and is never sent to the model", async () => {
    const { store, faux, sent, reply, model } = await fauxStore();
    try {
      const chat = await store.createChat("b", { agent: { model } }, ctx);
      await store.importEntries(chat, branchEntries(), ctx);
      const rows = foldSteps((await store.entries(chat, ctx)).flatMap((e) => entrySteps(e))).map((r) => r.text);
      expect(rows).toEqual(["first try", "abandoned answer", "kept answer"]);
      faux.setResponses([reply("ok")]);
      await (await chat.submit({ type: "input", content: "next" }, ctx)).wait(ctx);
      const request = JSON.stringify(sent[0]);
      expect(request).toContain("kept answer");
      expect(request).not.toContain("abandoned answer");
    } finally {
      await store.close(ctx);
    }
  });

  test("the same request id sent twice makes one message", async () => {
    const { store, faux, reply, model } = await fauxStore();
    try {
      const chat = await store.createChat("c", { agent: { model } }, ctx);
      faux.setResponses([reply("hi")]);
      const first = await chat.submit({ type: "input", content: "hello", requestId: "same" }, ctx);
      const again = await chat.submit({ type: "input", content: "hello", requestId: "same" }, ctx);
      expect(again.id).toBe(first.id);
      await first.wait(ctx);
      const users = (await store.entries(chat, ctx)).filter((e) => e.kind === "pi.user");
      expect(users).toHaveLength(1);
    } finally {
      await store.close(ctx);
    }
  });

  test("entries after the newest one read only what came since, also after a reset (plan 047)", async () => {
    const { store, faux, reply, model } = await fauxStore();
    try {
      const chat = await store.createChat("p", { agent: { model } }, ctx);
      expect(await store.newestEntryId(chat, ctx)).toBeUndefined();
      faux.setResponses([reply("first answer"), reply("second answer")]);
      await (await chat.submit({ type: "input", content: "one", requestId: "1" }, ctx)).wait(ctx);
      await chat.reset(undefined, ctx);
      const before = await store.newestEntryId(chat, ctx);
      await (await chat.submit({ type: "input", content: "two", requestId: "2" }, ctx)).wait(ctx);
      const added: string[] = [];
      await store.eachEntry(chat, ctx, (e) => added.push(...entrySteps(e).flatMap((s) => ("text" in s && s.text ? [s.text] : []))), before);
      expect(added).toEqual(["second answer"]);
      expect((await store.entries(chat, ctx)).length).toBeGreaterThan(added.length);
    } finally {
      await store.close(ctx);
    }
  });

  test("a message sent while a run fails is answered next, without another message (plan 039)", async () => {
    const { store, faux, reply, model } = await fauxStore();
    try {
      const chat = await store.createChat("c", { agent: { model } }, ctx);
      let started!: () => void;
      const asked = new Promise<void>((r) => (started = r));
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      faux.setResponses([
        async () => {
          started();
          await held;
          return fauxAssistantMessage("", { stopReason: "error", errorMessage: "the model refused this request" });
        },
        reply("answered"),
      ]);
      const first = await chat.submit({ type: "input", content: "first" }, ctx);
      await asked;
      const second = await chat.submit({ type: "input", content: "second" }, ctx);
      release();
      expect((await first.wait(ctx)).status).not.toBe("done");
      expect((await second.wait(ctx)).status).toBe("done");
      const rows = foldSteps((await store.entries(chat, ctx)).flatMap((e) => entrySteps(e))).map((r) => r.text);
      expect(rows.slice(-2)).toEqual(["second", "answered"]);
    } finally {
      await store.close(ctx);
    }
  });

  test("two agents' stores run chats at the same time without crossing", async () => {
    const a = await fauxStore();
    const b = await fauxStore();
    try {
      const chatA = await a.store.createChat("x", { agent: { model: a.model } }, ctx);
      const chatB = await b.store.createChat("x", { agent: { model: b.model } }, ctx);
      a.faux.setResponses([a.reply("answer A")]);
      b.faux.setResponses([b.reply("answer B")]);
      const [sa, sb] = await Promise.all([
        chatA.submit({ type: "input", content: "question A" }, ctx),
        chatB.submit({ type: "input", content: "question B" }, ctx),
      ]);
      await Promise.all([sa.wait(ctx), sb.wait(ctx)]);
      const rowsA = foldSteps((await a.store.entries(chatA, ctx)).flatMap((e) => entrySteps(e))).map((r) => r.text);
      const rowsB = foldSteps((await b.store.entries(chatB, ctx)).flatMap((e) => entrySteps(e))).map((r) => r.text);
      expect(rowsA).toEqual(["question A", "answer A"]);
      expect(rowsB).toEqual(["question B", "answer B"]);
    } finally {
      await a.store.close(ctx);
      await b.store.close(ctx);
    }
  });

  test("appendBranch writes a UI-only divider visible in the thread without sending it to the model, and chat.reset keeps all prior entries readable", async () => {
    const { store, faux, sent, reply, model } = await fauxStore();
    try {
      const chat = await store.createChat("sw", { agent: { model }, mode: "strict" }, ctx);
      faux.setResponses([reply("first"), reply("second")]);
      await (await chat.submit({ type: "input", content: "before reset" }, ctx)).wait(ctx);
      await chat.reset(undefined, ctx);
      await store.appendBranch(chat, switchedMark("Claude Code", "loki"), ctx, Date.parse("2026-12-04T10:00:00Z"));
      await store.updateChat("sw", { mode: null, switched: true }, ctx);
      const info = await store.chatInfo(chat.id, ctx);
      expect(info?.mode).toBeUndefined();
      expect(info?.switched).toBe(true);

      await (await chat.submit({ type: "input", content: "after reset" }, ctx)).wait(ctx);
      const secondRequest = JSON.stringify(sent[1]);
      expect(secondRequest).toContain("after reset");
      expect(secondRequest).not.toContain("before reset");
      expect(secondRequest).not.toContain("loki-switched");

      const rows = foldSteps((await store.entries(chat, ctx)).flatMap((e) => entrySteps(e)));
      expect(rows.map((r) => `${r.event ?? r.role}:${r.text}`)).toEqual([
        "user:before reset",
        "assistant:first",
        "switched:Switched from Claude Code to loki",
        "user:after reset",
        "assistant:second",
      ]);
    } finally {
      await store.close(ctx);
    }
  });
});
