import type { Context } from "@earendil-works/chord/context";
import { defineExtension, section, type ConversationId, type DocumentReader, type Extension } from "@earendil-works/pi-durable";
import {
  formatPoliciesSection,
  MAX_ALWAYS_POLICIES,
  MAX_SITUATIONAL_INJECTED,
  selectActivePolicies,
  type PolicyCapEvent,
  type PolicyContext,
  type PolicyLayer,
  type PolicyScope,
  type PolicyStatus,
  type PolicyTriggers,
  type SelectedPolicies,
} from "../core/policies.ts";
import { piTool, type ChatTool } from "./chat-tools.ts";
import type { ChatHistory } from "./history-tools.ts";
import { AgentInfoDoc, ChatDoc } from "./kernel/index.ts";
import { isDoctorChat, isReflectionChat } from "./memory.ts";
import type { PoliciesStore, PolicyAuthor, PolicyRecord } from "./policies-store.ts";
import { frozenSectionBody, hasBaselinePrompt, type PromptDeltaTracker } from "./prompt-freeze.ts";

export const POLICY_READ_TOOLS = ["policy_list"] as const;
export const POLICY_WRITE_TOOLS = ["policy_upsert", "policy_retire", "policy_feedback"] as const;
export const POLICY_TOOLS = [...POLICY_READ_TOOLS, ...POLICY_WRITE_TOOLS] as const;

interface TrackedChat {
  revision: string;
  ids: Set<string>;
  lastActiveIds: string[];
  lastDroppedKey?: string;
  lastThreadLen: number;
}

/** Tracks per-chat activated situational policies monotonically so prompt caches stay warm. */
export class PolicyTracker {
  private readonly store: PoliciesStore;
  private readonly onCapHit?: (event: PolicyCapEvent) => void;
  private readonly now: () => Date;
  private readonly chats = new Map<string, TrackedChat>();

  constructor(store: PoliciesStore, opts?: { onCapHit?: (event: PolicyCapEvent) => void; now?: () => Date }) {
    this.store = store;
    this.onCapHit = opts?.onCapHit;
    this.now = opts?.now ?? (() => new Date());
  }

  resolve(agentId: string, chatId: string, ctx: Omit<PolicyContext, "pinnedSituationalIds"> & { threadLen?: number }): SelectedPolicies {
    const key = `${agentId}\u0000${chatId}`;
    const revision = this.store.revision(agentId);
    const threadLen = ctx.threadLen ?? 0;
    let entry = this.chats.get(key);
    if (!entry || entry.revision !== revision || (entry.lastThreadLen > 0 && threadLen < entry.lastThreadLen)) {
      entry = { revision, ids: new Set(), lastActiveIds: [], lastThreadLen: threadLen };
      this.chats.set(key, entry);
    } else {
      entry.lastThreadLen = threadLen;
    }

    const selected = selectActivePolicies(this.store.merged(agentId), { ...ctx, pinnedSituationalIds: entry.ids });
    for (const p of selected.situational) entry.ids.add(p.id);
    entry.lastActiveIds = [...selected.always, ...selected.situational].map((p) => p.id);

    if (selected.dropped.length > 0 && this.onCapHit) {
      const droppedIds = selected.dropped.map((p) => p.id);
      const droppedKey = droppedIds.join(",");
      if (entry.lastDroppedKey !== droppedKey) {
        entry.lastDroppedKey = droppedKey;
        this.onCapHit({
          kind: "cap_hit",
          at: this.now().toISOString(),
          reason: "situational_cap",
          agent_id: agentId,
          chat_id: chatId,
          limit: MAX_SITUATIONAL_INJECTED,
          actual: selected.matchedCount,
          ids: droppedIds,
        });
      }
    }

    return selected;
  }

  activeIds(agentId: string, chatId: string): string[] {
    const tracked = this.chats.get(`${agentId}\u0000${chatId}`);
    if (tracked) return [...tracked.lastActiveIds];
    return selectActivePolicies(this.store.merged(agentId), {}).always.map((p) => p.id);
  }

  clearChat(agentId: string, chatId: string): void {
    this.chats.delete(`${agentId}\u0000${chatId}`);
  }

  clear(): void {
    this.chats.clear();
  }
}

/** Renders active policies for an agent and optional context (e.g. ACP prompts or read-only workers). */
export function policiesSection(store: PoliciesStore, agentId: string, ctx: PolicyContext = {}): string | undefined {
  return formatPoliciesSection(selectActivePolicies(store.merged(agentId), ctx));
}

