import { describe, expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { MemoryStorage } from "@earendil-works/pi-durable";
import type { ChatEvent } from "../core/attention/model.ts";
import { Approvals } from "../daemon/approvals.ts";
import { AgentStore } from "../daemon/kernel/index.ts";
import { LokiEngine } from "../daemon/loki-engine.ts";
import { ModRegistry } from "../daemon/mods/registry.ts";

const ctx = BACKGROUND_CONTEXT;

const until = async (check: () => boolean, ms = 3_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
};

describe("following a chat's events", () => {
  test("a follow that failed once is tried again by the next open, not answered with the same error until a restart", async () => {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const mods = new ModRegistry(() => {});
    const store = await AgentStore.open({ storage: new MemoryStorage() }, { models, registry: mods.registry }, ctx);
    const chat = await store.createChat("c1", { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } } }, ctx);
    let fails = 1;
    let watched = 0;
    const engine = new LokiEngine({
      approvals: new Approvals(),
      mods,
      models,
      backendDir: "",
      context: ctx,
      push: () => {},
      watch: (chatArg, ctxArg) => {
        watched++;
        if (fails-- > 0) return Promise.reject(new Error("the store is busy"));
        return chatArg.watch(ctxArg);
      },
    });
    const c = { agentId: "ada", conversationId: "c1", store, chat, engine: null };
    await expect(engine.open(c, null)).rejects.toThrow("the store is busy");
    await engine.open(c, null);
    await engine.open(c, null);
    expect(watched).toBe(2);
    await store.close(ctx);
  });

  test("commitPendingSwitch watches before appending loki.branch so live events receive the switch divider and clear pending_switch", async () => {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const mods = new ModRegistry(() => {});
    const store = await AgentStore.open({ storage: new MemoryStorage() }, { models, registry: mods.registry }, ctx);
    const chat = await store.createChat("c2", { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } } }, ctx);
    await store.appendEntries(
      chat,
      [
        { kind: "pi.user", message: { role: "user", timestamp: 1790000001000, content: [{ type: "text", text: "from acp" }] } },
        { kind: "pi.assistant", message: { role: "assistant", timestamp: 1790000002000, content: [{ type: "text", text: "acp answer" }] } },
      ],
      null,
      ctx,
    );
    await store.updateChat(
      "c2",
      {
        pending_switch: {
          from_agent: "claude-code",
          from_name: "Claude Code",
          from_engine: { kind: "acp", agent: "claude-code", model: "default", session_id: "s-old" },
          from_mode: "default",
          to_agent: null,
          to_name: "loki",
          mode_level: "standard",
          at: "2026-12-04T10:00:00.000Z",
        },
      },
      ctx,
    );
    const pushed: ChatEvent[] = [];
    const closed: string[] = [];
    const sent: unknown[][] = [];
    faux.setResponses([
      (input: { messages: unknown[] }) => {
        sent.push(input.messages);
        return fauxAssistantMessage("back on loki");
      },
    ]);
    const engine = new LokiEngine({
      approvals: new Approvals(),
      mods,
      models,
      backendDir: "",
      context: ctx,
      push: (_a, _c, events) => pushed.push(...events),
      closeAcpOrigin: (_a, _c, eng) => {
        closed.push(`${eng.agent}:${eng.session_id ?? ""}`);
        return Promise.resolve();
      },
    });
    const c = { agentId: "ada", conversationId: "c2", store, chat, engine: null };
    const before = await engine.open(c, null);
    expect(before.pending_switch).toEqual({ from: "Claude Code", to: "loki", at: "2026-12-04T10:00:00.000Z" });
    await engine.forgetChat("ada", "c2");
    const sub = await engine.submit(c, { agent_id: "ada", conversation_id: "c2", text: "continue", images: [], send_id: "s1", context: null });
    await sub.wait(ctx);
    await until(
      () =>
        pushed.some((e) => e.kind === "device" && e.pending_switch === null) &&
        pushed.some((e) => e.kind === "step" && e.step.kind === "user" && e.step.raw.includes("loki-switched")),
    );
    expect(closed).toEqual(["claude-code:s-old"]);
    expect(pushed.some((e) => e.kind === "device" && e.pending_switch === null)).toBe(true);
    expect(pushed.some((e) => e.kind === "step" && e.step.kind === "user" && e.step.raw.includes("loki-switched"))).toBe(true);
    const modelInput = JSON.stringify(sent[0]);
    expect(modelInput).toContain("This conversation switched from Claude Code to loki");
    expect(modelInput).toContain("#0 to #1");
    expect(modelInput).toContain("tools.history_read");
    expect(modelInput).not.toContain("acp answer");
    const info = await store.chatInfo(chat.id, ctx);
    expect(info?.pending_switch).toBeNull();
    expect(info?.switched).toBe(true);
    await engine.forgetChat("ada", "c2");
    await store.close(ctx);
  });

  test("LokiEngine.follow skips pushing commits once a chat switches to an ACP engine", async () => {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const mods = new ModRegistry(() => {});
    const store = await AgentStore.open({ storage: new MemoryStorage() }, { models, registry: mods.registry }, ctx);
    const chat = await store.createChat("c3", { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } } }, ctx);
    const pushed: ChatEvent[] = [];
    const engine = new LokiEngine({
      approvals: new Approvals(),
      mods,
      models,
      backendDir: "",
      context: ctx,
      push: (_a, _c, events) => pushed.push(...events),
    });
    const c = { agentId: "ada", conversationId: "c3", store, chat, engine: null };
    await engine.open(c, null);
    await store.updateChat("c3", { engine: { kind: "acp", agent: "claude", model: "default", session_id: null } }, ctx);
    await store.appendEntries(
      chat,
      [{ kind: "pi.user", message: { role: "user", timestamp: 1790000001000, content: [{ type: "text", text: "on acp" }] } }],
      null,
      ctx,
    );
    await Promise.resolve();
    expect(pushed.some((e) => e.kind === "step")).toBe(false);
    await engine.forgetChat("ada", "c3");
    await store.close(ctx);
  });
});
