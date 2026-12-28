import type { Context } from "@earendil-works/chord/context";
import type { Conversation } from "@earendil-works/pi-durable";
import type * as acp from "@agentclientprotocol/sdk/unstable";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { isQuestionDismissed } from "../../core/attention/content.ts";
import { canonicalToolName, contentText, switchedMark } from "../../core/harness.ts";
import { NEVER_ALWAYS_TOOLS, type ChatEvent } from "../../core/attention/model.ts";
import type { ImageNamer } from "../../core/attention/pi-steps.ts";
import { acpModeFor, effectivePermissionMode, looserThan, lokiModeOf, type PermissionMode } from "../../core/chat-links.ts";
import { messageOf } from "../../core/errors.ts";
import { Listeners } from "../../core/listeners.ts";
import type { ChatState, PayloadOf } from "../../core/frames.ts";
import type { ChatEngineView, ModelEntry } from "../../core/models.ts";
import { NEVER_ASK, type Approvals } from "../approvals.ts";
import { acpSwitchReminder, pendingSwitchView, priorThreadRowCount, type Delivery } from "../engine.ts";
import type { ChatHistory } from "../history-tools.ts";
import { AgentInfoDoc, type AgentStore, type ChatEngine, type ChatInfo } from "../kernel/index.ts";
import type { StoreManager } from "../kernel/stores.ts";
import type { EnginesView } from "../../core/frame-types.ts";
import { adapterFor, mcpServerFromTool } from "./adapter.ts";
import { LOKI_TOOLS_SERVER, LokiTools } from "./loki-tools.ts";
import type { AcpAgentConfig } from "./agents.ts";
import { AcpCatalog, selectOptions, SIGNED_OUT } from "./catalog.ts";
import { AcpProcess } from "./process.ts";
import type { ModRegistry } from "../mods/registry.ts";
import { decodeFormElicitationAnswers, formElicitationToQuestions } from "./elicitation.ts";
import { isRecord } from "../tool-kinds.ts";
import {
  Stopped,
  applySessionNotification,
  finishTurn,
  stopNote,
  unlessStopped,
  type AcpModelState,
  type Live,
  type StreamHost,
  type Turn,
  type TurnOutcome,
} from "./stream.ts";

function parseSessionModelState(response: unknown): AcpModelState | null {
  if (!isRecord(response) || !isRecord(response.models)) return null;
  const { currentModelId, availableModels } = response.models;
  if (typeof currentModelId !== "string" || !currentModelId || !Array.isArray(availableModels)) return null;
  const parsed: AcpModelState["availableModels"] = [];
  for (const raw of availableModels) {
    if (!isRecord(raw) || typeof raw.modelId !== "string" || !raw.modelId || typeof raw.name !== "string" || !raw.name) continue;
    parsed.push({
      modelId: raw.modelId,
      name: raw.name,
      ...(typeof raw.description === "string" ? { description: raw.description } : {}),
    });
  }
  return { currentModelId, availableModels: parsed };
}

function finiteCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

// Outside (ACP): SDK 2.16.1 dropped `usage` from `PromptResponse` in favor of `token_usage` updates, while older agents still send it.
function legacyPromptUsage(response: acp.PromptResponse): acp.Usage | null {
  const raw: unknown = Reflect.get(response, "usage");
  if (!isRecord(raw)) return null;
  const totalTokens = finiteCount(raw.totalTokens);
  if (totalTokens === undefined) return null;
  return {
    totalTokens,
    inputTokens: finiteCount(raw.inputTokens),
    outputTokens: finiteCount(raw.outputTokens),
    cachedReadTokens: finiteCount(raw.cachedReadTokens),
    cachedWriteTokens: finiteCount(raw.cachedWriteTokens),
    thoughtTokens: finiteCount(raw.thoughtTokens),
  };
}

const SIGN_IN_WAIT_MS = 10 * 60_000;
const STOP_WAIT_MS = 10_000;
const MODE_WAIT_MS = 1_500;
const PROBE_SESSION_TIMEOUT_MS = 10_000;

function isCancelledError(error: unknown): boolean {
  if (error instanceof Error && error.name === "AbortError") return true;
  return typeof error === "object" && error !== null && "code" in error && error.code === -32800;
}

export interface AcpChatsDeps {
  stores: StoreManager;
  approvals: Approvals;
  context: Context;
  agents: () => AcpAgentConfig[];
  systemPrompt?: (agentId: string, withTools: boolean) => string | null;
  mods?: Pick<ModRegistry, "renderSections" | "transformMessage">;
  history?: ChatHistory;
  homeDir: string;
  nameImage?: ImageNamer;
  clientVersion?: string;
  mcpServers?: (agentId: string, conversationId: string, engineEnv?: Record<string, string>, acpAgentId?: string) => Promise<acp.McpServer[]>;
  openUrl?: (url: string) => void;
  allowedTools?: (agentId: string) => string[];
  passServer?: (agentId: string, conversationId: string, tools: readonly string[]) => acp.McpServer | null;
  forgetChat?: (agentId: string, conversationId: string) => void;
  forgetChatAgent?: (agentId: string, conversationId: string, acpAgentId: string) => void;
  forgetAgent?: (agentId: string) => void;
  report?: (message: string) => void;
  stopWaitMs?: number;
  modeWaitMs?: number;
  probeWaitMs?: number;
  configFile?: string;
  cacheFile?: string;
  now?: () => Date;
}

export interface PassRun {
  agentId: string;
  chatId: string;
  title: string;
  engine: ChatEngine;
  cwd: string;
  instructions: string;
  tools: readonly string[];
  prompt: string;
  timeoutMs: number;
}

const key = (agentId: string, conversationId: string) => `${agentId}\u0000${conversationId}`;
const slot = (agentId: string, conversationId: string, acpAgent: string) => `${agentId}\u0000${conversationId}\u0000${acpAgent}`;

export class AcpChats {
  private push: (agentId: string, conversationId: string, events: ChatEvent[]) => void = () => {};
  private readonly live = new Map<string, Live>();
  private readonly deferred = new Map<string, Live>();
  private readonly deferredSessions = new Set<string>();
  private readonly pendingRuns = new Map<string, number>();
  private readonly bySession = new Map<string, Live>();
  private readonly opening = new Map<string, Live>();
  /** Updates for a session loki has not registered yet (they can arrive with its `session/new` answer), replayed once it has. */
  private readonly early = new Map<string, acp.SessionNotification[]>();
  private readonly registering = new Map<string, Array<(live: Live) => void>>();
  private readonly processes = new Map<string, AcpProcess>();
  private readonly catalog: AcpCatalog;
  private readonly modelChangeListeners = new Listeners();
  private readonly stopWaitMs: number;
  private readonly modeWaitMs: number;
  private readonly probeWaitMs: number;
  private readonly deps: AcpChatsDeps;

  constructor(deps: AcpChatsDeps) {
    this.deps = deps;
    this.stopWaitMs = deps.stopWaitMs ?? STOP_WAIT_MS;
    this.modeWaitMs = deps.modeWaitMs ?? MODE_WAIT_MS;
    this.probeWaitMs = deps.probeWaitMs ?? PROBE_SESSION_TIMEOUT_MS;
    this.catalog = new AcpCatalog({
      agents: deps.agents,
      configFile: deps.configFile,
      cacheFile: deps.cacheFile,
      onChange: () => this.modelChangeListeners.emit(),
    });
  }

  onModelsChange(listener: () => void): () => void {
    return this.modelChangeListeners.add(listener);
  }

  private streamHost(): StreamHost {
    return {
      context: this.deps.context,
      now: () => this.now(),
      push: (agentId, conversationId, events) => this.push(agentId, conversationId, events),
      view: (engine) => this.view(engine),
      chat: (agentId, conversationId) => this.chat(agentId, conversationId),
      saveMode: async (agentId, conversationId, modeId, acpAgent) => {
        const { store, info } = await this.chat(agentId, conversationId);
        if (info.engine?.kind !== "acp" || (acpAgent && info.engine.agent !== acpAgent)) return;
        await store.updateChat(conversationId, { mode: modeId }, this.deps.context);
      },
      saveEngineModel: async (agentId, conversationId, model, effort, acpAgent) => {
        const { store, info } = await this.chat(agentId, conversationId);
        if (info.engine?.kind === "acp" && (!acpAgent || info.engine.agent === acpAgent)) {
          await store.updateChat(conversationId, { engine: { ...info.engine, model, effort } }, this.deps.context);
        }
      },
      saveCost: async (agentId, conversationId, costSoFar, acpAgent) => {
        const { store, info } = await this.chat(agentId, conversationId);
        if (info.engine?.kind === "acp" && (!acpAgent || info.engine.agent === acpAgent)) {
          await store.updateChat(conversationId, { engine: { ...info.engine, cost_so_far: costSoFar } }, this.deps.context);
        }
      },
      remember: (live) => this.remember(live),
    };
  }

