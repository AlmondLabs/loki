import type { Context } from "@earendil-works/chord/context";
import type { Conversation } from "@earendil-works/pi-durable";
import type * as acp from "@agentclientprotocol/sdk/unstable";
import type { ChatEvent } from "../../core/attention/model.ts";
import { messageSteps } from "../../core/attention/pi-steps.ts";
import type { ChatEngineView } from "../../core/models.ts";
import type { AgentStore, ChatEngine, UsageAdd } from "../kernel/index.ts";
import { adapterFor } from "./adapter.ts";

export interface Call {
  name: string;
  toolName?: string;
  args: unknown;
  toolKind?: string;
  textBeforeThought?: string;
  textBefore: string;
  thoughtBefore: string;
  output: string;
  done: boolean;
  failed?: boolean;
  persisted: boolean;
  completedAt: string | null;
}

export interface Turn {
  id: string;
  abort: AbortController;
  textBeforeThought: string;
  text: string;
  thought: string;
  compaction: string;
  at: string | null;
  calls: Map<string, Call>;
  planSeq: number;
  model: string | null;
  cost: number;
  usage: acp.Usage | null;
  writeChain: Promise<void>;
}

/** Legacy ACP `SessionModelState` fallback for agents that return `models` instead of a `model` configOption. */
export interface AcpModelState {
  currentModelId: string;
  availableModels: Array<{ modelId: string; name: string; description?: string | null }>;
}

export interface Live {
  agentId: string;
  conversationId: string;
  agent: string;
  model: string;
  effort: string | null;
  defaultModel?: string | null;
  defaultEffort?: string | null;
  sessionId: string | null;
  epoch: symbol | null;
  withLokiTools?: boolean;
  mcpServers?: readonly string[];
  loading: boolean;
  configuring: boolean;
  pendingModelSync?: boolean;
  pendingModeSync?: string | null;
  preamble: string | null;
  turn: Turn | null;
  stop: AbortController | null;
  queue: Promise<void>;
  sent: Set<string>;
  modes: acp.SessionModeState | null;
  models: AcpModelState | null;
  configOptions: acp.SessionConfigOption[];
  commands: acp.AvailableCommand[];
  costSoFar: number;
  pass: { instructions: string; tools: readonly string[] } | null;
}

export interface TurnOutcome {
  text: string;
  error: string | null;
}

export interface StreamHost {
  context: Context;
  now: () => string;
  push: (agentId: string, conversationId: string, events: ChatEvent[]) => void;
  view: (engine: Pick<ChatEngine, "agent" | "model">) => ChatEngineView;
  chat: (agentId: string, conversationId: string) => Promise<{ store: AgentStore; chat: Conversation }>;
  saveMode: (agentId: string, conversationId: string, modeId: string, acpAgent?: string) => Promise<void>;
  saveEngineModel?: (agentId: string, conversationId: string, model: string, effort: string | null, acpAgent?: string) => Promise<void>;
  saveCost?: (agentId: string, conversationId: string, costSoFar: number, acpAgent?: string) => Promise<void>;
  remember: (live: Live) => void;
}

export const kindOf = (call: Call): { tool_kind?: string } => (call.toolKind ? { tool_kind: call.toolKind } : {});

export const metaOf = (call: Call): { tool_kind?: string; tool_name?: string } => ({
  ...(call.toolKind ? { tool_kind: call.toolKind } : {}),
  ...(call.toolName ? { tool_name: call.toolName } : {}),
});

function locationArgsOf(locations: readonly acp.ToolCallLocation[] | null | undefined): Record<string, unknown> | null {
  const path = locations?.find((l) => typeof l.path === "string" && l.path.trim())?.path.trim();
  return path ? { path } : null;
}

export const hasArgs = (args: unknown): boolean => args !== undefined && args !== null && !(typeof args === "object" && Object.keys(args).length === 0);

function blockText(block: acp.ContentBlock): string {
  if (block.type === "text") return block.text;
  if (block.type === "resource_link") return block.title ? `${block.title} (${block.uri})` : block.uri;
  if (block.type === "resource") {
    return "text" in block.resource && typeof block.resource.text === "string" ? block.resource.text : block.resource.uri;
  }
  return `[${block.type}]`;
}

