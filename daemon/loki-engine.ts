import type { Context } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import { LiveDoc, type Conversation, type ConversationWatch, type Submission } from "@earendil-works/pi-durable";
import { existsSync } from "node:fs";
import type { ChatEvent } from "../core/attention/model.ts";
import type { ImageNamer } from "../core/attention/pi-steps.ts";
import { switchedMark } from "../core/harness.ts";
import type { ChatState, PayloadOf } from "../core/frames.ts";
import type { ReasoningEffort } from "../core/models.ts";
import { readLocalAgent } from "../mod/agents.ts";
import type { Approvals } from "./approvals.ts";
import { effectivePermissionMode, isPermissionMode } from "../core/chat-links.ts";
import { ChatEventConverter } from "./chat-events.ts";
import { lokiSwitchReminder, pendingSwitchView, priorThreadRowCount, type Delivery, type Engine, type EngineChat } from "./engine.ts";
import type { ChatHistory } from "./history-tools.ts";
import type { AgentStore, ChatEngine } from "./kernel/index.ts";
import type { ModRegistry } from "./mods/registry.ts";
import type { PromptDeltaTracker } from "./prompt-freeze.ts";

export function modelRef(handle: string): { provider: string; modelId: string } | undefined {
  const slash = handle.indexOf("/");
  return slash > 0 && slash < handle.length - 1 ? { provider: handle.slice(0, slash), modelId: handle.slice(slash + 1) } : undefined;
}

export function thinkingLevel(effort: ReasoningEffort | null) {
  if (!effort) return undefined;
  return effort === "none" ? "off" : effort;
}

const keyOf = (agentId: string, conversationId: string) => `${agentId}\u0000${conversationId}`;

export class LokiEngine implements Engine {
  private readonly deps: {
    approvals: Approvals;
    mods: ModRegistry;
    models: Models;
    history?: ChatHistory;
    closeAcpOrigin?: (agentId: string, conversationId: string, engine: ChatEngine) => Promise<void>;
    now?: () => number;
    backendDir: string;
    context: Context;
    push: (agentId: string, conversationId: string, events: ChatEvent[]) => void;
    nameImage?: ImageNamer;
    watch?: (chat: Conversation, context: Context) => Promise<ConversationWatch>;
    promptFreeze?: PromptDeltaTracker;
    clearPolicyChat?: (agentId: string, chatId: string) => void;
  };
  private readonly following = new Map<string, Promise<ConversationWatch>>();
  private readonly converters = new Map<string, ChatEventConverter>();

  constructor(deps: LokiEngine["deps"]) {
    this.deps = deps;
  }

  forgetAgent(agentId: string): void {
    this.deps.promptFreeze?.clearAgent(agentId);
    const prefix = `${agentId}\u0000`;
    for (const [key, stream] of [...this.following.entries()]) {
      if (!key.startsWith(prefix)) continue;
      this.following.delete(key);
      void stream.then(
        (s) => s.stop(),
        () => {},
      );
    }
    for (const key of [...this.converters.keys()]) {
      if (key.startsWith(prefix)) this.converters.delete(key);
    }
  }

  async open(c: EngineChat, mode: string | null): Promise<ChatState> {
    if (mode !== null) {
      if (!isPermissionMode(mode)) throw new Error(`not a permission mode: ${mode}`);
      await c.store.updateChat(c.conversationId, { mode }, this.deps.context);
      this.deps.push(c.agentId, c.conversationId, [{ kind: "device", mode }]);
    }
    await this.watch(c);
    return this.state(c);
  }

  async busy(c: EngineChat): Promise<boolean> {
    if (this.deps.approvals.waitingIn(c.agentId, c.conversationId).length > 0) return true;
    return Boolean((await c.store.harness.snapshot(LiveDoc, c.chat.id, this.deps.context))?.run);
  }

  async send(c: EngineChat, p: PayloadOf<"chat_send">): Promise<void> {
    await this.submit(c, p);
  }