  private rememberOffered(
    agent: string,
    state: {
      configOptions: readonly acp.SessionConfigOption[];
      modes: acp.SessionModeState | null;
      models: AcpModelState | null;
      commands: readonly acp.AvailableCommand[];
      model: string | null;
    },
  ): void {
    const known = this.catalog.offeredBy(agent);
    const modeOption = state.configOptions.find((o) => o.category === "mode");
    const modelOption = state.configOptions.find((o) => o.category === "model");
    const effortOption = state.configOptions.find((o) => o.category === "thought_level");
    const efforts = { ...known?.efforts };
    if (effortOption?.type === "select") {
      const levels = selectOptions(effortOption)
        .map((o) => o.value)
        .filter((v) => v !== "default");
      for (const model of new Set([modelOption?.type === "select" ? modelOption.currentValue : null, state.model])) if (model) efforts[model] = levels;
    }
    const optionModels = selectOptions(modelOption);
    const models = optionModels.length
      ? optionModels
      : (state.models?.availableModels.map((m) => ({ value: m.modelId, name: m.name, description: m.description ?? null })) ?? []);
    const modes = state.modes
      ? state.modes.availableModes.map((m) => ({ id: m.id, name: m.name, description: m.description ?? null }))
      : selectOptions(modeOption).map((o) => ({ id: o.value, name: o.name, description: o.description }));
    this.catalog.offer(agent, {
      models: models.length ? models : (known?.models ?? []),
      modes: modes.length ? modes : (known?.modes ?? []),
      commands: state.commands.length
        ? state.commands.map((c) => ({ name: c.name, description: c.description, hint: c.input?.hint ?? null }))
        : (known?.commands ?? []),
      ...(Object.keys(efforts).length ? { efforts } : {}),
    });
  }

  private remember(live: Live): void {
    this.rememberOffered(live.agent, live);
  }

  engines(): EnginesView {
    return this.catalog.engines();
  }

  setEngine(agent: AcpAgentConfig): Promise<EnginesView> {
    this.catalog.set(agent);
    this.restart(agent.id);
    return Promise.resolve(this.catalog.engines());
  }

  removeEngine(id: string): Promise<EnginesView> {
    this.catalog.remove(id);
    this.restart(id);
    return Promise.resolve(this.catalog.engines());
  }