export function contentOutput(content: acp.ToolCallContent[] | null | undefined): string {
  return (content ?? [])
    .map((c) => {
      if (c.type === "diff") {
        const lines = (text: string) => text.replace(/\n$/, "").split("\n");
        const old = c.oldText ? lines(c.oldText).map((l) => `-${l}`) : [];
        const now = c.newText ? lines(c.newText).map((l) => `+${l}`) : [];
        return [`--- ${c.path}`, `+++ ${c.path}`, ...old, ...now].join("\n");
      }
      if (c.type === "terminal") return `(terminal ${c.terminalId})`;
      if (c.type === "session") return `(session ${c.sessionId})`;
      return blockText(c.content);
    })
    .join("\n");
}

export function rawText(raw: unknown): string {
  if (raw === undefined || raw === null) return "";
  return typeof raw === "string" ? raw : JSON.stringify(raw, null, 2);
}

const PLAN_STATUS_MARK: Partial<Record<string, string>> = {
  completed: "[x]",
  done: "[x]",
  in_progress: "[~]",
  pending: "[ ]",
  not_started: "[ ]",
  skipped: "[-]",
  cancelled: "[-]",
  canceled: "[-]",
  failed: "[!]",
};

export function planText(entries: readonly acp.PlanEntry[]): string {
  return entries
    .flatMap((e) => {
      const text = e.content.replace(/\s+/g, " ").trim();
      if (!text) return [];
      const mark = PLAN_STATUS_MARK[e.status] ?? "[ ]";
      return [`${mark} ${text}`];
    })
    .join("\n");
}

export class Stopped extends Error {}

export function unlessStopped<T>(work: Promise<T>, signal: AbortSignal, waitMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopped = () => {
      timer = setTimeout(() => reject(new Stopped("the agent did not stop when asked")), waitMs);
    };
    if (signal.aborted) stopped();
    else signal.addEventListener("abort", stopped, { once: true });
    work.then(resolve, reject).finally(() => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stopped);
    });
  });
}

export function stopNote(reason: acp.StopReason): string | null {
  if (reason === "refusal") return "the agent refused to continue";
  if (reason === "max_tokens") return "the agent's answer hit its length limit";
  if (reason === "max_turn_requests") return "the agent stopped after its most steps in one turn";
  return null;
}

function queueWrite(turn: Turn, work: () => Promise<void>): void {
  turn.writeChain = turn.writeChain.then(work, work);
}

export async function writeCall(
  host: StreamHost,
  store: AgentStore,
  chat: Conversation,
  id: string,
  call: Call,
  failed: boolean,
  output: string,
  at: string,
): Promise<void> {
  const timestamp = Date.parse(at);
  const content = [
    ...(call.thoughtBefore ? [{ type: "thinking", thinking: call.thoughtBefore }] : []),
    ...(call.textBefore ? [{ type: "text", text: call.textBefore }] : []),
    { type: "toolCall", id, name: call.name, arguments: call.args ?? {}, ...metaOf(call) },
  ];
  const result = [{ type: "text", text: output }];
  const entries: Array<{ kind: "pi.assistant" | "pi.tool-result"; message: Record<string, unknown> }> = [
    ...(call.textBeforeThought
      ? [{ kind: "pi.assistant" as const, message: { role: "assistant", content: [{ type: "text", text: call.textBeforeThought }], timestamp } }]
      : []),
    { kind: "pi.assistant", message: { role: "assistant", content, timestamp } },
    { kind: "pi.tool-result", message: { role: "toolResult", toolCallId: id, toolName: call.name, content: result, isError: failed, timestamp } },
  ];
  await store.appendEntries(chat, entries, null, host.context);
}

function flushCompletedCalls(host: StreamHost, live: Live, turn: Turn): void {
  for (const [id, call] of turn.calls.entries()) {
    if (!call.done) break;
    if (call.persisted) continue;
    call.persisted = true;
    const at = call.completedAt ?? host.now();
    queueWrite(turn, () =>
      host.chat(live.agentId, live.conversationId).then(({ store, chat }) => writeCall(host, store, chat, id, call, call.failed === true, call.output, at)),
    );
  }
}

export function completeCall(
  host: StreamHost,
  live: Live,
  turn: Turn,
  id: string,
  call: Call,
  failed: boolean,
  raw: string,
  latestContent = "",
  cancelled = false,
): void {
  call.done = true;
  call.failed = failed;
  const output = latestContent || raw || call.output || (cancelled ? "the tool was cancelled" : failed ? "the tool failed" : "done");
  call.output = output;
  const at = host.now();
  call.completedAt = at;
  const result = [{ type: "text", text: output }];
  host.push(live.agentId, live.conversationId, [
    { kind: "step", step: { kind: "call", name: call.name, args: call.args, id, at, ...metaOf(call) } },
    { kind: "step", step: { kind: "result", id, output: result, failed } },
  ]);
  flushCompletedCalls(host, live, turn);
}