  async submit(c: EngineChat, p: PayloadOf<"chat_send">): Promise<Submission> {
    await this.ready(c);
    const switched = await this.preparePendingSwitch(c);
    const images = p.images.map((i) => ({ type: "image" as const, data: i.data, mimeType: i.media_type }));
    const moved = await this.movedNote(c.store, c.chat);
    const delta = switched ? null : await this.promptDelta(c, p.text);
    const parts = [
      ...(switched ? [{ type: "text" as const, text: switched }] : []),
      ...(moved ? [{ type: "text" as const, text: moved }] : []),
      ...(delta ? [{ type: "text" as const, text: delta }] : []),
      ...(p.context ? [{ type: "text" as const, text: p.context }] : []),
      ...(p.text.trim() ? [{ type: "text" as const, text: p.text }] : []),
      ...images,
    ];
    const agentName = readLocalAgent(p.agent_id, this.deps.backendDir)?.name ?? "";
    const content = this.deps.mods.transformMessage({
      chatId: p.conversation_id,
      agentId: p.agent_id,
      agentName,
      content: parts.length === 1 && parts[0].type === "text" ? parts[0].text : parts,
      typed: p.text.trim() !== "",
    });
    const whenBusy = p.steer ? { whenBusy: "steer" as const } : {};
    const sub = await c.chat.submit(
      { type: "input", content: content as never, ...whenBusy, ...(p.send_id ? { requestId: p.send_id } : {}) },
      this.deps.context,
    );
    if (switched) await c.store.updateChat(c.conversationId, { pending_switch: null }, this.deps.context);
    return sub;
  }

  async deliver(c: EngineChat, text: string, whenBusy: "steer" | "followUp"): Promise<Delivery> {
    await this.ready(c);
    const switched = await this.preparePendingSwitch(c);
    const moved = await this.movedNote(c.store, c.chat);
    const delta = switched ? null : await this.promptDelta(c, text);
    const body = [switched, moved, delta, text].filter((s): s is string => Boolean(s)).join("\n\n");
    const submission = await c.chat.submit({ type: "input", content: body, whenBusy }, this.deps.context);
    if (switched) await c.store.updateChat(c.conversationId, { pending_switch: null }, this.deps.context);
    return {
      outcome: submission
        .wait(this.deps.context)
        .then((s) => (s.status === "done" ? { status: "done" as const } : { status: "unanswered" as const, reason: s.reason })),
    };
  }

  async abort(c: EngineChat): Promise<void> {
    await c.chat.abort(this.deps.context);
  }

  async folder(c: EngineChat, cwd: string): Promise<ChatState> {
    await c.chat.configure({ cwd }, this.deps.context);
    this.deps.push(c.agentId, c.conversationId, [{ kind: "device", cwd }]);
    return this.state(c);
  }

  async setModel(c: EngineChat, p: PayloadOf<"chat_model">): Promise<void> {
    const model = modelRef(p.handle);
    if (!model) throw new Error(`not a model handle: ${p.handle}`);
    await c.chat.configure({ model, thinkingLevel: thinkingLevel(p.reasoning_effort) ?? "off" }, this.deps.context);
  }

  async leave(c: EngineChat): Promise<void> {
    await this.forgetChat(c.agentId, c.conversationId);
  }

  async forgetChat(agentId: string, conversationId: string): Promise<void> {
    this.deps.promptFreeze?.clearChat(agentId, conversationId);
    const key = keyOf(agentId, conversationId);
    const stream = this.following.get(key);
    this.following.delete(key);
    this.converters.delete(key);
    await (await stream)?.stop();
  }

