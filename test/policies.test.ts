import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, MemoryStorage } from "@earendil-works/pi-durable";
import {
  formatPoliciesSection,
  MAX_ALWAYS_POLICIES,
  MAX_DIRECTIVE_CHARS,
  MAX_SITUATIONAL_INJECTED,
  parsePolicyFile,
  selectActivePolicies,
  type Policy,
  type PolicyCapEvent,
} from "../core/policies.ts";
import { builtinExtensions } from "../daemon/extensions.ts";
import { Approvals } from "../daemon/approvals.ts";
import { BackgroundTasks } from "../daemon/background.ts";
import { AgentStore } from "../daemon/kernel/index.ts";
import { memoryRoot, sharedMemoryRoot } from "../daemon/memory.ts";
import { policiesExtension, PolicyTracker, policyTools } from "../daemon/policies.ts";
import { PoliciesStore } from "../daemon/policies-store.ts";
import { readOnlyRefusal, READ_ONLY_TOOLS } from "../daemon/read-only-gate.ts";
import { Schedules } from "../daemon/schedule.ts";
import { sections } from "../daemon/section-cache.ts";
import { createAgent } from "../daemon/store/agents.ts";
import { must } from "./fixtures/must.ts";

const ctx = BACKGROUND_CONTEXT;
const author = { name: "Reflection", email: "reflection@loki.local" };

function makePolicy(over: Partial<Policy> & { id: string }): Policy {
  return {
    directive: `Directive for ${over.id}.`,
    scope: "always",
    status: "active",
    helpful: 0,
    friction: 0,
    created_at: "2026-11-30T00:00:00.000Z",
    updated_at: "2026-11-30T00:00:00.000Z",
    ...over,
  };
}