function recordPlanUpdate(host: StreamHost, live: Live, turn: Turn, entries: readonly acp.PlanEntry[], now: string): void {
  const text = planText(entries);
  if (!text) return;
  const call: Call = {
    name: "plan",
    toolName: "plan",
    args: {},
    textBeforeThought: turn.textBeforeThought,
    textBefore: turn.text,
    thoughtBefore: turn.thought,
    output: text,
    done: false,
    persisted: false,
    completedAt: null,
  };
  if (turn.text) host.push(live.agentId, live.conversationId, [{ kind: "step", step: { kind: "assistant", text: turn.text, at: turn.at ?? now } }]);
  turn.textBeforeThought = "";
  turn.text = "";
  turn.thought = "";
  turn.at = null;
  const id = `plan-${turn.id}-${++turn.planSeq}`;
  turn.calls.set(id, call);
  completeCall(host, live, turn, id, call, false, text, text);
}

function addUsage(acc: acp.Usage | null, next: acp.Usage): acp.Usage {
  const sum = (a: number | null | undefined, b: number | null | undefined): number => (a ?? 0) + (b ?? 0);
  return {
    totalTokens: sum(acc?.totalTokens, next.totalTokens),
    inputTokens: sum(acc?.inputTokens, next.inputTokens),
    outputTokens: sum(acc?.outputTokens, next.outputTokens),
    cachedReadTokens: sum(acc?.cachedReadTokens, next.cachedReadTokens),
    cachedWriteTokens: sum(acc?.cachedWriteTokens, next.cachedWriteTokens),
    thoughtTokens: sum(acc?.thoughtTokens, next.thoughtTokens),
  };
}

export async function finishTurn(
  host: StreamHost,
  live: Live,
  store: AgentStore,
  chat: Conversation,
  turn: Turn,
  usage: acp.Usage | null,
  engine: ChatEngine,
): Promise<string> {
  await turn.writeChain;
  for (const [id, call] of turn.calls.entries()) {
    if (call.persisted) continue;
    if (!call.done) {
      call.done = true;
      call.failed = true;
      call.output = call.output || "the tool did not finish";
      call.completedAt = host.now();
      host.push(live.agentId, live.conversationId, [
        { kind: "step", step: { kind: "call", name: call.name, args: call.args, id, at: call.completedAt, ...metaOf(call) } },
        { kind: "step", step: { kind: "result", id, output: [{ type: "text", text: call.output }], failed: true } },
      ]);
    }
    call.persisted = true;
    await writeCall(host, store, chat, id, call, call.failed === true, call.output, call.completedAt ?? host.now());
  }
  const at = host.now();
  const entries: Array<{ kind: "pi.assistant" | "pi.tool-result"; message: Record<string, unknown> }> = [];
  const textBeforeThought = turn.textBeforeThought;
  turn.textBeforeThought = "";
  if (textBeforeThought) {
    entries.push({ kind: "pi.assistant", message: { role: "assistant", content: [{ type: "text", text: textBeforeThought }], timestamp: Date.parse(at) } });
  }
  const words = turn.text;
  const thought = turn.thought;
  turn.text = "";
  turn.thought = "";
  if (words || thought) {
    const content = [...(thought ? [{ type: "thinking", thinking: thought }] : []), ...(words ? [{ type: "text", text: words }] : [])];
    const message = { role: "assistant", content, timestamp: Date.parse(turn.at ?? at) };
    entries.push({ kind: "pi.assistant", message });
    host.push(
      live.agentId,
      live.conversationId,
      messageSteps(message, turn.at ?? at).map((step) => ({ kind: "step", step })),
    );
  }
  const add: UsageAdd | null =
    usage || turn.cost
      ? {
          input: usage?.inputTokens ?? 0,
          output: usage?.outputTokens ?? 0,
          cacheRead: usage?.cachedReadTokens ?? 0,
          cacheWrite: usage?.cachedWriteTokens ?? 0,
          reasoning: usage?.thoughtTokens ?? 0,
          cost: turn.cost,
        }
      : null;
  if (entries.length || add)
    await store.appendEntries(chat, entries, add ? { model: `acp:${engine.agent}/${turn.model ?? engine.model}`, add } : null, host.context);
  return words;
}

function configValue(options: acp.SessionConfigOption[], category: string): string | null {
  const option = options.find((o) => o.category === category);
  return option?.type === "select" ? option.currentValue : null;
}

function syncModeOption(options: acp.SessionConfigOption[], modeId: string): acp.SessionConfigOption[] {
  return options.map((o) => (o.category === "mode" && o.type === "select" ? { ...o, currentValue: modeId } : o));
}