  async checkEngine(id: string): Promise<EnginesView> {
    const config = this.agent(id);
    if (!config) throw new Error(`no ACP agent named ${id}; add it in Settings`);
    const probed: { configOptions: acp.SessionConfigOption[] | null; commands: acp.AvailableCommand[] } = {
      configOptions: null,
      commands: [],
    };
    const probe = new AcpProcess(
      config,
      {
        update: ({ update }) => {
          if (update.sessionUpdate === "config_option_update") probed.configOptions = update.configOptions;
          else if (update.sessionUpdate === "available_commands_update") probed.commands = update.availableCommands;
        },
        permission: () => Promise.resolve({ outcome: { outcome: "cancelled" } }),
        elicit: () => Promise.resolve({ action: "cancel" }),
        log: (line) => this.deps.report?.(`${id}: ${line}`),
      },
      undefined,
      this.deps.clientVersion,
    );
    try {
      const caps = await probe.capabilities();
      if (caps.sessionCapabilities?.close && !config.auth_method) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const opened = await Promise.race([
            probe.newSession({ cwd: this.deps.homeDir, mcpServers: [] }),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error(`${config.name} did not open a probe session in time`)), this.probeWaitMs);
              timer.unref();
            }),
          ]).finally(() => clearTimeout(timer));
          try {
            this.rememberOffered(id, {
              configOptions: probed.configOptions ?? opened.configOptions ?? [],
              modes: opened.modes ?? null,
              models: parseSessionModelState(opened),
              commands: probed.commands,
              model: null,
            });
            this.catalog.went(id, { status: "ready", detail: null });
          } finally {
            await probe.closeSession({ sessionId: opened.sessionId }).catch(() => {});
          }
        } catch (probeError) {
          const detail = probe.failure(probeError).message;
          if (SIGNED_OUT.test(detail)) this.catalog.went(id, { status: "failed", detail });
          else if (this.catalog.healthOf(id)?.status !== "ready") {
            this.catalog.went(id, { status: "started", detail: "it starts; sign-in shows on the first message" });
          }
        }
      } else if (this.catalog.healthOf(id)?.status !== "ready") {
        this.catalog.went(id, { status: "started", detail: "it starts; sign-in shows on the first message" });
      }
    } catch (error) {
      this.catalog.went(id, { status: "failed", detail: probe.failure(error).message });
    } finally {
      await probe.close();
    }
    return this.catalog.engines();
  }

  /** Moves the chat's idle live ACP session aside while a cross-harness switch is staged so cancellation can restore it losslessly. */
  defer(agentId: string, conversationId: string): void {
    const k = key(agentId, conversationId);
    const live = this.live.get(k);
    if (!live || live.turn) return;
    this.live.delete(k);
    if (live.sessionId) {
      this.bySession.delete(live.sessionId);
      this.deferredSessions.add(live.sessionId);
    }
    this.deferred.set(slot(agentId, conversationId, live.agent), live);
  }

  /** Restores a previously deferred ACP session when a pending switch cancels back to its origin harness. */
  restore(agentId: string, conversationId: string, acpAgent: string): void {
    const s = slot(agentId, conversationId, acpAgent);
    const live = this.deferred.get(s);
    if (!live) return;
    this.deferred.delete(s);
    if (live.sessionId) {
      this.deferredSessions.delete(live.sessionId);
      this.bySession.set(live.sessionId, live);
    }
    this.live.set(key(agentId, conversationId), live);
  }

  /** Applies a stricter mode to a deferred origin session before cancelling back to it; throws if the mode does not take effect. */
  async applyDeferredMode(agentId: string, conversationId: string, acpAgent: string, modeId: string): Promise<void> {
    const live = this.deferred.get(slot(agentId, conversationId, acpAgent));
    if (!live?.sessionId) return;
    const proc = this.processes.get(live.agent);
    if (!proc || live.epoch !== proc.epoch()) return;
    await this.applyMode(live, modeId);
    if (this.currentMode(live) !== modeId) {
      throw new Error(
        `${this.catalog.view({ agent: live.agent, model: live.model }).name} stayed in ${this.currentMode(live) ?? "unknown"} mode instead of ${modeId}`,
      );
    }
  }

  private async closeRemoteSession(agent: string, sessionId: string, expectedEpoch?: symbol | null): Promise<void> {
    const proc = this.processes.get(agent);
    if (!proc || (expectedEpoch !== undefined && expectedEpoch !== proc.epoch())) return;
    const caps = await proc.capabilities().catch(() => null);
    if (caps?.sessionCapabilities?.close) await proc.closeSession({ sessionId }).catch(() => {});
  }

  /** Closes a specific origin ACP session and revokes only that ACP agent's LokiTools bearer token. */
  async closeSession(agentId: string, conversationId: string, engine: ChatEngine): Promise<void> {
    const s = slot(agentId, conversationId, engine.agent);
    const deferredLive = this.deferred.get(s);
    const k = key(agentId, conversationId);
    const activeLive = this.live.get(k);
    const matched = deferredLive ?? (activeLive?.agent === engine.agent ? activeLive : undefined);
    if (deferredLive) this.deferred.delete(s);
    if (matched === activeLive) this.live.delete(k);
    const sessionId = matched?.sessionId ?? engine.session_id;
    if (sessionId) {
      this.bySession.delete(sessionId);
      this.deferredSessions.delete(sessionId);
      await this.closeRemoteSession(engine.agent, sessionId, matched ? matched.epoch : undefined);
    }
    this.deps.forgetChatAgent?.(agentId, conversationId, engine.agent);
  }

  async leave(agentId: string, conversationId: string): Promise<void> {
    const k = key(agentId, conversationId);
    const live = this.live.get(k);
    if (live) {
      this.abort(agentId, conversationId);
      const sessionId = live.sessionId;
      if (sessionId) {
        await this.closeRemoteSession(live.agent, sessionId, live.epoch);
        this.bySession.delete(sessionId);
      }
      this.live.delete(k);
    }
    const prefix = `${k}\u0000`;
    const closing: Array<Promise<void>> = [];
    for (const [s, d] of [...this.deferred]) {
      if (!s.startsWith(prefix)) continue;
      this.deferred.delete(s);
      if (d.sessionId) {
        this.deferredSessions.delete(d.sessionId);
        closing.push(this.closeRemoteSession(d.agent, d.sessionId, d.epoch));
      }
    }
    await Promise.all(closing);
    this.deps.forgetChat?.(agentId, conversationId);
  }

  forgetAgent(agentId: string): void {
    for (const [k, live] of [...this.live]) {
      if (live.agentId !== agentId) continue;
      this.abort(agentId, live.conversationId);
      if (live.sessionId) this.bySession.delete(live.sessionId);
      this.live.delete(k);
    }
    for (const [s, d] of [...this.deferred]) {
      if (d.agentId !== agentId) continue;
      if (d.sessionId) this.deferredSessions.delete(d.sessionId);
      this.deferred.delete(s);
    }
    this.deps.forgetAgent?.(agentId);
  }

  private restart(id: string): void {
    void this.processes.get(id)?.close();
    this.processes.delete(id);
  }

  view(engine: Pick<ChatEngine, "agent" | "model">): ChatEngineView {
    return this.catalog.view(engine);
  }

  private pushView(live: Live, engine: Pick<ChatEngine, "agent" | "model">, mode?: string): void {
    const view = this.catalog.view(engine);
    this.push(live.agentId, live.conversationId, [{ kind: "device", engine: view, ...(mode ? { mode } : {}) }]);
  }

  private currentMode(live: Live): string | null {
    if (live.modes) return live.modes.currentModeId;
    const option = live.configOptions.find((o) => o.category === "mode");
    return option?.type === "select" ? option.currentValue : null;
  }

  models(): ModelEntry[] {
    return this.catalog.models();
  }

  attach(push: (agentId: string, conversationId: string, events: ChatEvent[]) => void): void {
    this.push = push;
  }

  private now(): string {
    return (this.deps.now?.() ?? new Date()).toISOString();
  }

  agent(id: string): AcpAgentConfig | undefined {
    return this.catalog.agent(id);
  }

  private process(agent: string): AcpProcess {
    let proc = this.processes.get(agent);
    if (!proc) {
      const config = this.agent(agent);
      if (!config) throw new Error(`no ACP agent named ${agent}; add it in Settings`);
      proc = new AcpProcess(
        config,
        {
          update: (n) => this.update(n),
          permission: (r) => this.permission(r),
          elicit: (r) => this.elicit(agent, r),
          log: (line) => this.deps.report?.(`${agent}: ${line}`),
        },
        undefined,
        this.deps.clientVersion,
      );
      this.processes.set(agent, proc);
    }
    return proc;
  }

  private liveOf(agentId: string, conversationId: string, engine: ChatEngine): Live {
    let live = this.live.get(key(agentId, conversationId));
    if (live && live.agent !== engine.agent && !live.turn) {
      if (live.sessionId) this.bySession.delete(live.sessionId);
      live = undefined;
    }
    if (!live) {
      live = {
        agentId,
        conversationId,
        agent: engine.agent,
        model: engine.model,
        effort: engine.effort ?? null,
        sessionId: null,
        epoch: null,
        loading: false,
        configuring: false,
        preamble: null,
        turn: null,
        stop: null,
        queue: Promise.resolve(),
        sent: new Set(),
        modes: null,
        models: null,
        configOptions: [],
        commands: [],
        costSoFar: engine.cost_so_far ?? 0,
        pass: null,
      };
      this.live.set(key(agentId, conversationId), live);
    }
    return live;
  }

  private async chat(agentId: string, conversationId: string): Promise<{ store: AgentStore; chat: Conversation; info: Readonly<ChatInfo> }> {
    const store = await this.deps.stores.get(agentId);
    const chat = await store.chat(conversationId, this.deps.context);
    const info = chat ? await store.chatInfo(chat.id, this.deps.context) : undefined;
    if (!chat || !info) throw new Error(`no chat ${conversationId} for ${agentId}`);
    return { store, chat, info };
  }

  busy(agentId: string, conversationId: string): boolean {
    const k = key(agentId, conversationId);
    return (this.pendingRuns.get(k) ?? 0) > 0 || Boolean(this.live.get(k)?.turn) || this.deps.approvals.waitingIn(agentId, conversationId).length > 0;
  }

  async state(agentId: string, conversationId: string): Promise<ChatState> {
    const { store, chat, info } = await this.chat(agentId, conversationId);
    const candidate = this.live.get(key(agentId, conversationId));
    const live = candidate && info.engine?.kind === "acp" && candidate.agent === info.engine.agent ? candidate : undefined;
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- tsgolint 7.0.2005 calls this a no-op, but tsc needs it: agentSettings returns object, which has no fields to read.
    const settings = (await store.agentSettings(chat.id, this.deps.context)) as { cwd?: string } | undefined;
    const waiting = this.deps.approvals.waitingIn(agentId, conversationId).length > 0;
    const turn = live?.turn ?? null;
    const pendingSwitch = pendingSwitchView(info.pending_switch);
    return {
      agent_id: agentId,
      conversation_id: conversationId,
      loop: waiting ? "approval" : turn ? "running" : "idle",
      mode: info.mode ?? (live ? this.currentMode(live) : null),
      cwd: settings?.cwd ?? null,
      engine: info.engine?.kind === "acp" ? this.view(info.engine) : null,
      ...(turn?.text ? { streaming: { text: turn.text, at: turn.at } } : {}),
      pending_switch: pendingSwitch,
    };
  }

  send(p: PayloadOf<"chat_send">, engine: ChatEngine): void {
    const live = this.liveOf(p.agent_id, p.conversation_id, engine);
    if (p.send_id) {
      if (live.sent.has(p.send_id)) return;
      live.sent.add(p.send_id);
    }
    const text = [p.context, p.text.trim() ? p.text : null].filter((t): t is string => Boolean(t)).join("\n\n");
    void this.enqueue(live, text, p.images, { typed: p.text.trim() !== "" });
  }

  warm(agentId: string, conversationId: string, engine: ChatEngine): void {
    const live = this.liveOf(agentId, conversationId, engine);
    live.queue = live.queue
      .then(async () => {
        const stop = new AbortController();
        live.stop = stop;
        try {
          const { store, chat, info } = await this.chat(agentId, conversationId);
          if (info.engine?.kind === "acp" && info.engine.agent === live.agent)
            await unlessStopped(this.session(live, store, chat, info, info.engine, stop.signal), stop.signal, this.stopWaitMs);
        } finally {
          if (live.stop === stop) live.stop = null;
        }
      })
      .catch(() => {});
  }

  deliver(agentId: string, conversationId: string, text: string, engine: ChatEngine): Delivery {
    const ran = this.enqueue(this.liveOf(agentId, conversationId, engine), text, []);
    return {
      outcome: ran.then((r) => (r.error ? { status: "unanswered" as const, reason: r.error } : { status: "done" as const })),
    };
  }

  private enqueue(live: Live, text: string, images: PayloadOf<"chat_send">["images"], person?: { typed: boolean }): Promise<TurnOutcome> {
    const k = key(live.agentId, live.conversationId);
    this.pendingRuns.set(k, (this.pendingRuns.get(k) ?? 0) + 1);
    const ran = live.queue.then(async (): Promise<TurnOutcome> => {
      try {
        return await this.run(live, text, images, person);
      } catch (error: unknown) {
        return { text: "", error: messageOf(error) };
      } finally {
        const left = (this.pendingRuns.get(k) ?? 1) - 1;
        if (left <= 0) this.pendingRuns.delete(k);
        else this.pendingRuns.set(k, left);
      }
    });
    live.queue = ran.then(
      () => {},
      () => {},
    );
    return ran;
  }

  async runPass(p: PassRun): Promise<string> {
    const { context } = this.deps;
    const store = await this.deps.stores.get(p.agentId);
    const chat = (await store.chat(p.chatId, context)) ?? (await store.createChat(p.chatId, { title: p.title, hidden: true, agent: { cwd: p.cwd } }, context));
    const engine: ChatEngine = { ...p.engine, session_id: null };
    await store.updateChat(p.chatId, { engine }, context);
    const live = this.liveOf(p.agentId, p.chatId, engine);
    const ran = live.queue.then(async () => {
      if (live.sessionId) {
        const prev = live.sessionId;
        this.bySession.delete(prev);
        live.sessionId = null;
        await this.closeRemoteSession(live.agent, prev, live.epoch);
      }
      live.agent = engine.agent;
      live.model = engine.model;
      live.effort = engine.effort ?? null;
      live.pass = { instructions: p.instructions, tools: p.tools };
      try {
        return await this.run(live, p.prompt, []);
      } finally {
        live.pass = null;
        const sid = live.sessionId;
        live.sessionId = null;
        if (sid) {
          this.bySession.delete(sid);
          await this.closeRemoteSession(live.agent, sid, live.epoch);
        }
        const cur = (await store.chatInfo(chat.id, context).catch(() => null))?.engine;
        if (cur?.kind === "acp" && cur.session_id) {
          await store.updateChat(p.chatId, { engine: { ...cur, session_id: null } }, context).catch(() => {});
        }
      }
    });
    live.queue = ran.then(
      () => {},
      () => {},
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        this.abort(p.agentId, p.chatId);
        reject(new Error(`the pass did not finish within ${Math.round(p.timeoutMs / 1000)}s`));
      }, p.timeoutMs);
    });
    try {
      const outcome = await Promise.race([ran, late]);
      if (outcome.error) throw new Error(`the pass did not finish: ${outcome.error}`);
      return outcome.text;
    } finally {
      clearTimeout(timer);
    }
  }

  abort(agentId: string, conversationId: string): void {
    const live = this.live.get(key(agentId, conversationId));
    if (!live?.stop) return;
    live.stop.abort();
    if (live.sessionId)
      void this.process(live.agent)
        .cancel(live.sessionId)
        .catch(() => {});
  }

  async setMode(agentId: string, conversationId: string, modeId: string): Promise<void> {
    const { store, info } = await this.chat(agentId, conversationId);
    const live = this.live.get(key(agentId, conversationId));
    if (live && info.engine?.kind === "acp" && live.agent === info.engine.agent && live.sessionId && live.epoch === this.process(live.agent).epoch()) {
      if (!this.offersMode(live, modeId)) {
        throw new Error(`${this.catalog.view({ agent: live.agent, model: live.model }).name} does not offer mode ${modeId}`);
      }
      if (live.turn) {
        live.pendingModeSync = modeId;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const attempt = this.applyMode(live, modeId).then(
          () => "applied" as const,
          () => "deferred" as const,
        );
        const outcome = await Promise.race([
          attempt,
          new Promise<"deferred">((resolve) => {
            timer = setTimeout(() => resolve("deferred"), this.modeWaitMs);
          }),
        ]).finally(() => clearTimeout(timer));
        const isIdle = (x: Live) => !x.turn;
        if (outcome === "applied" && live.pendingModeSync === modeId) {
          live.pendingModeSync = null;
        } else if (
          outcome === "deferred" &&
          isIdle(live) &&
          live.pendingModeSync === modeId &&
          live.sessionId &&
          live.epoch === this.process(live.agent).epoch()
        ) {
          live.pendingModeSync = null;
          await this.applyMode(live, modeId).catch(() => {});
        }
      } else {
        live.pendingModeSync = null;
        await this.applyMode(live, modeId);
      }
    } else if (info.engine?.kind === "acp") {
      const offered = this.catalog.offeredBy(info.engine.agent)?.modes ?? [];
      if (offered.length > 0 && !offered.some((m) => m.id === modeId)) {
        throw new Error(`${this.catalog.view(info.engine).name} does not offer mode ${modeId}`);
      }
    }
    await store.updateChat(conversationId, { mode: modeId }, this.deps.context);
    this.push(agentId, conversationId, [{ kind: "device", mode: modeId }]);
  }

  async setModel(agentId: string, conversationId: string, model: string, effort: string | null = null): Promise<void> {
    const { info } = await this.chat(agentId, conversationId);
    const live = this.live.get(key(agentId, conversationId));
    if (!live || info.engine?.kind !== "acp" || live.agent !== info.engine.agent) return;
    const prevModel = live.model;
    const prevEffort = live.effort;
    live.model = model;
    live.effort = effort;
    if (live.turn) {
      live.pendingModelSync = true;
      this.pushView(live, { agent: live.agent, model });
      return;
    }
    if (live.sessionId && live.epoch === this.process(live.agent).epoch()) {
      try {
        await this.applyModel(live, model);
        await this.applyEffort(live, effort);
        this.remember(live);
      } catch (error) {
        live.model = prevModel;
        live.effort = prevEffort;
        throw error;
      }
    }
    this.pushView(live, { agent: live.agent, model });
  }

  commands(agentId: string, conversationId: string): acp.AvailableCommand[] {
    return this.live.get(key(agentId, conversationId))?.commands ?? [];
  }

  async close(): Promise<void> {
    await Promise.all([...this.processes.values()].map((p) => p.close()));
  }

  private offersMode(live: Live, modeId: string): boolean {
    if (live.modes?.availableModes.some((m) => m.id === modeId)) return true;
    const option = live.configOptions.find((o) => o.category === "mode" && o.type === "select");
    return option?.type === "select" ? selectOptions(option).some((o) => o.value === modeId) : false;
  }

  private async applyMode(live: Live, modeId: string): Promise<void> {
    if (!live.sessionId) return;
    const proc = this.process(live.agent);
    const syncLocal = (actual = modeId) => {
      if (live.modes) live.modes = { ...live.modes, currentModeId: actual };
      live.configOptions = live.configOptions.map((o) => (o.category === "mode" && o.type === "select" ? { ...o, currentValue: actual } : o));
    };
    if (live.modes?.availableModes.some((m) => m.id === modeId)) {
      if (live.modes.currentModeId === modeId) return;
      await proc.setMode(live.sessionId, modeId);
      syncLocal();
      return;
    }
    const option = live.configOptions.find((o) => o.category === "mode" && o.type === "select");
    if (option?.type === "select" && selectOptions(option).some((o) => o.value === modeId)) {
      if (option.currentValue === modeId) return;
      live.configOptions = (await proc.setConfigOption(live.sessionId, option.id, modeId)).configOptions;
      const nextOption = live.configOptions.find((o) => o.category === "mode" && o.type === "select");
      const actual = nextOption?.type === "select" ? nextOption.currentValue : null;
      if (actual && live.modes) live.modes = { ...live.modes, currentModeId: actual };
      return;
    }
    throw new Error(`${this.catalog.view({ agent: live.agent, model: live.model }).name} does not offer mode ${modeId}`);
  }

  private async applyModel(live: Live, model: string): Promise<void> {
    if (!live.sessionId) return;
    const option = live.configOptions.find((o) => o.category === "model" && o.type === "select");
    if (option?.type === "select") {
      const target = model === "default" ? (live.defaultModel ?? "default") : model;
      if (option.currentValue === target || !selectOptions(option).some((o) => o.value === target)) return;
      live.configOptions = (await this.process(live.agent).setConfigOption(live.sessionId, option.id, target)).configOptions;
      return;
    }
    if (!live.models) return;
    const target = model === "default" ? (live.defaultModel ?? live.models.currentModelId) : model;
    if (!target || live.models.currentModelId === target || !live.models.availableModels.some((m) => m.modelId === target)) return;
    await this.process(live.agent).setModel(live.sessionId, target);
    live.models = { ...live.models, currentModelId: target };
  }

  private async applyEffort(live: Live, effort: string | null): Promise<void> {
    if (!live.sessionId) return;
    const option = live.configOptions.find((o) => o.category === "thought_level" && o.type === "select");
    const target = effort ?? live.defaultEffort ?? null;
    if (option?.type !== "select" || !target || option.currentValue === target || !selectOptions(option).some((o) => o.value === target)) return;
    live.configOptions = (await this.process(live.agent).setConfigOption(live.sessionId, option.id, target)).configOptions;
  }

  private async session(
    live: Live,
    store: AgentStore,
    chat: Conversation,
    info: Readonly<ChatInfo>,
    engine: ChatEngine,
    signal?: AbortSignal,
    needsPreamble = false,
  ): Promise<{ sessionId: string; withLokiTools: boolean }> {
    const proc = this.process(live.agent);
    const caps = await proc.capabilities();
    if (live.sessionId && live.epoch === proc.epoch()) return { sessionId: live.sessionId, withLokiTools: live.withLokiTools ?? false };
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- tsgolint 7.0.2005 calls this a no-op, but tsc needs it: agentSettings returns object, which has no fields to read.
    const settings = (await store.agentSettings(chat.id, this.deps.context)) as { cwd?: string } | undefined;
    const cwd = settings?.cwd && existsSync(settings.cwd) ? settings.cwd : this.deps.homeDir;
    const takesPrompt = Boolean(caps.sessionCapabilities?.systemPrompt);
    const pass = live.pass;
    const servers = pass
      ? [this.deps.passServer && pass.tools.length ? this.deps.passServer(live.agentId, live.conversationId, pass.tools) : null].filter((m) => m !== null)
      : this.deps.mcpServers
        ? await this.deps.mcpServers(live.agentId, live.conversationId, this.agent(live.agent)?.env, live.agent)
        : [];
    const mcpServers = servers.filter((m) =>
      !("type" in m) ? true : m.type === "http" ? Boolean(caps.mcpCapabilities?.http) : m.type === "sse" ? Boolean(caps.mcpCapabilities?.sse) : false,
    );
    const withLokiTools = mcpServers.some((m) => m.name === LOKI_TOOLS_SERVER);
    if (pass && pass.tools.length > 0 && servers.length > 0 && !withLokiTools) {
      throw new Error("this agent does not support HTTP MCP servers, so it cannot run passes that need loki's tools");
    }
    const prompt = pass
      ? pass.instructions
      : [
          this.deps.systemPrompt?.(live.agentId, withLokiTools),
          ...((await this.deps.mods?.renderSections({ chatId: live.conversationId, agentId: live.agentId, agentName: await this.agentName(store), cwd })) ??
            []),
        ]
          .filter(Boolean)
          .join("\n\n") || null;
    const systemPrompt = prompt && takesPrompt ? { systemPrompt: { mode: "append" as const, content: [{ type: "text" as const, text: prompt }] } } : {};
    const allowedTools = pass ? LokiTools.named(pass.tools) : (this.deps.allowedTools?.(live.agentId) ?? []);
    const adapter = adapterFor(live.agent);
    const vendorMeta = adapter.sessionMeta({ allowedTools, pass: Boolean(pass) });
    const meta = vendorMeta ? { _meta: vendorMeta } : {};
    const opening = { cwd, mcpServers, ...systemPrompt, ...meta };
    if (live.sessionId) this.bySession.delete(live.sessionId);
    live.costSoFar = engine.cost_so_far ?? live.costSoFar;
    let opened: { sessionId: string; modes?: acp.SessionModeState | null; configOptions?: acp.SessionConfigOption[] | null } | null = null;
    if (engine.session_id) {
      if (caps.sessionCapabilities?.resume) {
        live.sessionId = engine.session_id;
        this.bySession.set(engine.session_id, live);
        live.loading = true;
        try {
          opened = { sessionId: engine.session_id, ...(await proc.resumeSession({ sessionId: engine.session_id, ...opening }, signal)) };
        } catch {
          this.bySession.delete(engine.session_id);
          live.sessionId = null;
          opened = null;
        } finally {
          live.loading = false;
        }
      } else if (caps.loadSession) {
        live.sessionId = engine.session_id;
        this.bySession.set(engine.session_id, live);
        live.loading = true;
        try {
          opened = { sessionId: engine.session_id, ...(await proc.loadSession({ sessionId: engine.session_id, ...opening }, signal)) };
        } catch {
          this.bySession.delete(engine.session_id);
          live.sessionId = null;
          opened = null;
        } finally {
          live.loading = false;
        }
      }
    }
    const assertActive = async (sid?: string): Promise<void> => {
      const owned = Boolean(live.pass) || this.live.get(key(live.agentId, live.conversationId)) === live;
      if (!signal?.aborted && owned) return;
      const id = sid ?? live.sessionId;
      live.sessionId = null;
      if (id) {
        this.bySession.delete(id);
        void this.closeRemoteSession(live.agent, id);
        const cur = (await store.chatInfo(chat.id, this.deps.context).catch(() => null))?.engine;
        if (cur?.kind === "acp" && cur.agent === engine.agent && cur.session_id === id) {
          await store.updateChat(live.conversationId, { engine: { ...cur, session_id: null } }, this.deps.context).catch(() => {});
        }
      }
      this.deps.forgetChatAgent?.(live.agentId, live.conversationId, live.agent);
      throw new Stopped("the turn was stopped");
    };
    const resumed = opened !== null;
    if (resumed && opened) await assertActive(opened.sessionId);
    if (!opened) {
      if (signal?.aborted) await assertActive();
      if (engine.session_id) {
        const note = "the agent could not pick up where this chat left off, so it starts afresh; it does not remember the messages above";
        this.push(live.agentId, live.conversationId, [{ kind: "error", message: note }]);
      }
      this.opening.set(live.agent, live);
      try {
        opened = await proc.newSession(opening, signal);
      } finally {
        if (this.opening.get(live.agent) === live) this.opening.delete(live.agent);
      }
      await assertActive(opened.sessionId);
      const now = (await store.chatInfo(chat.id, this.deps.context))?.engine;
      if (now?.kind === "acp" && now.agent === engine.agent)
        await store.updateChat(live.conversationId, { engine: { ...now, session_id: opened.sessionId, cost_so_far: 0 } }, this.deps.context);
    }
    await assertActive(opened.sessionId);
    const latestBeforeRegister = (await store.chatInfo(chat.id, this.deps.context)) ?? info;
    const wantedModel = latestBeforeRegister.engine?.kind === "acp" ? latestBeforeRegister.engine.model : live.model;
    const wantedEffort = latestBeforeRegister.engine?.kind === "acp" ? (latestBeforeRegister.engine.effort ?? null) : live.effort;
    let wanted = latestBeforeRegister.mode;
    live.sessionId = opened.sessionId;
    live.epoch = proc.epoch();
    live.withLokiTools = withLokiTools;
    live.mcpServers = mcpServers.map((s) => s.name);
    live.mcpServers = this.knownMcpServers(live, allowedTools);
    live.modes = opened.modes ?? null;
    live.models = parseSessionModelState(opened);
    live.configOptions = opened.configOptions ?? [];
    if (!resumed || live.defaultModel === undefined) {
      const modelOpt = live.configOptions.find((o) => o.category === "model");
      live.defaultModel = modelOpt?.type === "select" ? modelOpt.currentValue : (live.models?.currentModelId ?? null);
      const effortOpt = live.configOptions.find((o) => o.category === "thought_level");
      live.defaultEffort = effortOpt?.type === "select" ? effortOpt.currentValue : null;
    }
    live.preamble = (!resumed || needsPreamble) && prompt && !takesPrompt ? prompt : null;
    if (!resumed) live.costSoFar = 0;
    live.configuring = true;
    try {
      // Outside (ACP): the agent sends its commands right after opening, so all live state is in place before register() replays early updates.
      this.register(opened.sessionId, live);
      live.model = wantedModel;
      live.effort = wantedEffort;
      await this.applyModel(live, live.model);
      await this.applyEffort(live, live.effort);
      this.remember(live);

      const latestInfo = (await store.chatInfo(chat.id, this.deps.context)) ?? latestBeforeRegister;
      wanted = latestInfo.mode;
      const offered = this.catalog.offeredBy(live.agent)?.modes ?? [];
      const passCurrent = pass ? lokiModeOf(this.currentMode(live), true) : null;
      const targetLevel = pass
        ? passCurrent && looserThan(passCurrent, "standard")
          ? "standard"
          : null
        : (latestInfo.pending_switch?.mode_level ?? (wanted ? effectivePermissionMode(wanted, true) : null));
      const failClose = async (reason: string): Promise<never> => {
        const sid = opened.sessionId;
        live.sessionId = null;
        this.bySession.delete(sid);
        await this.closeRemoteSession(live.agent, sid);
        this.deps.forgetChatAgent?.(live.agentId, live.conversationId, live.agent);
        const cur = (await store.chatInfo(chat.id, this.deps.context))?.engine;
        if (cur?.kind === "acp" && cur.agent === engine.agent && cur.session_id === sid) {
          await store.updateChat(live.conversationId, { engine: { ...cur, session_id: null } }, this.deps.context).catch(() => {});
        }
        throw new Error(reason);
      };

      const enforceMode = async (wantedMode: string | null, level: PermissionMode | null): Promise<string | null> => {
        const isRestricted = level !== null && level !== "unrestricted";
        let desiredMode: string | null = null;
        if (wantedMode && offered.some((m) => m.id === wantedMode)) {
          desiredMode = wantedMode;
        } else if (level !== null) {
          desiredMode = acpModeFor(level, offered);
          if (isRestricted && !desiredMode) {
            return await failClose(`${this.catalog.view(engine).name} offers no safe mode matching this chat's ${level} permission level`);
          }
        }
        if (desiredMode) {
          if (isRestricted) {
            try {
              await this.applyMode(live, desiredMode);
            } catch (err: unknown) {
              return await failClose(`could not apply ${desiredMode} mode on ${this.catalog.view(engine).name}: ${messageOf(err)}`);
            }
          } else {
            await this.applyMode(live, desiredMode).catch(() => {});
          }
        }
        const actual = this.currentMode(live);
        if (isRestricted) {
          const actualLevel = lokiModeOf(actual, true);
          const ceiling = level === "strict" ? "standard" : level;
          if ((desiredMode && actual !== desiredMode) || actualLevel === null || actualLevel === "unrestricted" || looserThan(actualLevel, ceiling)) {
            return await failClose(`${this.catalog.view(engine).name} stayed in an unsafe permission mode (${actual ?? "unknown"})`);
          }
        }
        return actual;
      };

      let mode = await enforceMode(wanted ?? null, targetLevel);
      await assertActive(opened.sessionId);
      const afterInfo = await store.chatInfo(chat.id, this.deps.context);
      if (afterInfo?.engine?.kind === "acp" && afterInfo.engine.agent === engine.agent) {
        if (afterInfo.engine.model !== live.model || (afterInfo.engine.effort ?? null) !== live.effort) {
          live.model = afterInfo.engine.model;
          live.effort = afterInfo.engine.effort ?? null;
          await this.applyModel(live, live.model).catch(() => {});
          await this.applyEffort(live, live.effort).catch(() => {});
          this.remember(live);
        }
        if (afterInfo.mode && afterInfo.mode !== wanted) {
          const nextLevel = pass ? targetLevel : effectivePermissionMode(afterInfo.mode, true);
          const enforced = await enforceMode(afterInfo.mode, nextLevel);
          if (enforced) {
            mode = enforced;
            if (enforced !== afterInfo.mode) await store.updateChat(live.conversationId, { mode: enforced }, this.deps.context);
          }
        } else if (mode && mode !== afterInfo.mode) {
          await store.updateChat(live.conversationId, { mode }, this.deps.context);
        }
        this.pushView(live, { agent: engine.agent, model: live.model }, mode ?? undefined);
      }
    } finally {
      live.configuring = false;
    }
    return { sessionId: opened.sessionId, withLokiTools };
  }

  private async agentName(store: AgentStore): Promise<string> {
    return (await store.harness.snapshot(AgentInfoDoc, this.deps.context))?.name ?? "";
  }

  private async transformed(live: Live, store: AgentStore, text: string, typed: boolean): Promise<string> {
    const mods = this.deps.mods;
    if (!mods) return text;
    const content = mods.transformMessage({ chatId: live.conversationId, agentId: live.agentId, agentName: await this.agentName(store), content: text, typed });
    if (typeof content === "string") return content;
    return content.flatMap((p) => (p.type === "text" && typeof p.text === "string" ? [p.text] : [])).join("\n\n");
  }

  /** Flushes a staged `pending_switch` onto an ACP engine without sending a message (used before paired-Mac export). */
  async flushPendingSwitch(agentId: string, conversationId: string): Promise<boolean> {
    const { store, chat, info } = await this.chat(agentId, conversationId);
    const ps = info.pending_switch;
    if (!ps) return false;
    if (!ps.divider_committed) {
      const mark = switchedMark(ps.from_name, ps.to_name);
      await store.appendBranch(chat, mark, this.deps.context, Date.parse(this.now()));
      if (ps.from_engine?.kind === "acp") {
        await this.closeSession(agentId, conversationId, ps.from_engine).catch(() => {});
      }
    }
    const mode = info.mode ?? ps.mode_level ?? undefined;
    await store.updateChat(conversationId, { switched: true, pending_switch: null, ...(mode ? { mode } : {}) }, this.deps.context);
    this.push(agentId, conversationId, [{ kind: "device", pending_switch: null, ...(mode && !info.mode ? { mode } : {}) }]);
    return true;
  }

  private async movedNote(
    store: AgentStore,
    chat: Conversation,
    info: Readonly<ChatInfo>,
    freshSession?: { priorCount: number; withLokiTools: boolean },
  ): Promise<string | null> {
    if (!info.moved) return null;
    const { from, to, files_left: filesLeft } = info.moved;
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- tsgolint 7.0.2005 calls this a no-op, but tsc needs it: agentSettings returns object, which has no fields to read.
    const cwd = ((await store.agentSettings(chat.id, this.deps.context)) as { cwd?: string } | undefined)?.cwd;
    const lines = [`This chat moved from ${from} to ${to}: you now run on ${to}, with its files, tools and sign-ins.`];
    if (filesLeft > 0) lines.push(`${filesLeft === 1 ? "A file" : `${filesLeft} files`} attached before the move stayed on ${from} and cannot be read here.`);
    if (cwd && !existsSync(cwd)) lines.push(`This chat's folder, ${cwd}, is not on ${to}. This session started in ${this.deps.homeDir} instead.`);
    if (freshSession && freshSession.priorCount > 0) {
      lines.push(
        freshSession.withLokiTools
          ? `This is a fresh session on ${to}: all ${freshSession.priorCount} earlier thread rows (#0 to #${freshSession.priorCount - 1}) are stored in full and are not in your active context. Use \`mcp__loki__script\` with \`tools.history_read({ from, to })\` (for example the last few rows) or \`tools.history_search({ query })\` if you need details from earlier in the conversation.`
          : `This is a fresh session on ${to}: earlier turns of this conversation are not searchable by this harness because loki's HTTP MCP tools could not be attached. Ask the person if you need prior details.`,
      );
    }
    return `<system-reminder>\n${lines.join("\n")}\n</system-reminder>`;
  }

  private async run(live: Live, sent: string, images: PayloadOf<"chat_send">["images"], person?: { typed: boolean }): Promise<TurnOutcome> {
    const { store, chat, info } = await this.chat(live.agentId, live.conversationId);
    if (info.engine?.kind !== "acp" || info.engine.agent !== live.agent) return { text: "", error: "the chat is not on this ACP agent" };
    const text = person ? await this.transformed(live, store, sent, person.typed) : sent;
    const proc = this.process(live.agent);
    const stderrCursor = proc.stderrCursor();
    const turn: Turn = {
      id: `acp-${randomUUID()}`,
      abort: new AbortController(),
      textBeforeThought: "",
      text: "",
      thought: "",
      compaction: "",
      at: null,
      calls: new Map(),
      planSeq: 0,
      model: null,
      cost: 0,
      usage: null,
      writeChain: Promise.resolve(),
    };
    live.turn = turn;
    live.stop = turn.abort;
    const at = this.now();
    const content = [
      ...(text ? [{ type: "text" as const, text }] : []),
      ...images.map((i) => ({ type: "image" as const, data: i.data, mimeType: i.media_type })),
    ];
    const namer = this.deps.nameImage;
    const stepImages = namer ? images.flatMap((i) => namer({ data: i.data, mimeType: i.media_type }) ?? []) : [];
    const ps = live.pass ? null : (info.pending_switch ?? null);
    this.push(live.agentId, live.conversationId, [{ kind: "loop", state: "running" }]);
    let usage: acp.Usage | null = null;
    const outcome: TurnOutcome = { text: "", error: null };
    try {
      let sessionId: string;
      let switchNote: string | null = null;
      let withLokiTools = false;
      let movedPriorCount: number | null = null;
      if (ps) {
        const priorCount = await priorThreadRowCount({
          history: this.deps.history,
          store,
          chat,
          agentId: live.agentId,
          conversationId: live.conversationId,
          context: this.deps.context,
          nameImage: this.deps.nameImage,
        });
        const opened = await unlessStopped(this.session(live, store, chat, info, info.engine, turn.abort.signal), turn.abort.signal, this.stopWaitMs);
        sessionId = opened.sessionId;
        withLokiTools = opened.withLokiTools;
        if (!ps.divider_committed) {
          const mark = switchedMark(ps.from_name, ps.to_name, !opened.withLokiTools);
          await store.appendBranch(chat, mark, this.deps.context, Date.parse(at));
          await store.updateChat(live.conversationId, { switched: true, pending_switch: { ...ps, divider_committed: true } }, this.deps.context);
          this.push(live.agentId, live.conversationId, [
            { kind: "step", step: { kind: "user", raw: mark, at } },
            { kind: "device", pending_switch: null },
          ]);
        }
        if (ps.from_engine?.kind === "acp") {
          await this.closeSession(live.agentId, live.conversationId, ps.from_engine).catch(() => {});
        }
        await store.appendEntries(chat, [{ kind: "pi.user", message: { role: "user", content, timestamp: Date.parse(at) } }], null, this.deps.context);
        this.push(live.agentId, live.conversationId, [
          { kind: "step", step: { kind: "user", raw: contentText(content), at, ...(stepImages.length ? { images: stepImages } : {}) } },
        ]);
        switchNote = acpSwitchReminder(ps.from_name, ps.to_name, ps.divider_committed ? Math.max(0, priorCount - 1) : priorCount, opened.withLokiTools);
      } else {
        const priorEntries = !live.pass && info.moved && !live.sessionId && !info.engine.session_id ? await store.entries(chat, this.deps.context) : null;
        if (priorEntries?.some((e) => e.kind === "pi.user" || e.kind === "pi.assistant")) {
          movedPriorCount = await priorThreadRowCount({
            history: this.deps.history,
            store,
            chat,
            agentId: live.agentId,
            conversationId: live.conversationId,
            context: this.deps.context,
            nameImage: this.deps.nameImage,
          });
        }
        const needsPreamble =
          !live.pass &&
          !live.sessionId &&
          !(await chat.entries({ order: "ascending" }, 10, undefined, this.deps.context)).items.some((e) => e.kind === "pi.user");
        await store.appendEntries(chat, [{ kind: "pi.user", message: { role: "user", content, timestamp: Date.parse(at) } }], null, this.deps.context);
        this.push(live.agentId, live.conversationId, [
          { kind: "step", step: { kind: "user", raw: contentText(content), at, ...(stepImages.length ? { images: stepImages } : {}) } },
        ]);
        const opened = await unlessStopped(
          this.session(live, store, chat, info, info.engine, turn.abort.signal, needsPreamble),
          turn.abort.signal,
          this.stopWaitMs,
        );
        sessionId = opened.sessionId;
        withLokiTools = opened.withLokiTools;
      }
      const moved = live.pass
        ? null
        : await this.movedNote(store, chat, info, movedPriorCount !== null ? { priorCount: movedPriorCount, withLokiTools } : undefined);
      const caps = await proc.capabilities();
      const userBlocks: acp.ContentBlock[] = [
        ...(text ? [{ type: "text" as const, text }] : []),
        ...(caps.promptCapabilities?.image ? images.map((i) => ({ type: "image" as const, data: i.data, mimeType: i.media_type })) : []),
      ];
      if (images.length && !caps.promptCapabilities?.image) {
        this.push(live.agentId, live.conversationId, [{ kind: "error", message: "this agent takes no pictures; they were not sent" }]);
        if (userBlocks.length === 0) {
          outcome.error = "this agent takes no pictures, so there was nothing to send";
          this.push(live.agentId, live.conversationId, [{ kind: "error", message: outcome.error }]);
          return outcome;
        }
      }
      const prompt: acp.ContentBlock[] = [
        ...(live.preamble ? [{ type: "text" as const, text: `<loki-agent>\n${live.preamble}\n</loki-agent>` }] : []),
        ...(switchNote ? [{ type: "text" as const, text: switchNote }] : []),
        ...(moved ? [{ type: "text" as const, text: moved }] : []),
        ...userBlocks,
      ];
      const response = await unlessStopped(proc.prompt({ sessionId, prompt }), turn.abort.signal, this.stopWaitMs);
      live.preamble = null;
      if (ps || moved) {
        await store.updateChat(
          live.conversationId,
          { ...(ps ? { switched: true, pending_switch: null } : {}), ...(moved ? { moved: null } : {}) },
          this.deps.context,
        );
        if (ps) this.push(live.agentId, live.conversationId, [{ kind: "device", pending_switch: null }]);
      }
      usage = turn.usage ?? legacyPromptUsage(response);
      outcome.text = await finishTurn(this.streamHost(), live, store, chat, turn, usage, info.engine);
      if (response.stopReason !== "end_turn") outcome.error = stopNote(response.stopReason) ?? `the agent stopped: ${response.stopReason}`;
      this.catalog.went(live.agent, { status: "ready", detail: null });
      const note = stopNote(response.stopReason);
      if (note) this.push(live.agentId, live.conversationId, [{ kind: "error", message: note }]);
    } catch (error) {
      await finishTurn(this.streamHost(), live, store, chat, turn, null, info.engine).catch(() => {});
      if (turn.abort.signal.aborted && isCancelledError(error)) {
        outcome.error = "the turn was stopped";
        return outcome;
      }
      if (error instanceof Stopped) {
        const sid = live.sessionId;
        live.sessionId = null;
        if (sid) {
          this.bySession.delete(sid);
          const latest = await store.chatInfo(chat.id, this.deps.context).catch(() => null);
          if (latest?.engine?.kind === "acp" && latest.engine.session_id === sid) {
            await store.updateChat(live.conversationId, { engine: { ...latest.engine, session_id: null } }, this.deps.context).catch(() => {});
          }
          void this.closeRemoteSession(live.agent, sid);
        }
        outcome.error = "the turn was stopped";
        this.push(live.agentId, live.conversationId, [{ kind: "error", message: "the agent did not answer the stop, so loki ended the turn without it" }]);
        return outcome;
      }
      const message = proc.failure(error, stderrCursor).message;
      outcome.error = message;
      const firstLine = message.split("\n")[0];
      const authError = (typeof error === "object" && error !== null && "code" in error && error.code === -32000) || SIGNED_OUT.test(firstLine);
      if (!proc.isAlive() || authError || this.catalog.healthOf(live.agent)?.status !== "ready") {
        this.catalog.went(live.agent, { status: "failed", detail: firstLine });
      }
      this.push(live.agentId, live.conversationId, [{ kind: "error", message }]);
    } finally {
      live.turn = null;
      if (live.stop === turn.abort) live.stop = null;
      if (live.pendingModeSync) {
        const pendingMode = live.pendingModeSync;
        live.pendingModeSync = null;
        if (live.sessionId && live.epoch === proc.epoch()) {
          await this.applyMode(live, pendingMode).catch(() => {});
        }
      }
      if (live.pendingModelSync) {
        live.pendingModelSync = false;
        if (live.sessionId && live.epoch === proc.epoch()) {
          await this.applyModel(live, live.model).catch(() => {});
          await this.applyEffort(live, live.effort).catch(() => {});
          this.remember(live);
        }
      }
      this.push(live.agentId, live.conversationId, [{ kind: "settle" }, { kind: "loop", state: "idle" }, { kind: "turn_end" }]);
    }
    return outcome;
  }

  private register(sessionId: string, live: Live): void {
    if (this.bySession.get(sessionId) === live) return;
    this.bySession.set(sessionId, live);
    for (const waiting of this.registering.get(sessionId) ?? []) waiting(live);
    this.registering.delete(sessionId);
    const early = this.early.get(sessionId) ?? [];
    this.early.delete(sessionId);
    for (const n of early) this.update(n);
  }

  private update(n: acp.SessionNotification): void {
    if (this.deferredSessions.has(n.sessionId)) return;
    const live = this.bySession.get(n.sessionId);
    if (!live) {
      const held = this.early.get(n.sessionId) ?? [];
      if (held.length < 20) this.early.set(n.sessionId, [...held, n]);
      if (this.early.size > 8) this.early.delete(this.early.keys().next().value ?? "");
      return;
    }
    applySessionNotification(this.streamHost(), live, n);
  }

  private async elicit(agent: string, r: acp.CreateElicitationRequest): Promise<acp.CreateElicitationResponse> {
    // Outside (ACP): the request's type keeps room for modes a later version adds, so its fields are read as unknown and checked.
    const isUrl = r.mode === "url";
    const isForm = r.mode === "form";
    const url = isUrl && "url" in r && typeof r.url === "string" && /^https?:\/\//i.test(r.url) ? r.url : null;
    const openUrl = this.deps.openUrl;
    if (isUrl && (!url || !openUrl)) return { action: "decline" };
    if (!isUrl && !isForm) return { action: "decline" };
    const parsedForm = isForm
      ? formElicitationToQuestions({
          message: r.message,
          requestedSchema: "requestedSchema" in r ? (r.requestedSchema as acp.ElicitationSchema | undefined) : undefined,
        })
      : null;
    if (isForm && !parsedForm) return { action: "decline" };

    const sessionId = "sessionId" in r && typeof r.sessionId === "string" ? r.sessionId : null;
    if (!sessionId && !this.opening.has(agent)) return { action: "decline" };
    if (sessionId && this.deferredSessions.has(sessionId)) return { action: "cancel" };
    const timeoutSignal = AbortSignal.timeout(SIGN_IN_WAIT_MS);
    const live =
      (sessionId ? this.bySession.get(sessionId) : undefined) ??
      this.opening.get(agent) ??
      (sessionId ? await this.sessionLive(sessionId, timeoutSignal) : null);
    if (!live) return { action: "cancel" };
    const { info } = await this.chat(live.agentId, live.conversationId).catch(() => ({ info: undefined }));
    if (info && (info.engine?.kind !== "acp" || info.engine.agent !== live.agent)) return { action: "cancel" };
    const askSignal = live.stop ? AbortSignal.any([timeoutSignal, live.stop.signal]) : timeoutSignal;

    if (isForm && parsedForm) {
      const event = { kind: "question" as const, request_id: `acp-form-${randomUUID()}`, input: parsedForm.input };
      try {
        const reply = await this.deps.approvals.ask<{ answers: Record<string, unknown> }>(live.agentId, live.conversationId, event, askSignal, {
          remember: false,
        });
        if (isQuestionDismissed(reply.answers)) return { action: "decline" };
        return { action: "accept", content: decodeFormElicitationAnswers(parsedForm.fields, reply.answers) };
      } catch {
        return { action: "cancel" };
      }
    }

    if (!url || !openUrl) return { action: "decline" };
    const event = { kind: "approval" as const, request_id: `acp-page-${randomUUID()}`, tool_name: r.message, input: { url }, allow_always: false };
    try {
      const d = await this.deps.approvals.ask<{ allow: boolean }>(live.agentId, live.conversationId, event, askSignal, { remember: false });
      if (!d.allow) return { action: "decline" };
      openUrl(url);
      return { action: "accept" };
    } catch {
      return { action: "cancel" };
    }
  }

  private sessionLive(sessionId: string, signal: AbortSignal): Promise<Live | null> {
    const known = this.bySession.get(sessionId);
    if (known) return Promise.resolve(known);
    if (signal.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
      const waiting = (live: Live) => {
        signal.removeEventListener("abort", onAbort);
        resolve(live);
      };
      const onAbort = () => {
        const rest = (this.registering.get(sessionId) ?? []).filter((w) => w !== waiting);
        if (rest.length > 0) this.registering.set(sessionId, rest);
        else this.registering.delete(sessionId);
        resolve(null);
      };
      this.registering.set(sessionId, [...(this.registering.get(sessionId) ?? []), waiting]);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private knownMcpServers(live: Live, allowedTools: readonly string[]): string[] {
    const derived = allowedTools.flatMap((t) => {
      const server = mcpServerFromTool(t);
      return server ? [server] : [];
    });
    return [...new Set([LOKI_TOOLS_SERVER, ...(live.mcpServers ?? []), ...derived])];
  }

  private shouldAutoAllow(canonicalTool: string | undefined, allowedList: readonly string[], rawMode: string | null, level: PermissionMode | null): boolean {
    if (level === "unrestricted") return true;
    if (!canonicalTool) return false;
    if (canonicalTool.startsWith(`mcp__${LOKI_TOOLS_SERVER}__`) && NEVER_ASK.has(canonicalToolName(canonicalTool))) return true;
    const allowReadOnly = level !== "strict" || rawMode === "plan" || rawMode === "read-only";
    if (allowReadOnly && allowedList.includes(canonicalTool)) return true;
    if (level !== "strict" && this.deps.approvals.isAlways(canonicalTool)) return true;
    return false;
  }

  private async permission(r: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> {
    const live = this.bySession.get(r.sessionId);
    if (!live?.turn) return { outcome: { outcome: "cancelled" } };
    const adapter = adapterFor(live.agent);
    const call = live.turn.calls.get(r.toolCall.toolCallId);
    const pick = (...kinds: acp.PermissionOptionKind[]) => kinds.map((k) => r.options.find((o) => o.kind === k)).find((o) => o !== undefined);
    if (live.pass) {
      const allowedList = LokiTools.named(live.pass.tools);
      const allowed = new Set(allowedList);
      const canonical = adapter.toolNameOf(r.toolCall, this.knownMcpServers(live, allowedList)) ?? call?.toolName;
      const names = [canonical ?? "", r.toolCall.name ?? "", r.toolCall.title ?? ""];
      if (names.some((n) => allowed.has(n))) {
        const allow = pick("allow_once", "allow_always");
        if (allow) return { outcome: { outcome: "selected", optionId: allow.optionId } };
      }
      const reject = pick("reject_once", "reject_always");
      return reject ? { outcome: { outcome: "selected", optionId: reject.optionId } } : { outcome: { outcome: "cancelled" } };
    }
    const allowedList = this.deps.allowedTools?.(live.agentId) ?? [];
    const canonicalTool = adapter.toolNameOf(r.toolCall, this.knownMcpServers(live, allowedList)) ?? call?.toolName;
    const hasMultiChoice = new Set(r.options.map((o) => o.kind)).size < r.options.length;
    const rawMode = this.currentMode(live);
    const level = lokiModeOf(rawMode, true);
    if (!hasMultiChoice && this.shouldAutoAllow(canonicalTool, allowedList, rawMode, level)) {
      const allow = pick("allow_once", "allow_always");
      if (allow) return { outcome: { outcome: "selected", optionId: allow.optionId } };
    }
    const agentHasAlways = r.options.some((o) => o.kind === "allow_always");
    const canRememberLocally =
      !agentHasAlways &&
      !hasMultiChoice &&
      canonicalTool !== undefined &&
      !NEVER_ALWAYS_TOOLS.has(canonicalTool) &&
      !NEVER_ALWAYS_TOOLS.has(canonicalToolName(canonicalTool)) &&
      r.options.some((o) => o.kind === "allow_once");
    const options = hasMultiChoice ? r.options.map((o) => ({ id: o.optionId, label: o.name, kind: o.kind })) : undefined;
    const event = {
      kind: "approval" as const,
      request_id: `acp-${randomUUID()}`,
      tool_name: r.toolCall.title || call?.name || r.toolCall.name || "tool",
      input: r.toolCall.rawInput ?? call?.args ?? {},
      allow_always: agentHasAlways || canRememberLocally,
      ...(options ? { options } : {}),
    };
    try {
      const d = await this.deps.approvals.ask<{ allow: boolean; always?: boolean; message?: string; option_id?: string }>(
        live.agentId,
        live.conversationId,
        event,
        live.turn.abort.signal,
        { remember: false },
      );
      const exact = d.option_id ? r.options.find((o) => o.optionId === d.option_id) : undefined;
      const option =
        exact ?? (d.allow ? (d.always ? pick("allow_always", "allow_once") : pick("allow_once", "allow_always")) : pick("reject_once", "reject_always"));
      if (!option) return { outcome: { outcome: "cancelled" } };
      if (d.allow && d.always && canRememberLocally && canonicalTool) {
        this.deps.approvals.setAlways(canonicalTool, true);
      }
      const denyMessage = !d.allow ? (d.message?.trim() ?? "") : "";
      const vendorMeta = adapter.permissionMeta({ allow: d.allow, denyMessage });
      return {
        outcome: { outcome: "selected", optionId: option.optionId },
        ...(vendorMeta ? { _meta: vendorMeta } : {}),
      };
    } catch {
      return { outcome: { outcome: "cancelled" } };
    }
  }
}