function formatTriggers(p: PolicyRecord): string {
  if (p.scope === "always") return "always";
  const parts: string[] = [];
  if (p.triggers?.paths?.length) parts.push(`paths=${JSON.stringify(p.triggers.paths)}`);
  if (p.triggers?.keywords?.length) parts.push(`keywords=${JSON.stringify(p.triggers.keywords)}`);
  if (p.triggers?.tools?.length) parts.push(`tools=${JSON.stringify(p.triggers.tools)}`);
  return parts.length ? `situational(${parts.join(", ")})` : "situational";
}

/** Formats all stored policies for Reflection and /doctor curation. */
export function policiesInventoryForPass(store: PoliciesStore, agentId: string): string {
  const all = store.list(agentId);
  const activeAlways = all.filter((p) => p.status === "active" && p.scope === "always").length;
  if (!all.length) {
    return `<policies-inventory active_always="0/${MAX_ALWAYS_POLICIES}">\nNo policies stored yet.\n</policies-inventory>`;
  }
  const active = all.filter((p) => p.status === "active");
  const inactive = all.filter((p) => p.status !== "active").slice(-10);
  const lines: string[] = [];
  for (const p of active) {
    lines.push(`- [${p.id}] (${p.layer}, ${formatTriggers(p)}, helpful=${p.helpful}, friction=${p.friction}) ${p.directive}`);
  }
  if (inactive.length > 0) {
    lines.push("", "Recently superseded or retired:");
    for (const p of inactive) {
      const note = p.superseded_by ? `superseded_by=${p.superseded_by}` : p.status;
      lines.push(`- [${p.id}] (${p.layer}, ${note}, helpful=${p.helpful}, friction=${p.friction}) ${p.directive}`);
    }
  }
  return `<policies-inventory active_always="${activeAlways}/${MAX_ALWAYS_POLICIES}">\n${lines.join("\n")}\n</policies-inventory>`;
}

async function callerContext(
  read: DocumentReader,
  conversationId: ConversationId,
  context: Context,
): Promise<{ agentId: string; chatId: string; author: PolicyAuthor }> {
  const [agent, chat] = await Promise.all([read.snapshot(AgentInfoDoc, context), read.snapshot(ChatDoc, conversationId, context)]);
  if (!agent?.id) throw new Error("this chat belongs to no agent");
  const chatId = chat?.id ?? "";
  const author: PolicyAuthor = isReflectionChat(chatId)
    ? { name: "Reflection", email: `reflection+${agent.id}@loki.local` }
    : isDoctorChat(chatId)
      ? { name: "Doctor", email: `doctor+${agent.id}@loki.local` }
      : { name: agent.name || agent.id, email: `${agent.id}@loki.local` };
  return { agentId: agent.id, chatId, author };
}

function assertPassCaller(chatId: string): void {
  if (!isReflectionChat(chatId) && !isDoctorChat(chatId)) {
    throw new Error("policies can only be modified by Reflection or /doctor");
  }
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value
    .filter((item): item is string => typeof item === "string")
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function parseTriggersArg(raw: unknown): PolicyTriggers | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const paths = asStringArray(r.paths);
  const keywords = asStringArray(r.keywords);
  const tools = asStringArray(r.tools);
  if (!paths && !keywords && !tools) return undefined;
  return {
    ...(paths ? { paths } : {}),
    ...(keywords ? { keywords } : {}),
    ...(tools ? { tools } : {}),
  };
}

function parseLayer(raw: unknown): PolicyLayer | undefined {
  if (raw === "shared" || raw === "agent") return raw;
  return undefined;
}

function parseScopeArg(raw: unknown): PolicyScope | undefined {
  if (raw === "always" || raw === "situational") return raw;
  return undefined;
}

function parseStatusArg(raw: unknown): PolicyStatus | undefined {
  if (raw === "active" || raw === "superseded" || raw === "retired") return raw;
  return undefined;
}

