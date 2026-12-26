import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, MemoryStorage } from "@earendil-works/pi-durable";
import { AgentStore } from "../daemon/kernel/index.ts";
import { StoreManager } from "../daemon/kernel/stores.ts";
import { ChatProjection } from "../daemon/chats.ts";
import { memoryExtension, memoryRoot, sharedMemoryRoot } from "../daemon/memory.ts";
import { policiesExtension, PolicyTracker } from "../daemon/policies.ts";
import { PoliciesStore } from "../daemon/policies-store.ts";
import { FRICTION_LEDGER_FILE } from "../daemon/friction-signals.ts";
import { PassRunner, passToolsExtension, type PassSummary } from "../daemon/passes.ts";
import { PassState } from "../daemon/passes-state.ts";
import { reflectionJob } from "../daemon/reflection.ts";
import { createAgent } from "../daemon/store/agents.ts";

const ctx = BACKGROUND_CONTEXT;
const LONG = "I drink tea every morning, never coffee, and I like it strong with no sugar at all. ".repeat(5);

async function setup(opts: { quietMs?: number; enabled?: boolean; collectSignals?: (agentId: string, since: string | null) => string | null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "loki-reflection-"));
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const handle = `${faux.provider.id}/${faux.getModel().id}`;
  const agentId = await createAgent(dir, { name: "Ada", model: handle });
  const registry = createRegistry();
  const policies = new PoliciesStore(dir);
  const tracker = new PolicyTracker(policies);
  const stateDir = join(dir, "state");
  registry.install(memoryExtension(dir));
  registry.install(passToolsExtension());
  const stores = new StoreManager(
    join(dir, "stores"),
    { models, registry },
    ctx,
    () => {},
    () => AgentStore.open({ storage: new MemoryStorage() }, { models, registry }, ctx),
  );
  const chats = new ChatProjection(ctx, () => "Ada");
  chats.follow(stores, () => {});
  registry.install(policiesExtension(policies, tracker, chats));
  const state = new PassState(stateDir);
  state.setSettings({ reflection: { enabled: opts.enabled ?? true } });
  const reports: string[] = [];
  const events: PassSummary[] = [];
  const runner = new PassRunner({
    stores,
    chats,
    registry,
    state,
    backendDir: dir,
    context: ctx,
    jobs: [reflectionJob],
    busy: () => Promise.resolve(false),
    policies,
    activePoliciesFor: (id, chatId) => tracker.activeIds(id, chatId),
    stateDir,
    ...(opts.collectSignals ? { collectSignals: opts.collectSignals } : {}),
    onPass: (p) => events.push(p),
    report: (m) => reports.push(m),
    quietMs: opts.quietMs ?? 0,
  });
  const store = await stores.get(agentId);
  await store.setAgent({ id: agentId, name: "Ada" }, ctx);
  const chat = await store.createChat("c", { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } } }, ctx);
  const say = async (...texts: string[]) => {
    for (const t of texts) await (await chat.submit({ type: "input", content: t }, ctx)).wait(ctx);
  };
  const log = () => execFileSync("git", ["-C", memoryRoot(dir, agentId), "log", "--format=%an|%s"], { encoding: "utf8" }).trim();
  const cleanup = async () => {
    tracker.clear();
    await stores.closeAll();
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, stateDir, policies, faux, agentId, store, chat, chats, state, runner, reports, events, say, log, cleanup };
}

const remember = (seen: { text: string }) => (c: { messages: unknown }) => {
  seen.text = JSON.stringify(c.messages);
  return fauxAssistantMessage(fauxToolCall("memory_write", { path: "system/human.md", content: "Prefers strong tea.\n", message: "Remember the tea" }), {
    stopReason: "toolUse",
  });
};

