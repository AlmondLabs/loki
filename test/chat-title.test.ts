import { afterEach, describe, expect, test, vi } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { defineExtension, MemoryStorage } from "@earendil-works/pi-durable";
import { MAIN_CHAT_ID } from "../core/chat-scope.ts";
import { Approvals } from "../daemon/approvals.ts";
import { DaemonChats } from "../daemon/chat-backend.ts";
import { generateChatTitle, heuristicChatTitle, pickTitleModel, sanitizeChatTitle } from "../daemon/chat-title.ts";
import { KeychainCredentials, memorySecrets } from "../daemon/credentials.ts";
import { AgentStore } from "../daemon/kernel/index.ts";
import { StoreManager } from "../daemon/kernel/stores.ts";
import { ModRegistry } from "../daemon/mods/registry.ts";
import { Providers } from "../daemon/providers.ts";

const ctx = BACKGROUND_CONTEXT;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn();
});

async function setupChats(titleChat: ConstructorParameters<typeof DaemonChats>[0]["titleChat"]) {
  const dir = mkdtempSync(join(tmpdir(), "loki-chat-title-"));
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const mods = new ModRegistry(() => {});
  mods.registry.install(defineExtension({ name: "noop" }));
  const stores = new StoreManager(
    join(dir, "stores"),
    { models, registry: mods.registry },
    ctx,
    () => {},
    () => AgentStore.open({ storage: new MemoryStorage() }, { models, registry: mods.registry }, ctx),
  );
  const chats = new DaemonChats({
    stores,
    mods,
    approvals: new Approvals(),
    providers: new Providers(models, new KeychainCredentials(memorySecrets())),
    models,
    backendDir: join(dir, "backend"),
    context: ctx,
    titleChat,
  });
  cleanups.push(async () => {
    await stores.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });
  const handle = `${faux.provider.id}/${faux.getModel().id}`;
  const agent = await chats.createAgent({ name: "Ada", description: null, persona: null, model: handle });
  return { dir, faux, chats, stores, agent };
}

async function chatTitleOf(store: AgentStore, chatId: string): Promise<string | null> {
  return (await store.chats(ctx)).find((c) => c.id === chatId)?.title ?? null;
}

const until = async (check: () => Promise<boolean> | boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out waiting");
};