/** Tools for listing and (inside Reflection or /doctor) curating atomic policies. */
export function policyTools(store: PoliciesStore): ChatTool[] {
  return [
    {
      kind: "read",
      deferred: true,
      callers: ["model"],
      name: "policy_list",
      description: "List atomic working policies (active by default) across shared/ and this agent.",
      parameters: {
        type: "object",
        properties: {
          layer: { type: "string", enum: ["shared", "agent"] },
          scope: { type: "string", enum: ["always", "situational"] },
          status: { type: "string", enum: ["active", "superseded", "retired"] },
        },
        additionalProperties: false,
      },
      run: async (args, call, context) => {
        const { agentId } = await callerContext(call.read, call.conversationId, context);
        const a = args as { layer?: unknown; scope?: unknown; status?: unknown };
        const layer = parseLayer(a.layer);
        const scope = parseScopeArg(a.scope);
        const status = parseStatusArg(a.status) ?? (a.status === undefined ? "active" : undefined);
        const list = store.list(agentId, {
          ...(layer ? { layer } : {}),
          ...(scope ? { scope } : {}),
          ...(status ? { status } : {}),
        });
        const text = list.length
          ? list.map((p) => `[${p.id}] (${p.layer}, ${p.status}, ${formatTriggers(p)}, helpful=${p.helpful}, friction=${p.friction}) ${p.directive}`).join("\n")
          : "No matching policies.";
        return { output: [{ type: "text", text }] };
      },
    },
    {
      kind: "read",
      deferred: true,
      callers: ["model"],
      name: "policy_upsert",
      description:
        "Create or update an atomic policy (<= 240 chars) in shared or agent layer, optionally superseding older policy IDs. Reflection and /doctor only.",
      parameters: {
        type: "object",
        properties: {
          layer: { type: "string", enum: ["shared", "agent"] },
          id: { type: "string", description: "Kebab-case slug, e.g. execute-after-agreement" },
          directive: { type: "string", description: "1-2 crisp positive sentences, <= 240 chars" },
          scope: { type: "string", enum: ["always", "situational"] },
          triggers: {
            type: "object",
            properties: {
              paths: { type: "array", items: { type: "string" } },
              keywords: { type: "array", items: { type: "string" } },
              tools: { type: "array", items: { type: "string" } },
            },
            additionalProperties: false,
          },
          supersedes: { type: "array", items: { type: "string" } },
          reason: { type: "string" },
          source_chat: { type: "string" },
        },
        required: ["layer", "id", "directive", "scope"],
        additionalProperties: false,
      },
      run: async (args, call, context) => {
        const { agentId, chatId, author } = await callerContext(call.read, call.conversationId, context);
        assertPassCaller(chatId);
        const a = args as {
          layer?: unknown;
          id?: unknown;
          directive?: unknown;
          scope?: unknown;
          triggers?: unknown;
          supersedes?: unknown;
          reason?: unknown;
          source_chat?: unknown;
        };
        const layer = parseLayer(a.layer);
        if (!layer) throw new Error("layer must be 'shared' or 'agent'");
        const scope = parseScopeArg(a.scope);
        if (!scope) throw new Error("scope must be 'always' or 'situational'");
        const id = typeof a.id === "string" ? a.id : "";
        const directive = typeof a.directive === "string" ? a.directive : "";
        const triggers = parseTriggersArg(a.triggers);
        const supersedes = asStringArray(a.supersedes);
        const reason = typeof a.reason === "string" ? a.reason : null;
        const sourceChat = typeof a.source_chat === "string" ? a.source_chat : null;
        const result = await store.upsert({
          agentId,
          layer,
          id,
          directive,
          scope,
          ...(triggers ? { triggers } : {}),
          ...(supersedes ? { supersedes } : {}),
          reason,
          sourceChat,
          author,
        });
        const sup = result.superseded.length ? ` (superseded: ${result.superseded.join(", ")})` : "";
        return { output: [{ type: "text", text: `saved ${layer} policy ${result.policy.id}${sup}` }] };
      },
    },
    {
      kind: "read",
      deferred: true,
      callers: ["model"],
      name: "policy_retire",
      description: "Retire an obsolete or over-cautious policy by id. Reflection and /doctor only.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string" },
          layer: { type: "string", enum: ["shared", "agent"] },
          reason: { type: "string" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      run: async (args, call, context) => {
        const { agentId, chatId, author } = await callerContext(call.read, call.conversationId, context);
        assertPassCaller(chatId);
        const a = args as { id?: unknown; layer?: unknown; reason?: unknown };
        const id = typeof a.id === "string" ? a.id : "";
        const layer = parseLayer(a.layer);
        const reason = typeof a.reason === "string" ? a.reason : null;
        const res = await store.retire({ agentId, id, ...(layer ? { layer } : {}), reason, author });
        return { output: [{ type: "text", text: `retired ${res.layer} policy ${res.policy.id}` }] };
      },
    },
    {
      kind: "read",
      deferred: true,
      callers: ["model"],
      name: "policy_feedback",
      description: "Increment helpful or friction counter on an existing policy by id. Reflection and /doctor only.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string" },
          outcome: { type: "string", enum: ["helpful", "friction"] },
          delta: { type: "integer", minimum: 1 },
          layer: { type: "string", enum: ["shared", "agent"] },
          reason: { type: "string" },
        },
        required: ["id", "outcome"],
        additionalProperties: false,
      },
      run: async (args, call, context) => {
        const { agentId, chatId, author } = await callerContext(call.read, call.conversationId, context);
        assertPassCaller(chatId);
        const a = args as { id?: unknown; outcome?: unknown; delta?: unknown; layer?: unknown; reason?: unknown };
        const id = typeof a.id === "string" ? a.id : "";
        if (a.outcome !== "helpful" && a.outcome !== "friction") throw new Error("outcome must be 'helpful' or 'friction'");
        const delta = typeof a.delta === "number" && Number.isFinite(a.delta) ? a.delta : undefined;
        const layer = parseLayer(a.layer);
        const reason = typeof a.reason === "string" ? a.reason : null;
        const res = await store.feedback({ agentId, id, outcome: a.outcome, ...(delta ? { delta } : {}), ...(layer ? { layer } : {}), reason, author });
        return {
          output: [{ type: "text", text: `recorded ${a.outcome} on ${res.policy.id} (helpful=${res.policy.helpful}, friction=${res.policy.friction})` }],
        };
      },
    },
  ];
}

