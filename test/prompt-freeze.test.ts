import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, MemoryStorage } from "@earendil-works/pi-durable";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { Approvals } from "../daemon/approvals.ts";
import { BackgroundTasks } from "../daemon/background.ts";
import { builtinExtensions } from "../daemon/extensions.ts";
import { GoalsStore } from "../daemon/goals-store.ts";
import { AgentStore } from "../daemon/kernel/index.ts";
import { LokiEngine } from "../daemon/loki-engine.ts";
import { memoryRoot } from "../daemon/memory.ts";
import { ModRegistry } from "../daemon/mods/registry.ts";
import { PolicyTracker } from "../daemon/policies.ts";
import { PoliciesStore } from "../daemon/policies-store.ts";
import { PromptDeltaTracker } from "../daemon/prompt-freeze.ts";
import { READ_ONLY_TOOLS, readOnlyExtension } from "../daemon/read-only-gate.ts";
import { Schedules } from "../daemon/schedule.ts";
import { sections } from "../daemon/section-cache.ts";
import { createAgent } from "../daemon/store/agents.ts";
import { must } from "./fixtures/must.ts";

const ctx = BACKGROUND_CONTEXT;
const author = { name: "Reflection", email: "reflection@loki.local" };

const dirs: string[] = [];
afterEach(() => {
  sections.clear();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function bumpFile(path: string, content: string, offsetSec = 2): void {
  writeFileSync(path, content);
  const future = new Date(Date.now() + offsetSec * 1000);
  utimesSync(path, future, future);
}

function userTextOf(messages: readonly Message[]): string {
  const last = [...messages].reverse().find((m) => m.role === "user");
  if (!last) return "";
  if (typeof last.content === "string") return last.content;
  return last.content.map((p) => (p.type === "text" ? p.text : "")).join("\n");
}

function systemCount(messages: readonly Message[]): number {
  return messages.filter((m) => m.role === "system").length;
}

async function setupChat() {
  const dir = tempDir("loki-prompt-freeze-");
  const cwd = tempDir("loki-prompt-freeze-cwd-");
  const agentId = await createAgent(dir, { name: "Ada" });
  const memRoot = memoryRoot(dir, agentId);
  mkdirSync(join(memRoot, "system"), { recursive: true });
  mkdirSync(join(memRoot, "skills", "tea"), { recursive: true });
  writeFileSync(join(memRoot, "system", "persona.md"), "Persona v1.\n");
  writeFileSync(join(memRoot, "skills", "tea", "SKILL.md"), "---\ndescription: brew tea v1\n---\nSteep 3 minutes.\n");
  writeFileSync(join(cwd, "AGENTS.md"), "Project rule v1.\n");

  const goals = new GoalsStore(join(dir, "goals.json"));
  goals.create({ title: "Ship Track B", horizon: "short", status: "active" });

  const policies = new PoliciesStore(dir);
  const policyTracker = new PolicyTracker(policies);
  await policies.upsert({ agentId, layer: "shared", id: "be-crisp", directive: "Stay crisp.", scope: "always", author });
  await policies.upsert({
    agentId,
    layer: "shared",
    id: "deploy-carefully",
    directive: "Run tests before deploy.",
    scope: "situational",
    triggers: { keywords: ["deploy"] },
    author,
  });

  const history = { thread: () => [], compactedSince: () => false };
  const promptFreeze = new PromptDeltaTracker({
    backendDir: dir,
    goals,
    policies: { store: policies, tracker: policyTracker },
    history,
  });

  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const mods = new ModRegistry(() => {});
  const exts = builtinExtensions({
    approvals: new Approvals(),
    backendDir: dir,
    background: new BackgroundTasks(() => {}),
    schedules: new Schedules(join(dir, "crons.json"), () => Promise.resolve(null)),
    history,
    goals,
    policies: { store: policies, tracker: policyTracker },
    promptFreeze,
  });
  for (const e of exts) mods.registry.install(e);
  const store = await AgentStore.open({ storage: new MemoryStorage() }, { models, registry: mods.registry }, ctx);
  await store.setAgent({ id: agentId, name: "Ada" }, ctx);
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  const chat = await store.createChat("c1", { title: "Main", agent: { model, cwd } }, ctx);
  const engine = new LokiEngine({
    approvals: new Approvals(),
    mods,
    models,
    backendDir: dir,
    context: ctx,
    push: () => {},
    promptFreeze,
    clearPolicyChat: (a, c) => policyTracker.clearChat(a, c),
  });
  const engineChat = { store, chat, agentId, conversationId: "c1", engine: null };
  const send = async (text: string) => {
    const sub = await engine.submit(engineChat, { agent_id: agentId, conversation_id: "c1", text, images: [], send_id: null, context: null });
    await sub.wait(ctx);
  };
  return { dir, cwd, agentId, memRoot, goals, policies, policyTracker, promptFreeze, faux, store, chat, engine, engineChat, send };
}

describe("prompt freeze and delta reminders", () => {
  test("mid-chat changes stay out of system messages and arrive once as a compact system-reminder", async () => {
    const s = await setupChat();
    try {
      const seen: Array<readonly Message[]> = [];
      s.faux.setResponses(
        Array.from({ length: 5 }, () => (c: { messages: readonly Message[] }) => {
          seen.push(c.messages);
          return fauxAssistantMessage("ok");
        }),
      );

      // Turn 1: baseline prompt includes v1 sections and no reminder.
      await s.send("hello");
      expect(systemCount(seen[0])).toBe(1);
      const baseline = JSON.stringify(seen[0][0]);
      expect(baseline).toContain("Persona v1.");
      expect(baseline).toContain("Ship Track B");
      expect(baseline).toContain("brew tea v1");
      expect(baseline).toContain("Project rule v1.");
      expect(baseline).toContain("[be-crisp] Stay crisp.");
      expect(baseline).not.toContain("deploy-carefully");
      expect(userTextOf(seen[0])).not.toContain("<system-reminder>");

      // Mutate every frozen section mid-chat and clear section cache.
      sections.clear();
      bumpFile(join(s.memRoot, "system", "persona.md"), "Persona v2.\n");
      bumpFile(join(s.memRoot, "skills", "tea", "SKILL.md"), "---\ndescription: brew tea v2\n---\nSteep 5 minutes.\n");
      bumpFile(join(s.cwd, "AGENTS.md"), "Project rule v2.\n");
      s.goals.create({ title: "New goal", horizon: "short", status: "active" });
      await s.policies.retire({ agentId: s.agentId, id: "be-crisp", author });

      // Turn 2: zero new system messages; all changes arrive in one compact <system-reminder>.
      await s.send("time to deploy");
      expect(systemCount(seen[1])).toBe(1);
      expect(JSON.stringify(seen[1][0])).toBe(baseline);
      const turn2User = userTextOf(seen[1]);
      expect(turn2User).toContain("<system-reminder>");
      expect(turn2User).toContain("[deploy-carefully] Run tests before deploy.");
      expect(turn2User).toContain("Retired policies (no longer apply): be-crisp.");
      expect(turn2User).toContain("system/persona.md");
      expect(turn2User).toContain("Goals changed since this chat started");
      expect(turn2User).toContain("Skills updated since this chat started: tea");
      expect(turn2User).toContain("AGENTS.md");

      // Turn 3 with no new changes: no reminder and still no extra system message.
      await s.send("follow up");
      expect(systemCount(seen[2])).toBe(1);
      expect(userTextOf(seen[2])).not.toContain("<system-reminder>");

      // Clear unfreezes and refreshes baseline with v2 content.
      await s.engine.command(s.engineChat, { agent_id: s.agentId, conversation_id: "c1", command: "clear", args: null });
      await s.send("fresh start");
      expect(systemCount(seen[3])).toBe(1);
      const afterClear = JSON.stringify(seen[3][0]);
      expect(afterClear).toContain("Persona v2.");
      expect(afterClear).toContain("New goal");
      expect(afterClear).toContain("Project rule v2.");
      expect(afterClear).not.toContain("[be-crisp]");
      expect(userTextOf(seen[3])).not.toContain("<system-reminder>");

      // Post-compaction markNeedsBaseline refreshes even when input.shown is non-empty (retained pi.system edge case).
      sections.clear();
      bumpFile(join(s.memRoot, "system", "persona.md"), "Persona v3.\n", 4);
      s.promptFreeze.markNeedsBaseline(s.agentId, "c1");
      s.policyTracker.clearChat(s.agentId, "c1");
      await s.send("after compaction marker");
      expect(JSON.stringify(seen[4])).toContain("Persona v3.");
    } finally {
      await s.store.close(ctx);
    }
  });

  test("clock-only drift without goal edits emits no reminder or system change", async () => {
    const s = await setupChat();
    try {
      const seen: Array<readonly Message[]> = [];
      s.faux.setResponses([
        (c: { messages: readonly Message[] }) => (seen.push(c.messages), fauxAssistantMessage("one")),
        (c: { messages: readonly Message[] }) => (seen.push(c.messages), fauxAssistantMessage("two")),
      ]);
      await s.send("hello");
      sections.clear();
      await s.send("still here");
      expect(systemCount(seen[1])).toBe(1);
      expect(userTextOf(seen[1])).not.toContain("<system-reminder>");
    } finally {
      await s.store.close(ctx);
    }
  });

  test("read-only worker keeps memory section frozen across multi-step tool calls", async () => {
    const dir = tempDir("loki-ro-freeze-");
    const agentId = await createAgent(dir, { name: "Ada" });
    const memRoot = memoryRoot(dir, agentId);
    mkdirSync(join(memRoot, "system"), { recursive: true });
    writeFileSync(join(memRoot, "system", "note.md"), "RO memory v1.\n");

    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const registry = createRegistry();
    const history = { thread: () => [], compactedSince: () => false };
    const exts = builtinExtensions({
      approvals: new Approvals(),
      backendDir: dir,
      background: new BackgroundTasks(() => {}),
      schedules: new Schedules(join(dir, "crons.json"), () => Promise.resolve(null)),
      history,
    });
    for (const e of exts) registry.install(e);
    const roExt = must(
      registry
        .snapshot()
        .installed()
        .find((e) => e.name === "loki.read-only"),
      "loki.read-only",
    );
    const store = await AgentStore.open(
      { storage: new MemoryStorage() },
      { models, registry, settings: { extensions: [...exts.filter((e) => e.name !== "loki.read-only"), roExt] } },
      ctx,
    );
    try {
      await store.setAgent({ id: agentId, name: "Ada" }, ctx);
      const roTools = registry
        .snapshot()
        .tools()
        .filter((t) => READ_ONLY_TOOLS.includes(t.tool.name))
        .map((t) => t.tool);
      const chat = await store.createChat(
        "ro-1",
        {
          agent: {
            model: { provider: faux.provider.id, modelId: faux.getModel().id },
            tools: roTools,
            cwd: dir,
          },
        },
        ctx,
      );
      const seen: Array<readonly Message[]> = [];
      faux.setResponses([
        (c: { messages: readonly Message[] }) => {
          seen.push(c.messages);
          sections.clear();
          bumpFile(join(memRoot, "system", "note.md"), "RO memory v2.\n");
          return fauxAssistantMessage([fauxToolCall("read", { path: join(memRoot, "system", "note.md") })], { stopReason: "toolUse" });
        },
        (c: { messages: readonly Message[] }) => {
          seen.push(c.messages);
          return fauxAssistantMessage("done");
        },
      ]);
      // Ensure readOnlyExtension itself is referenced cleanly for type check.
      expect(readOnlyExtension(dir).name).toBe("loki.read-only");
      await (await chat.submit({ type: "input", content: "check" }, ctx)).wait(ctx);
      expect(systemCount(seen[0])).toBe(1);
      expect(systemCount(seen[1])).toBe(1);
      expect(JSON.stringify(seen[0][0])).toContain("RO memory v1.");
      expect(JSON.stringify(seen[1][0])).toBe(JSON.stringify(seen[0][0]));
    } finally {
      await store.close(ctx);
    }
  });

  test("natural compaction refreshes frozen sections on the next turn", async () => {
    const s = await setupChat();
    try {
      const seen: Array<readonly Message[]> = [];
      s.faux.setResponses([
        (c: { messages: readonly Message[] }) => (seen.push(c.messages), fauxAssistantMessage("a".repeat(200))),
        (c: { messages: readonly Message[] }) => (seen.push(c.messages), fauxAssistantMessage("b".repeat(200))),
        (c: { messages: readonly Message[] }) => (seen.push(c.messages), fauxAssistantMessage("Summary of chat.")),
        (c: { messages: readonly Message[] }) => (seen.push(c.messages), fauxAssistantMessage("after compact")),
      ]);
      await s.chat.configure({ compaction: { keepRecentTokens: 1, reserveTokens: 512, enabled: true } }, ctx);
      await s.send("first turn ".repeat(40));
      await s.send("second turn ".repeat(40));
      const compacted = new Promise<void>((resolve) => {
        const obs = s.store.harness.observeCommits({
          advance: (pub) => {
            if (pub.changes.some((c) => c.type === "entry" && c.value.kind === "pi.compaction")) {
              obs.detach();
              resolve();
            }
          },
          end: () => resolve(),
        });
      });
      await s.chat.compact(undefined, ctx);
      await compacted;
      sections.clear();
      bumpFile(join(s.memRoot, "system", "persona.md"), "Persona after compact.\n", 6);
      await s.send("continue");
      const last = seen.at(-1);
      expect(last).toBeDefined();
      expect(JSON.stringify(last)).toContain("Persona after compact.");
    } finally {
      await s.store.close(ctx);
    }
  });
});