describe("daemon/chat-title helpers", () => {
  test("sanitizeChatTitle strips wrappers, punctuation, extra lines, and truncates cleanly at word boundary", () => {
    expect(sanitizeChatTitle('  "Fix login redirect bug." \nMore notes')).toBe("Fix login redirect bug");
    expect(sanitizeChatTitle("## Title: `Refactor goal rollup`!")).toBe("Refactor goal rollup");
    expect(sanitizeChatTitle("   ")).toBeNull();

    const long = "Investigate intermittent sqlite lock contention during parallel background passes";
    const shortened = sanitizeChatTitle(long);
    expect(shortened).not.toBeNull();
    expect(shortened?.endsWith("…")).toBe(true);
    expect((shortened ?? "").length).toBeLessThanOrEqual(60);
    expect(shortened).toBe("Investigate intermittent sqlite lock contention during…");
  });

  test("heuristicChatTitle cleans greetings, filler, markup, code, URLs, and skips slash commands", () => {
    expect(heuristicChatTitle("Hey loki, can you please help me debug the flaky CI test? Thanks.")).toBe("Debug the flaky CI test");
    expect(heuristicChatTitle("please check https://example.com/issue/12 and ```ts\nconst x = 1;\n``` auth flow")).toBe("Check and auth flow");
    expect(heuristicChatTitle("<system-reminder>hi</system-reminder>write release notes for v2")).toBe("Write release notes for v2");
    expect(heuristicChatTitle("/compact")).toBeNull();
    expect(heuristicChatTitle("   ")).toBeNull();
  });

  test("pickTitleModel prefers fast sibling on same provider, then preferred model, then cheapest fast cross-provider", async () => {
    const models = createModels();
    models.setProvider(
      fauxProvider({
        provider: "anthropic",
        models: [
          { id: "claude-opus-4-7", cost: { input: 15, output: 15, cacheRead: 0, cacheWrite: 0 } },
          { id: "claude-haiku-4-5", cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } },
        ],
      }).provider,
    );
    models.setProvider(
      fauxProvider({
        provider: "openai",
        models: [{ id: "gpt-5", cost: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 } }],
      }).provider,
    );

    expect((await pickTitleModel(models, { provider: "anthropic", modelId: "claude-opus-4-7" }))?.id).toBe("claude-haiku-4-5");
    expect((await pickTitleModel(models, { provider: "openai", modelId: "gpt-5" }))?.id).toBe("gpt-5");
    expect((await pickTitleModel(models, { provider: "acp-claude", modelId: "sonnet" }))?.id).toBe("claude-haiku-4-5");
    expect(await pickTitleModel(createModels(), null)).toBeNull();
  });

  test("generateChatTitle uses LLM completion when available and falls back to heuristic on error, timeout, or no models", async () => {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    faux.setResponses([fauxAssistantMessage('"Fix auth token expiry."')]);

    const fromModel = await generateChatTitle(
      { text: "Can you help me fix the auth token refresh bug?", preferredModel: { provider: faux.provider.id, modelId: faux.getModel().id } },
      { models },
    );
    expect(fromModel).toBe("Fix auth token expiry");

    faux.setResponses([fauxAssistantMessage("ignored", { stopReason: "error", errorMessage: "rate limit" })]);
    const afterError = await generateChatTitle(
      { text: "Can you please refactor the sidebar layout?", preferredModel: { provider: faux.provider.id, modelId: faux.getModel().id } },
      { models },
    );
    expect(afterError).toBe("Refactor the sidebar layout");

    const afterTimeout = await generateChatTitle(
      { text: "Please explain the goal rollup logic.", preferredModel: { provider: faux.provider.id, modelId: faux.getModel().id } },
      {
        models,
        timeoutMs: 15,
        complete: (_model, _userText, signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      },
    );
    expect(afterTimeout).toBe("Explain the goal rollup logic");

    expect(await generateChatTitle({ text: "Hi, let's plan Q1 goals" }, {})).toBe("Plan Q1 goals");
    expect(await generateChatTitle({ text: "/clear" }, { models })).toBeNull();
  });
});