export function applySessionNotification(host: StreamHost, live: Live, n: acp.SessionNotification): void {
  const u = n.update;
  const push = (events: ChatEvent[]) => host.push(live.agentId, live.conversationId, events);
  switch (u.sessionUpdate) {
    case "current_mode_update":
      if (live.modes) live.modes = { ...live.modes, currentModeId: u.currentModeId };
      live.configOptions = syncModeOption(live.configOptions, u.currentModeId);
      if (!live.configuring) {
        if (live.pendingModeSync) {
          if (u.currentModeId !== live.pendingModeSync) return;
          live.pendingModeSync = null;
        }
        void host.saveMode(live.agentId, live.conversationId, u.currentModeId, live.agent).catch(() => {});
        push([{ kind: "device", mode: u.currentModeId }]);
      }
      return;
    case "available_commands_update":
      live.commands = u.availableCommands;
      host.remember(live);
      push([{ kind: "device", engine: host.view({ agent: live.agent, model: live.model }) }]);
      return;
    case "config_option_update": {
      live.configOptions = u.configOptions;
      const mode = configValue(u.configOptions, "mode");
      if (mode && live.modes) live.modes = { ...live.modes, currentModeId: mode };
      let forwardMode = mode;
      if (!live.configuring) {
        const model = configValue(u.configOptions, "model");
        const effortRaw = configValue(u.configOptions, "thought_level");
        const nextEffort = effortRaw === "default" ? null : (effortRaw ?? live.effort);
        const nextModel = model ?? live.model;
        if (nextModel !== live.model || nextEffort !== live.effort) {
          live.model = nextModel;
          live.effort = nextEffort;
          void host.saveEngineModel?.(live.agentId, live.conversationId, live.model, live.effort, live.agent).catch(() => {});
        }
        if (mode) {
          if (live.pendingModeSync && mode !== live.pendingModeSync) {
            forwardMode = null;
          } else {
            if (live.pendingModeSync === mode) live.pendingModeSync = null;
            void host.saveMode(live.agentId, live.conversationId, mode, live.agent).catch(() => {});
          }
        }
      }
      host.remember(live);
      push([
        { kind: "device", ...(forwardMode && !live.configuring ? { mode: forwardMode } : {}), engine: host.view({ agent: live.agent, model: live.model }) },
      ]);
      return;
    }
  }
  if (u.sessionUpdate === "usage_update" && (live.loading || !live.turn)) {
    if (u.cost?.currency === "USD") live.costSoFar = u.cost.amount;
    return;
  }
  // Outside (ACP): loading a session replays its history as updates, and loki has it already.
  if (live.loading) return;
  const adapter = adapterFor(live.agent);
  const turn = live.turn;
  if (!turn) return;
  const now = host.now();
  switch (u.sessionUpdate) {
    case "agent_message_chunk":
      if (u.content.type !== "text" || !u.content.text) return;
      turn.at ??= now;
      turn.text += u.content.text;
      push([{ kind: "step", step: { kind: "assistant", text: u.content.text, at: now, chunk: true } }]);
      return;
    case "agent_thought_chunk":
      if (u.content.type !== "text" || !u.content.text) return;
      if (turn.text) {
        push([{ kind: "step", step: { kind: "assistant", text: turn.text, at: turn.at ?? now } }]);
        turn.textBeforeThought = turn.textBeforeThought ? `${turn.textBeforeThought}\n\n${turn.text}` : turn.text;
        turn.text = "";
        turn.at = null;
      }
      turn.thought += u.content.text;
      push([{ kind: "step", step: { kind: "thinking", text: u.content.text, at: now, chunk: true } }]);
      return;
    case "tool_call": {
      const toolName = adapter.toolNameOf(u, live.mcpServers);
      const rawArgs = hasArgs(u.rawInput) ? u.rawInput : (locationArgsOf(u.locations) ?? u.rawInput ?? {});
      const latestContent = contentOutput(u.content);
      const call: Call = {
        name: u.title || toolName || u.kind || "tool",
        ...(toolName ? { toolName } : {}),
        args: rawArgs,
        ...(u.kind ? { toolKind: u.kind } : {}),
        textBeforeThought: turn.textBeforeThought,
        textBefore: turn.text,
        thoughtBefore: turn.thought,
        output: latestContent,
        done: false,
        persisted: false,
        completedAt: null,
      };
      if (turn.text) push([{ kind: "step", step: { kind: "assistant", text: turn.text, at: turn.at ?? now } }]);
      turn.textBeforeThought = "";
      turn.text = "";
      turn.thought = "";
      turn.at = null;
      turn.calls.set(u.toolCallId, call);
      const status: string | undefined = u.status;
      if (status === "completed" || status === "failed" || status === "cancelled")
        completeCall(host, live, turn, u.toolCallId, call, status !== "completed", rawText(u.rawOutput), latestContent, status === "cancelled");
      else if (status === "in_progress" || hasArgs(call.args)) {
        push([{ kind: "step", step: { kind: "call", name: call.name, args: call.args, id: u.toolCallId, at: now, ...metaOf(call) } }]);
      }
      return;
    }
    case "tool_call_update": {
      const call = turn.calls.get(u.toolCallId);
      if (!call || call.done) return;
      const toolName = adapter.toolNameOf(u, live.mcpServers);
      if (toolName) call.toolName = toolName;
      if (u.title) call.name = u.title;
      else if (toolName && (call.name === "tool" || call.name === call.toolKind)) call.name = toolName;
      if (u.kind) call.toolKind = u.kind;
      if (u.rawInput !== undefined && u.rawInput !== null && (hasArgs(u.rawInput) || !hasArgs(call.args))) call.args = u.rawInput;
      if (!hasArgs(call.args)) {
        const loc = locationArgsOf(u.locations);
        if (loc) call.args = loc;
      }
      const latestContent = contentOutput(u.content);
      if (latestContent) call.output = latestContent;
      const status: string | null | undefined = u.status;
      if (status === "completed" || status === "failed" || status === "cancelled")
        completeCall(host, live, turn, u.toolCallId, call, status !== "completed", rawText(u.rawOutput), latestContent, status === "cancelled");
      else if (status === "in_progress" || ((u.title || u.name || u.rawInput !== undefined || u.locations?.length) && hasArgs(call.args))) {
        push([{ kind: "step", step: { kind: "call", name: call.name, args: call.args, id: u.toolCallId, at: now, ...metaOf(call) } }]);
      }
      return;
    }
    case "plan":
      recordPlanUpdate(host, live, turn, u.entries, now);
      return;
    case "plan_update":
      if (u.plan.type === "items") recordPlanUpdate(host, live, turn, u.plan.entries, now);
      return;
    case "plan_removed":
      return;
    case "token_usage":
      if (u.model) turn.model = u.model;
      turn.usage = addUsage(turn.usage, u.usage);
      return;
    case "usage_update": {
      const model = adapter.usageModelOf(u);
      if (model) turn.model = model;
      if (u.cost?.currency === "USD") {
        // Outside (ACP): an agent reports its session's running total; a total below the last one is a restarted agent's, all of it new.
        turn.cost += u.cost.amount >= live.costSoFar ? u.cost.amount - live.costSoFar : u.cost.amount;
        live.costSoFar = u.cost.amount;
        void host.saveCost?.(live.agentId, live.conversationId, live.costSoFar, live.agent).catch(() => {});
      }
      return;
    }
    case "compaction_summary_chunk":
      turn.compaction += blockText(u.content);
      return;
    case "compaction_update": {
      if (u.status === "in_progress") {
        turn.compaction = "";
        push([{ kind: "step", step: { kind: "compaction", state: "running", detail: null, at: now } }]);
        return;
      }
      if (u.status === "completed") {
        const fromBlocks = u.summary?.map(blockText).join("") ?? "";
        const summary = (fromBlocks || turn.compaction).trim();
        turn.compaction = "";
        push([{ kind: "step", step: { kind: "compaction", state: "done", detail: summary || null, at: now } }]);
        queueWrite(turn, () =>
          host.chat(live.agentId, live.conversationId).then(({ store, chat }) =>
            store.appendEntries(
              chat,
              [
                {
                  kind: "pi.compaction",
                  message: {
                    role: "assistant",
                    content: [{ type: "text", text: summary ? `<summary>\n${summary}\n</summary>` : "" }],
                    timestamp: Date.parse(now),
                  },
                },
              ],
              null,
              host.context,
            ),
          ),
        );
        return;
      }
      if (u.status === "failed" || u.status === "cancelled") {
        turn.compaction = "";
        push([{ kind: "step", step: { kind: "compaction", state: u.status === "failed" ? "failed" : "ended", detail: u.error ?? null, at: now } }]);
      }
      return;
    }
    case "notice":
      if (u.severity === "error") {
        const message = u.description ? `${u.title}: ${u.description}` : u.title;
        push([{ kind: "error", message }]);
      }
      return;
    default:
      return;
  }
}