export function recentContextFromThread(
  history: ChatHistory,
  chatId: string,
  agentId: string,
): { recentText: string[]; usedTools: string[]; threadLen: number } {
  const rows = history.thread(chatId, agentId);
  const recentText: string[] = [];
  const usedTools: string[] = [];
  for (let i = rows.length - 1; i >= 0 && (recentText.length < 4 || usedTools.length < 10); i--) {
    const row = rows[i];
    if (row.role === "user" && recentText.length < 4) {
      const text = row.text.trim();
      if (text && !text.startsWith("<task-notification>")) recentText.push(text.slice(0, 600));
    } else if (row.role === "tool" && row.tool?.name && usedTools.length < 10) {
      usedTools.push(row.tool.name);
    }
  }
  return { recentText, usedTools, threadLen: rows.length };
}

/** Extension that injects scoped active policies into the prompt and exposes policy tools. */
export function policiesExtension(store: PoliciesStore, tracker: PolicyTracker, history: ChatHistory, promptFreeze?: PromptDeltaTracker): Extension {
  return defineExtension({
    name: "loki.policies",
    sections: [
      section("policies", async (input, context) => {
        const [agent, chat] = await Promise.all([input.read.snapshot(AgentInfoDoc, context), input.read.snapshot(ChatDoc, input.conversationId, context)]);
        if (!agent?.id) return undefined;
        const chatId = chat?.id ?? "";
        if (isReflectionChat(chatId) || isDoctorChat(chatId)) return undefined;
        const forceRefresh = Boolean(chatId && promptFreeze?.consumeRefresh(agent.id, chatId, "policies"));
        if (!forceRefresh && hasBaselinePrompt(input.shown)) {
          if (chatId && promptFreeze && !promptFreeze.hasPolicies(agent.id, chatId)) {
            promptFreeze.seedPoliciesFromShown(agent.id, chatId, input.shown.policies);
          }
          return frozenSectionBody("policies", input.shown);
        }
        const thread = chatId ? recentContextFromThread(history, chatId, agent.id) : { recentText: [], usedTools: [], threadLen: 0 };
        const offeredTools = input.agent.tools.map((t) => t.name);
        const selected = tracker.resolve(agent.id, chatId, {
          cwd: input.agent.cwd,
          title: chat?.title ?? null,
          purpose: chat?.purpose ?? null,
          labels: chat?.labels ?? [],
          recentText: thread.recentText,
          tools: [...new Set([...offeredTools, ...thread.usedTools])],
          threadLen: thread.threadLen,
        });
        if (chatId) promptFreeze?.recordPolicies(agent.id, chatId, [...selected.always, ...selected.situational]);
        return formatPoliciesSection(selected);
      }),
    ],
    tools: policyTools(store).map(piTool),
  });
}