describe("reflection on the background passes", () => {
  test("a short chat that has gone quiet is reflected on, and what it keeps is committed to memory as Reflection", async () => {
    const s = await setup();
    try {
      const seen = { text: "" };
      s.faux.setResponses([fauxAssistantMessage("noted"), remember(seen), fauxAssistantMessage("kept one thing")]);
      await s.say(LONG);
      await s.runner.sweep();
      expect(s.log().split("\n")[0]).toBe("Reflection|Remember the tea");
      expect(readFileSync(join(memoryRoot(s.dir, s.agentId), "system", "human.md"), "utf8")).toBe("Prefers strong tea.\n");
      expect(seen.text).toContain("never coffee");
      expect(seen.text).toContain("leave out one-off details");
      expect(s.events.at(-1)).toMatchObject({ job: "reflection", outcome: "changed", items: { memory_changes: 1 } });
      expect(s.chats.list().find((c) => c.conversationId === `reflection-${s.agentId}`)?.hidden).toBe(true);
    } finally {
      await s.cleanup();
    }
  });

  test("a pass that keeps nothing leaves memory as it was, and the chat is not read again", async () => {
    const s = await setup();
    try {
      s.faux.setResponses([fauxAssistantMessage("noted"), fauxAssistantMessage("nothing worth keeping")]);
      const before = s.log();
      await s.say(LONG);
      await s.runner.sweep();
      expect(s.log()).toBe(before);
      expect(s.events.at(-1)).toMatchObject({ outcome: "nothing" });
      await s.runner.sweep();
      expect(s.faux.getPendingResponseCount()).toBe(0);
    } finally {
      await s.cleanup();
    }
  });

  test("a compacted chat is reflected on at once, without waiting for it to go quiet", async () => {
    const s = await setup({ quietMs: 60 * 60_000 });
    try {
      const seen = { text: "" };
      const HUGE = LONG.repeat(150);
      const answer = (c: { messages: unknown }) => {
        const text = JSON.stringify(c.messages);
        if (!text.includes("since you last reflected on it")) return fauxAssistantMessage("a summary");
        return text.includes("toolResult") ? fauxAssistantMessage("kept") : remember(seen)(c);
      };
      s.faux.setResponses(Array.from({ length: 20 }, () => answer));
      await s.say(HUGE, HUGE, HUGE, HUGE, HUGE, HUGE);
      await s.store.harness.waitForTask(await s.chat.compact(undefined, ctx), ctx);
      await s.runner.sweep();
      expect(s.log().split("\n")[0]).toBe("Reflection|Remember the tea");
    } finally {
      await s.cleanup();
    }
  });

  test("with reflection off nothing runs on its own, but a pass by hand (/reflect) still does", async () => {
    const s = await setup({ enabled: false });
    try {
      const seen = { text: "" };
      s.faux.setResponses([fauxAssistantMessage("noted"), remember(seen), fauxAssistantMessage("kept")]);
      await s.say(LONG);
      await s.runner.sweep();
      expect(s.faux.getPendingResponseCount()).toBe(2);
      expect(await s.runner.runNow("reflection", s.agentId, "c")).toBe("changed");
      expect(s.log().split("\n")[0]).toBe("Reflection|Remember the tea");
    } finally {
      await s.cleanup();
    }
  });

  test("reflection receives behavioral preference signals, can write shared/, and advances signals_at only on success", async () => {
    const seenSince: Array<string | null> = [];
    const s = await setup({
      collectSignals: (_agentId, since) => {
        seenSince.push(since);
        return '<reply-edits>\n- [edited-send] gmail ("Update") @ 2026-11-27T10:00:00.000Z\n  drafted: Long\n  sent: Short\n</reply-edits>';
      },
    });
    try {
      const prompts: string[] = [];
      s.faux.setResponses([
        fauxAssistantMessage("noted"),
        fauxAssistantMessage("one"),
        (c: { messages: unknown }) => {
          prompts.push(JSON.stringify(c.messages));
          return fauxAssistantMessage(
            fauxToolCall("memory_write", { path: "shared/preferences.md", content: "- Keep emails short.\n", message: "Save reply preference" }),
            { stopReason: "toolUse" },
          );
        },
        fauxAssistantMessage("saved shared preference"),
      ]);
      await s.say(LONG);
      // Force a failure first: missing response or thrown error before success.
      s.runner["deps"].runTimeoutMs = 10;
      const hang = (_c: unknown, options: { signal?: AbortSignal } | undefined) =>
        new Promise<never>((_r, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      s.faux.setResponses([fauxAssistantMessage("noted"), hang]);
      await s.say(LONG);
      expect(await s.runner.runNow("reflection", s.agentId, "c")).toBe("failed");
      expect(s.state.signalsAt(s.agentId)).toBeNull();

      s.runner["deps"].runTimeoutMs = undefined;
      s.faux.setResponses([
        (c: { messages: unknown }) => {
          prompts.push(JSON.stringify(c.messages));
          return fauxAssistantMessage(
            fauxToolCall("memory_write", { path: "shared/preferences.md", content: "- Keep emails short.\n", message: "Save reply preference" }),
            { stopReason: "toolUse" },
          );
        },
        fauxAssistantMessage("saved shared preference"),
      ]);
      expect(await s.runner.runNow("reflection", s.agentId, "c")).toBe("changed");
      expect(seenSince).toEqual([null, null]);
      expect(prompts[0]).toContain("<reply-edits>");
      expect(s.state.signalsAt(s.agentId)).not.toBeNull();
      expect(readFileSync(join(sharedMemoryRoot(s.dir), "preferences.md"), "utf8")).toBe("- Keep emails short.\n");
    } finally {
      await s.cleanup();
    }
  });

  test("reflection receives <chat-friction> and <policies-inventory>, curates policies, and logs friction only on success", async () => {
    const s = await setup();
    try {
      await s.policies.upsert({
        agentId: s.agentId,
        layer: "shared",
        id: "ask-before-dev",
        directive: "Always confirm before running dev deploys.",
        scope: "always",
        author: { name: "Ada", email: "ada@loki.local" },
      });
      const seenPrompts: string[] = [];
      s.faux.setResponses([
        fauxAssistantMessage("Ready to deploy to dev. Approve?"),
        fauxAssistantMessage("Tests passed. Should I continue?"),
        fauxAssistantMessage("Done. Why do you ask?"),
        (c: { messages: unknown }) => {
          seenPrompts.push(JSON.stringify(c.messages));
          return fauxAssistantMessage(
            fauxToolCall("policy_upsert", {
              layer: "shared",
              id: "auto-dev",
              directive: "Deploy dev changes without asking once the goal is agreed.",
              scope: "always",
              supersedes: ["ask-before-dev"],
              reason: "Stop unnecessary dev confirmations",
            }),
            { stopReason: "toolUse" },
          );
        },
        fauxAssistantMessage("updated policy"),
      ]);
      await s.say("deploy this to dev please", "go ahead", "why do you keep stopping");
      expect(await s.runner.runNow("reflection", s.agentId, "c")).toBe("changed");
      expect(seenPrompts[0]).toContain("<chat-friction>");
      expect(seenPrompts[0]).toContain("<policies-inventory");
      expect(seenPrompts[0]).toContain("[ask-before-dev]");
      expect(s.events.at(-1)?.items).toMatchObject({ policy_changes: 1 });
      const active = s.policies.list(s.agentId, { status: "active" }).map((p) => p.id);
      expect(active).toEqual(["auto-dev"]);
      const ledger = readFileSync(join(s.stateDir, FRICTION_LEDGER_FILE), "utf8");
      expect(ledger).toContain('"rubber_stamp_stops":1');
      expect(ledger).toContain('"explicit_pushbacks":1');
    } finally {
      await s.cleanup();
    }
  });
});