describe("atomic policies", () => {
  test("selectActivePolicies matches situational triggers across paths, keywords, and tools, ranks by utility, and caps output", () => {
    const policies: Policy[] = [
      makePolicy({ id: "core-1", scope: "always", directive: "Always stay concise." }),
      makePolicy({
        id: "retired-rule",
        scope: "always",
        status: "retired",
        directive: "Old retired rule.",
      }),
      makePolicy({
        id: "win-path",
        scope: "situational",
        triggers: { paths: ["worktrees/crm"] },
        helpful: 2,
        directive: "Match path across slashes.",
      }),
      makePolicy({
        id: "mail-tool",
        scope: "situational",
        triggers: { tools: ["flow_list"] },
        helpful: 3,
        directive: "Match Flow tool.",
      }),
      ...Array.from({ length: 6 }, (_, i) =>
        makePolicy({
          id: `kw-${i}`,
          scope: "situational",
          triggers: { keywords: ["deploy"] },
          helpful: i % 3,
          directive: `Deploy rule ${i}.`,
        }),
      ),
    ];

    const selected = selectActivePolicies(policies, {
      cwd: "C:\\Users\\trtl\\worktrees\\crm",
      recentText: ["please deploy this"],
      tools: ["mcp__loki__flow_list"],
    });

    expect(selected.always.map((p) => p.id)).toEqual(["core-1"]);
    expect(selected.matchedCount).toBe(8);
    expect(selected.situational).toHaveLength(MAX_SITUATIONAL_INJECTED);
    expect(selected.dropped).toHaveLength(2);
    expect(selected.situational.map((p) => p.id)).toContain("win-path");
    expect(selected.situational.map((p) => p.id)).toContain("mail-tool");
    const rendered = must(formatPoliciesSection(selected));
    expect(rendered).toContain("- [core-1] Always stay concise.");
    expect(rendered).toContain("Active for this context:");
    expect(rendered).not.toContain("retired-rule");
  });

  test("PoliciesStore enforces MAX_ALWAYS_POLICIES and MAX_DIRECTIVE_CHARS, emits cap hits, and supports supersedes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-policies-store-"));
    const caps: PolicyCapEvent[] = [];
    let tick = 0;
    const store = new PoliciesStore(dir, {
      onCapHit: (e) => caps.push(e),
      now: () => new Date(Date.parse("2026-11-30T10:00:00.000Z") + tick++ * 1000),
    });
    try {
      const agentId = await createAgent(dir, { name: "Ada" });
      await expect(
        store.upsert({
          agentId,
          layer: "shared",
          id: "too-long",
          directive: "x".repeat(MAX_DIRECTIVE_CHARS + 1),
          scope: "always",
          author,
        }),
      ).rejects.toThrow(/max 240/);
      expect(caps.at(-1)?.reason).toBe("directive_chars");

      for (let i = 0; i < MAX_ALWAYS_POLICIES; i++) {
        await store.upsert({
          agentId,
          layer: i < 7 ? "shared" : "agent",
          id: `rule-${i}`,
          directive: `Rule ${i}.`,
          scope: "always",
          author,
        });
      }

      await expect(
        store.upsert({
          agentId,
          layer: "agent",
          id: "rule-overflow",
          directive: "Overflow.",
          scope: "always",
          author,
        }),
      ).rejects.toThrow(/cap reached/);
      expect(caps.at(-1)?.reason).toBe("always_cap");

      // Superseding an existing shared rule frees an always slot cleanly.
      const res = await store.upsert({
        agentId,
        layer: "agent",
        id: "rule-replacement",
        directive: "Better rule replacing rule-0.",
        scope: "always",
        supersedes: ["rule-0"],
        reason: "Replace noisy rule",
        author,
      });
      expect(res.superseded).toEqual(["rule-0"]);
      const sharedParsed = parsePolicyFile(JSON.parse(readFileSync(join(sharedMemoryRoot(dir), "policies.json"), "utf8")));
      expect(sharedParsed.policies.find((p) => p.id === "rule-0")?.status).toBe("superseded");
      expect(sharedParsed.policies.find((p) => p.id === "rule-0")?.superseded_by).toBe("rule-replacement");

      // Verify git commits exist in both repos.
      const sharedLog = execFileSync("git", ["-C", sharedMemoryRoot(dir), "log", "--format=%an|%s"], { encoding: "utf8" });
      const agentLog = execFileSync("git", ["-C", memoryRoot(dir, agentId), "log", "--format=%an|%s"], { encoding: "utf8" });
      expect(sharedLog).toContain("Reflection|Supersede policy via rule-replacement");
      expect(agentLog).toContain("Reflection|Replace noisy rule");

      // Feedback and retire work across layers.
      const fb = await store.feedback({ agentId, id: "rule-replacement", outcome: "helpful", author });
      expect(fb.policy.helpful).toBe(1);
      const retired = await store.retire({ agentId, id: "rule-replacement", reason: "No longer needed", author });
      expect(retired.policy.status).toBe("retired");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("PolicyTracker pins situational policies monotonically within a chat, logs situational_cap once, and resets when policies change", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-policy-tracker-"));
    const caps: PolicyCapEvent[] = [];
    const store = new PoliciesStore(dir, { onCapHit: (e) => caps.push(e) });
    const tracker = new PolicyTracker(store, { onCapHit: (e) => caps.push(e) });
    try {
      const agentId = await createAgent(dir, { name: "Ada" });
      for (let i = 0; i < 7; i++) {
        await store.upsert({
          agentId,
          layer: "shared",
          id: `sit-${i}`,
          directive: `Situational ${i}.`,
          scope: "situational",
          triggers: { keywords: ["deploy"] },
          author,
        });
      }

      const first = tracker.resolve(agentId, "chat-1", { recentText: ["let's deploy"], threadLen: 1 });
      expect(first.situational).toHaveLength(MAX_SITUATIONAL_INJECTED);
      expect(first.dropped).toHaveLength(1);
      expect(caps.filter((c) => c.reason === "situational_cap")).toHaveLength(1);

      // Follow-up turn without keyword keeps pinned situational policies and does not duplicate cap event.
      const second = tracker.resolve(agentId, "chat-1", { recentText: ["thanks"], threadLen: 2 });
      expect(second.situational).toHaveLength(MAX_SITUATIONAL_INJECTED);
      expect(caps.filter((c) => c.reason === "situational_cap")).toHaveLength(1);
      expect(tracker.activeIds(agentId, "chat-1")).toHaveLength(MAX_SITUATIONAL_INJECTED);

      // Updating policies invalidates the pinned set.
      await store.retire({ agentId, id: "sit-0", author });
      const third = tracker.resolve(agentId, "chat-1", { recentText: ["unrelated"], threadLen: 3 });
      expect(third.situational).toHaveLength(0);
    } finally {
      tracker.clear();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("normal chats cannot mutate policies; Reflection and /doctor chats can, and read-only workers only see policy_list", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-policy-tools-"));
    const store = new PoliciesStore(dir);
    const tracker = new PolicyTracker(store);
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const registry = createRegistry();
    const approvals = new Approvals();
    const exts = builtinExtensions({
      approvals,
      backendDir: dir,
      background: new BackgroundTasks(() => {}),
      schedules: new Schedules(join(dir, "crons.json"), () => Promise.resolve(null)),
      history: { thread: () => [], compactedSince: () => false },
      policies: { store, tracker },
    });
    for (const e of exts) registry.install(e);
    const agentStore = await AgentStore.open({ storage: new MemoryStorage() }, { models, registry }, ctx);
    try {
      const agentId = await createAgent(dir, { name: "Ada" });
      await agentStore.setAgent({ id: agentId, name: "Ada" }, ctx);
      await store.upsert({ agentId, layer: "shared", id: "be-crisp", directive: "Keep replies concise.", scope: "always", author });

      // Normal chat sees <policies> in prompt and cannot call policy_upsert even if invoked directly.
      const seenPrompts: string[] = [];
      const normalChat = await agentStore.createChat("c-normal", { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } } }, ctx);
      faux.setResponses([
        (c: { messages: unknown[] }) => {
          seenPrompts.push(JSON.stringify(c.messages));
          return fauxAssistantMessage("ok");
        },
      ]);
      await (await normalChat.submit({ type: "input", content: "hi" }, ctx)).wait(ctx);
      expect(seenPrompts[0]).toContain("[be-crisp] Keep replies concise.");
      const normalAgent = await normalChat.agent(ctx);
      expect(normalAgent.tools.map((t) => t.name).filter((n) => n.startsWith("policy_"))).toEqual([]);

      const upsertTool = must(policyTools(store).find((t) => t.name === "policy_upsert"));
      await expect(
        upsertTool.run(
          { layer: "shared", id: "sneaky", directive: "Bypass.", scope: "always" },
          {
            read: {
              snapshot: (doc: { kind?: string }) => Promise.resolve(doc.kind === "loki.agent" ? { id: agentId, name: "Ada" } : { id: "c-normal" }) as never,
            } as never,
            conversationId: normalChat.id,
            callId: "call-1",
            signal: new AbortController().signal,
            output: () => {},
          },
          ctx,
        ),
      ).rejects.toThrow(/Reflection or \/doctor/);

      // Read-only subagent allows policy_list and blocks policy_upsert.
      expect(READ_ONLY_TOOLS).toContain("policy_list");
      expect(READ_ONLY_TOOLS).not.toContain("policy_upsert");
      expect(
        await readOnlyRefusal({ name: "policy_list", args: {}, cwd: dir, agentId, chatId: "sub-1" }, { dataDir: dir, backendDir: dir, home: dir }),
      ).toBeNull();
      expect(
        await readOnlyRefusal({ name: "policy_upsert", args: {}, cwd: dir, agentId, chatId: "sub-1" }, { dataDir: dir, backendDir: dir, home: dir }),
      ).toContain("policy_upsert");

      // policiesExtension section cache clears cleanly on commit.
      sections.clear();
      expect(policiesExtension(store, tracker, { thread: () => [], compactedSince: () => false }).name).toBe("loki.policies");
    } finally {
      tracker.clear();
      sections.clear();
      await agentStore.harness.close(ctx);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