  async command(c: EngineChat, p: PayloadOf<"chat_command">): Promise<{ success: boolean; output: string }> {
    switch (p.command) {
      case "compact": {
        const info = await c.store.chatInfo(c.chat.id, this.deps.context);
        if (info?.pending_switch) return { success: false, output: "context is already fresh after switching harnesses; nothing to summarize" };
        await c.chat.compact(p.args?.trim() || undefined, this.deps.context);
        return { success: true, output: "summarising the conversation so far" };
      }
      case "clear": {
        const flushed = await this.flushPendingSwitch(c);
        if (!flushed) {
          await c.chat.reset(undefined, this.deps.context);
          this.deps.promptFreeze?.markNeedsBaseline(c.agentId, c.conversationId);
          this.deps.clearPolicyChat?.(c.agentId, c.conversationId);
        }
        return { success: true, output: "the agent starts this chat afresh; what was said stays in the thread" };
      }
      case "remember": {
        const what = p.args?.trim();
        const text = what
          ? `Please remember this in your memory: ${what}`
          : "Look back over this conversation and save to your memory whatever is worth keeping.";
        await this.ready(c);
        const switched = await this.preparePendingSwitch(c);
        const moved = await this.movedNote(c.store, c.chat);
        const delta = switched ? null : await this.promptDelta(c, text);
        const body = [switched, moved, delta, text].filter((s): s is string => Boolean(s)).join("\n\n");
        await c.chat.submit({ type: "input", content: body }, this.deps.context);
        if (switched) await c.store.updateChat(c.conversationId, { pending_switch: null }, this.deps.context);
        return { success: true, output: "asked the agent to remember" };
      }
      default:
        return { success: false, output: `/${p.command} is not a command loki's daemon runs` };
    }
  }

  /** Commits a staged `pending_switch` without sending a message (used before paired-Mac export and `/clear`). */
  async flushPendingSwitch(c: EngineChat): Promise<boolean> {
    const reminder = await this.preparePendingSwitch(c);
    if (reminder === null) return false;
    await c.store.updateChat(c.conversationId, { pending_switch: null }, this.deps.context);
    return true;
  }

  private async preparePendingSwitch(c: EngineChat): Promise<string | null> {
    const info = await c.store.chatInfo(c.chat.id, this.deps.context);
    const ps = info?.pending_switch;
    if (!ps) return null;
    // Start watching before appending `loki.branch` so `ChatEventConverter` observes the committed divider live.
    await this.watch(c);
    const priorCount = await priorThreadRowCount({
      history: this.deps.history,
      store: c.store,
      chat: c.chat,
      agentId: c.agentId,
      conversationId: c.conversationId,
      context: this.deps.context,
      nameImage: this.deps.nameImage,
    });
    if (!ps.divider_committed) {
      await c.chat.reset(undefined, this.deps.context);
      this.deps.promptFreeze?.markNeedsBaseline(c.agentId, c.conversationId);
      this.deps.clearPolicyChat?.(c.agentId, c.conversationId);
      await c.store.appendBranch(c.chat, switchedMark(ps.from_name, ps.to_name), this.deps.context, (this.deps.now ?? Date.now)());
      await c.store.updateChat(c.conversationId, { switched: true, pending_switch: { ...ps, divider_committed: true } }, this.deps.context);
      this.deps.push(c.agentId, c.conversationId, [{ kind: "device", pending_switch: null }]);
      if (ps.from_engine?.kind === "acp") {
        await this.deps.closeAcpOrigin?.(c.agentId, c.conversationId, ps.from_engine).catch(() => {});
      }
    }
    return lokiSwitchReminder(ps.from_name, ps.divider_committed ? Math.max(0, priorCount - 1) : priorCount);
  }

  private async ready(c: EngineChat): Promise<void> {
    await this.deps.mods.prepare(c.store, c.chat, this.deps.context);
    await this.watch(c);
  }

  private async watch(c: EngineChat): Promise<void> {
    const key = keyOf(c.agentId, c.conversationId);
    let following = this.following.get(key);
    if (!following) {
      following = this.follow(c);
      this.following.set(key, following);
      following.catch(() => {
        if (this.following.get(key) === following) this.following.delete(key);
      });
    }
    await following;
  }