describe("DaemonChats auto-title integration", () => {
  test("renames untitled chats on the first real message and fires onTitleChange", async () => {
    const titleCalls: string[] = [];
    const s = await setupChats((input) => {
      titleCalls.push(input.text);
      return Promise.resolve("Debug login redirect");
    });

    const renamed: Array<{ agentId: string; conversationId: string }> = [];
    const off = s.chats.onTitleChange((agentId, conversationId) => renamed.push({ agentId, conversationId }));

    const { conversationId } = await s.chats.create(s.agent.id, null, "");
    await s.chats.open(s.agent.id, conversationId);

    s.faux.setResponses([fauxAssistantMessage("First reply"), fauxAssistantMessage("Second reply")]);
    await s.chats.send({ agent_id: s.agent.id, conversation_id: conversationId, text: "Help debug login redirect", images: [], send_id: "s1", context: null });

    const store = await s.stores.get(s.agent.id);
    await until(async () => (await chatTitleOf(store, conversationId)) === "Debug login redirect");
    expect(renamed).toEqual([{ agentId: s.agent.id, conversationId }]);

    await s.chats.send({ agent_id: s.agent.id, conversation_id: conversationId, text: "Follow up question", images: [], send_id: "s2", context: null });
    expect(titleCalls).toEqual(["Help debug login redirect"]);
    off();
  });

  test("skips pre-titled, main, and hidden chats, and waits past slash or image-only messages", async () => {
    const titleChat = vi.fn(() => Promise.resolve("Generated title"));
    const s = await setupChats(titleChat);

    const titled = (await s.chats.create(s.agent.id, null, "[Goal] · Ship v1")).conversationId;
    const hidden = (await s.chats.create(s.agent.id, null, null)).conversationId;
    await s.chats.update({ agent_id: s.agent.id, conversation_id: hidden, title: undefined, archived: undefined, hidden: true, labels: undefined });
    const untitled = (await s.chats.create(s.agent.id, null, null)).conversationId;

    await s.chats.open(s.agent.id, titled);
    await s.chats.open(s.agent.id, MAIN_CHAT_ID);
    await s.chats.open(s.agent.id, hidden);
    await s.chats.open(s.agent.id, untitled);

    s.faux.setResponses([
      fauxAssistantMessage("r1"),
      fauxAssistantMessage("r2"),
      fauxAssistantMessage("r3"),
      fauxAssistantMessage("r4"),
      fauxAssistantMessage("r5"),
    ]);

    await s.chats.send({ agent_id: s.agent.id, conversation_id: titled, text: "Hello", images: [], send_id: "t1", context: null });
    await s.chats.send({ agent_id: s.agent.id, conversation_id: MAIN_CHAT_ID, text: "Hello main", images: [], send_id: "m1", context: null });
    await s.chats.send({ agent_id: s.agent.id, conversation_id: hidden, text: "Hello hidden", images: [], send_id: "h1", context: null });
    await s.chats.send({ agent_id: s.agent.id, conversation_id: untitled, text: "/compact", images: [], send_id: "u1", context: null });
    await s.chats.send({ agent_id: s.agent.id, conversation_id: untitled, text: "   ", images: [], send_id: "u2", context: null });
    expect(titleChat).not.toHaveBeenCalled();

    await s.chats.send({ agent_id: s.agent.id, conversation_id: untitled, text: "Name me from this", images: [], send_id: "u3", context: null });
    const store = await s.stores.get(s.agent.id);
    await until(async () => (await chatTitleOf(store, untitled)) === "Generated title");
    expect(titleChat).toHaveBeenCalledTimes(1);
    expect(await chatTitleOf(store, titled)).toBe("[Goal] · Ship v1");
    expect(await chatTitleOf(store, MAIN_CHAT_ID)).toBeNull();
    expect(await chatTitleOf(store, hidden)).toBeNull();
  });

  test("preserves manual rename if the user sets a title while auto-title is in flight", async () => {
    const releaseHolder: { fn: ((value: string | null) => void) | null } = { fn: null };
    const s = await setupChats(
      () =>
        new Promise<string | null>((resolve) => {
          releaseHolder.fn = resolve;
        }),
    );
    const renamed: Array<{ agentId: string; conversationId: string }> = [];
    s.chats.onTitleChange((agentId, conversationId) => renamed.push({ agentId, conversationId }));

    const { conversationId } = await s.chats.create(s.agent.id, null, null);
    await s.chats.open(s.agent.id, conversationId);
    s.faux.setResponses([fauxAssistantMessage("Reply")]);

    const store = await s.stores.get(s.agent.id);
    const chatInfoSpy = vi.spyOn(store, "chatInfo");

    await s.chats.send({ agent_id: s.agent.id, conversation_id: conversationId, text: "Initial message", images: [], send_id: "s1", context: null });
    await until(() => releaseHolder.fn !== null);

    await s.chats.update({
      agent_id: s.agent.id,
      conversation_id: conversationId,
      title: "My custom name",
      archived: undefined,
      hidden: undefined,
      labels: undefined,
    });
    const callsBefore = chatInfoSpy.mock.calls.length;
    releaseHolder.fn?.("Auto name");
    await until(() => chatInfoSpy.mock.calls.length > callsBefore);

    expect(await chatTitleOf(store, conversationId)).toBe("My custom name");
    expect(renamed).toEqual([]);
  });
});