  private async follow({ store, chat, agentId, conversationId }: EngineChat): Promise<ConversationWatch> {
    const watch = await (this.deps.watch ? this.deps.watch(chat, this.deps.context) : chat.watch(this.deps.context));
    const converter = new ChatEventConverter(agentId, this.deps.nameImage);
    converter.seed(watch.value);
    this.converters.set(keyOf(agentId, conversationId), converter);
    watch.start(async (call) => {
      if (call.kind !== "value") return;
      const current = await store.chatInfo(chat.id, this.deps.context);
      if (current?.engine?.kind === "acp") return;
      const events = converter.convert(call.value);
      if (events.length) this.deps.push(agentId, conversationId, events);
    });
    return watch;
  }

  private async state({ store, chat, agentId, conversationId }: EngineChat): Promise<ChatState> {
    const [view, settings, info] = await Promise.all([
      store.harness.snapshot(LiveDoc, chat.id, this.deps.context),
      store.agentSettings(chat.id, this.deps.context),
      store.chatInfo(chat.id, this.deps.context),
    ]);
    const waiting = this.deps.approvals.waitingIn(agentId, conversationId).length > 0;
    const streaming = view?.run ? (this.converters.get(keyOf(agentId, conversationId))?.inFlight() ?? null) : null;
    const pendingSwitch = pendingSwitchView(info?.pending_switch);
    return {
      agent_id: agentId,
      conversation_id: conversationId,
      loop: waiting ? "approval" : view?.run ? "running" : "idle",
      mode: effectivePermissionMode(info?.mode, false),
      // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- tsgolint 7.0.2005 calls this a no-op, but tsc needs it: agentSettings returns object, which has no fields to read.
      cwd: (settings as { cwd?: string } | undefined)?.cwd ?? null,
      engine: null,
      ...(streaming ? { streaming } : {}),
      pending_switch: pendingSwitch,
    };
  }

  private async promptDelta(c: EngineChat, userText: string): Promise<string | null> {
    if (!this.deps.promptFreeze) return null;
    const [info, settings, agent] = await Promise.all([
      c.store.chatInfo(c.chat.id, this.deps.context),
      c.store.agentSettings(c.chat.id, this.deps.context),
      c.chat.agent(this.deps.context),
    ]);
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- tsgolint 7.0.2005 calls this a no-op, but tsc needs it: agentSettings returns object, which has no fields to read.
    const cwd = (settings as { cwd?: string } | undefined)?.cwd;
    return this.deps.promptFreeze.takeReminder({
      agentId: c.agentId,
      chatId: c.conversationId,
      cwd,
      title: info?.title ?? null,
      purpose: info?.purpose ?? null,
      labels: info?.labels ?? [],
      userText,
      offeredTools: agent.tools.map((t) => t.name),
    });
  }

  private async movedNote(store: AgentStore, chat: Conversation): Promise<string | null> {
    const info = await store.chatInfo(chat.id, this.deps.context);
    if (!info?.moved) return null;
    const { from, to, files_left: filesLeft } = info.moved;
    await store.updateChat(info.id, { moved: null }, this.deps.context);
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- tsgolint 7.0.2005 calls this a no-op, but tsc needs it: agentSettings returns object, which has no fields to read.
    const cwd = ((await store.agentSettings(chat.id, this.deps.context)) as { cwd?: string } | undefined)?.cwd;
    const lines = [`This chat moved from ${from} to ${to}: you now run on ${to}, with its files, tools and sign-ins.`];
    if (filesLeft > 0) lines.push(`${filesLeft === 1 ? "A file" : `${filesLeft} files`} attached before the move stayed on ${from} and cannot be read here.`);
    if (cwd && !existsSync(cwd)) lines.push(`This chat's folder, ${cwd}, is not on ${to}.`);
    return `<system-reminder>\n${lines.join("\n")}\n</system-reminder>`;
  }
}
