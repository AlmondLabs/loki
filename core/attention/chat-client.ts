import type { AppliedModel, ModelEntry, ModelSelection } from "../models.ts";
import { DOCTOR_WAIT_MS, HANDOFF_WAIT_MS, REPLY_WAIT_MS } from "../frame-client.ts";
import type { InputOf, Replies, ReplyAction, ReplyDecideOptions, ReplyOf, RequestName, RequestResult, SuggestionAction } from "../frames.ts";
import type {
  AccountLabel,
  HandoffProposal,
  EmojiChoice,
  SlackPerson,
  MailAddressing,
  MailCompose,
  OutsideChange,
  OutsideMove,
  OutsideRead,
  OutsideReplied,
  OutsideWindowAsk,
  PreparedOutsideFile,
  ReplyMention,
  ReplyThen,
  SuggestionTarget,
} from "../frame-types.ts";
import type { LinkDuration } from "../chat-links.ts";
import type { ImageAttachment } from "./content.ts";
import type { ChatEvent } from "./model.ts";
import type { ConnectProvider, PassSettings, PassSettingsChange, Runtime, ServerEvent } from "./protocol.ts";
import { Listeners } from "../listeners.ts";
import { messageOf } from "../errors.ts";

type PublicOf<T> = { [K in keyof T]: T[K] };
export type ChatClient = PublicOf<FrameChatClient>;

export type LinkStatus = "connecting" | "open" | "closed";

export interface NewAgentOptions {
  name: string;
  description?: string;
  persona?: string;
  model?: string;
}

export type FrameRequest = <N extends RequestName>(type: N, payload: InputOf<N>, timeoutMs: number) => Promise<RequestResult<ReplyOf<N>>>;

export class FrameChatClient {
  private readonly request: FrameRequest;
  private readonly agentOf: (conversationId: string) => string | null;
  private readonly unsubscribe: () => void;
  private readonly listeners = new Listeners<[rt: Runtime, events: ChatEvent[]]>();
  private readonly staleListeners = new Listeners();
  private readonly reopened = new Listeners();
  private readonly statuses = new Listeners<[status: LinkStatus]>();
  private readonly opened = new Set<string>();
  private readonly agents = new Map<string, string>();
  private readonly openUrl: (url: string) => void;

  constructor(opts: {
    request: FrameRequest;
    onChatEvent: (fn: (p: { agent_id: string; conversation_id: string; events: ChatEvent[] }) => void) => () => void;
    onReconnect?: (fn: () => void) => () => void;
    onListsStale?: (fn: () => void) => () => void;
    agentOf?: (conversationId: string) => string | null;
    openUrl?: (url: string) => void;
  }) {
    this.request = opts.request;
    this.openUrl = opts.openUrl ?? (() => {});
    this.agentOf = opts.agentOf ?? (() => null);
    const offEvents = opts.onChatEvent(({ agent_id: agentId, conversation_id: conversationId, events }) =>
      this.emit({ agent_id: agentId, conversation_id: conversationId }, events),
    );
    const offReconnect = opts.onReconnect?.(() => void this.reopen()) ?? (() => {});
    const offStale = opts.onListsStale?.(() => this.staleListeners.emit()) ?? (() => {});
    this.unsubscribe = () => {
      offEvents();
      offReconnect();
      offStale();
    };
    queueMicrotask(() => this.statuses.emit("open"));
  }

  private emit(rt: Runtime, events: ChatEvent[]): void {
    this.listeners.emit(rt, events);
  }

  private call<N extends RequestName>(type: N, payload: InputOf<N>, timeoutMs = 15_000): Promise<ReplyOf<N>> {
    return this.request(type, payload, timeoutMs).then((r) => {
      if (!r.ok) throw new Error(r.error);
      return r.reply;
    });
  }

  private run = <N extends RequestName>(type: N, payload: InputOf<N>, timeoutMs?: number): Promise<void> =>
    this.call(type, payload, timeoutMs).then(() => undefined);

  private remember(rt: Runtime): Runtime {
    this.agents.set(rt.conversation_id, rt.agent_id);
    return rt;
  }

  private agentFor(conversationId: string): string {
    const agentId = this.agents.get(conversationId) ?? this.agentOf(conversationId);
    if (!agentId) throw new Error(`which agent's chat is ${conversationId}?`);
    return agentId;
  }

  private rt(rt: Runtime): { agent_id: string; conversation_id: string } {
    return { agent_id: rt.agent_id, conversation_id: rt.conversation_id };
  }

  private thread(accountId: string, threadId: string, home: string | null) {
    return { account_id: accountId, thread_id: threadId, home };
  }

  private replied(r: Replies["account_thread_replied"]): OutsideReplied {
    return r.sent ? { sent: true, then_error: r.then_error, change: r.change } : { sent: false, undone: true };
  }

  onListsStale = (fn: () => void): (() => void) => this.staleListeners.add(fn);
  onStatus = (fn: (status: LinkStatus) => void): (() => void) => this.statuses.add(fn);
  onReopened = (fn: () => void): (() => void) => this.reopened.add(fn);
  onChat = (fn: (rt: Runtime, events: ChatEvent[]) => void): (() => void) => this.listeners.add(fn);

  serverInfo() {
    return Promise.resolve({
      version: "loki daemon",
      protocol: null,
      commands: ["compact", "clear", "remember", "reflect", "doctor"],
      exclusive: true,
    });
  }

  close(): void {
    this.unsubscribe();
    this.listeners.clear();
    this.statuses.clear();
  }

  private async reopen(): Promise<void> {
    const chats = [...this.opened].map((key) => key.split("\u0000"));
    this.opened.clear();
    await Promise.all(chats.map(([agentId, conversationId]) => this.runtimeStart({ agent_id: agentId, conversation_id: conversationId }).catch(() => {})));
    this.reopened.emit();
  }

  isSubscribed(rt: Runtime): boolean {
    return this.opened.has(`${rt.agent_id}\u0000${rt.conversation_id}`);
  }

  async runtimeStart(rt: Runtime, opts: { mode?: string } = {}): Promise<ServerEvent> {
    this.remember(rt);
    const state = await this.call("chat_open", { ...this.rt(rt), mode: opts.mode ?? null });
    this.opened.add(`${rt.agent_id}\u0000${rt.conversation_id}`);
    this.emit(rt, [
      { kind: "loop", state: state.loop },
      {
        kind: "device",
        mode: state.mode,
        ...(state.cwd ? { cwd: state.cwd } : {}),
        engine: state.engine ?? null,
        pending_switch: state.pending_switch ?? null,
      },
      ...(state.streaming?.text ? [{ kind: "streaming" as const, text: state.streaming.text, at: state.streaming.at }] : []),
      ...(state.suggestions ? [{ kind: "suggestions" as const, suggestions: state.suggestions }] : []),
      ...(state.reply_proposals ? [{ kind: "reply_proposals" as const, proposals: state.reply_proposals }] : []),
      ...(state.links ? [{ kind: "links" as const, links: state.links }] : []),
      ...(state.subagents !== undefined ? [{ kind: "subagents" as const, subagents: state.subagents }] : []),
    ]);
    return { type: "chat_state" };
  }

  async createConversation(agentId: string, cwd: string, name?: string, home?: string): Promise<Runtime> {
    const created = await this.call("chat_create", { agent_id: agentId, cwd, title: name ?? null, ...(home ? { home } : {}) });
    const rt = this.remember({ agent_id: created.agent_id, conversation_id: created.conversation_id });
    await this.runtimeStart(rt);
    return rt;
  }

  async sendUserMessage(rt: Runtime, text: string, images: ImageAttachment[] = [], context?: string, steer = false): Promise<boolean> {
    this.remember(rt);
    const sendId = `send-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    return (
      await this.call("chat_send", {
        ...this.rt(rt),
        text,
        images: images.map((i) => ({ media_type: i.mediaType, data: i.data })),
        send_id: sendId,
        context: context ?? null,
        ...(steer ? { steer: true } : {}),
      })
    ).accepted;
  }

  keepMoveHere = (rt: Runtime): Promise<void> => this.run("chat_move_keep", this.rt(rt));
  abortTurn = (rt: Runtime): Promise<boolean> => this.call("chat_abort", this.rt(rt)).then(() => true);
  changeFolder = (rt: Runtime, cwd: string): Promise<void> => this.run("chat_folder", { ...this.rt(rt), cwd });

  private outsideChange = (
    type: "account_thread_archive" | "account_thread_mark_read" | "account_thread_mark_unread",
    accountId: string,
    threadId: string,
    home: string | null,
  ): Promise<OutsideChange | null> => this.call(type, this.thread(accountId, threadId, home)).then((r) => r.change);

  archiveOutside = (accountId: string, threadId: string, home: string | null) => this.outsideChange("account_thread_archive", accountId, threadId, home);
  markReadOutside = (accountId: string, threadId: string, home: string | null) => this.outsideChange("account_thread_mark_read", accountId, threadId, home);
  markUnreadOutside = (accountId: string, threadId: string, home: string | null) => this.outsideChange("account_thread_mark_unread", accountId, threadId, home);

  labelOutside = (accountId: string, threadId: string, labels: string[], home: string | null): Promise<OutsideChange | null> =>
    this.call("account_thread_label", { ...this.thread(accountId, threadId, home), labels }).then((r) => r.change);

  restoreOutside = (accountId: string, threadId: string, change: OutsideChange, home: string | null): Promise<void> =>
    this.run("account_thread_restore", { ...this.thread(accountId, threadId, home), change });

  labelsOutside = (accountId: string, home: string | null): Promise<AccountLabel[]> =>
    this.call("account_labels_list", { account_id: accountId, home }).then((r) => r.labels);

  readOutside = (accountId: string, threadId: string, home: string | null, ask: OutsideWindowAsk = {}): Promise<OutsideRead> =>
    this.call("account_thread_read", { ...this.thread(accountId, threadId, home), ...ask }, 30_000).then((r) => ({
      messages: r.messages,
      window: r.window ?? null,
      ...(r.link ? { link: r.link } : {}),
      ...(r.ticket ? { ticket: r.ticket } : {}),
    }));

  prepareOutsideAttachment = (
    accountId: string,
    threadId: string,
    home: string | null,
    input: { attachment_id: string; message_id?: string | null; part?: string | null; name?: string | null },
  ): Promise<PreparedOutsideFile> =>
    this.call(
      "account_attachment_prepare",
      {
        ...this.thread(accountId, threadId, home),
        attachment_id: input.attachment_id,
        message_id: input.message_id ?? null,
        part: input.part ?? null,
        name: input.name ?? null,
      },
      30_000,
    ).then((r) => r.file);

  replyOutside = (
    accountId: string,
    threadId: string,
    text: string,
    then: ReplyThen,
    home: string | null,
    extra: { mail?: MailAddressing | null; outbox_id?: string | null; thread_ts?: string | null; mentions?: readonly ReplyMention[] } = {},
  ): Promise<OutsideReplied> =>
    this.call(
      "account_thread_reply",
      {
        ...this.thread(accountId, threadId, home),
        text,
        then,
        ...(extra.mail ? { mail: extra.mail } : {}),
        ...(extra.outbox_id ? { outbox_id: extra.outbox_id } : {}),
        ...(extra.thread_ts ? { thread_ts: extra.thread_ts } : {}),
        mentions: [...(extra.mentions ?? [])],
      },
      REPLY_WAIT_MS,
    ).then((r) => this.replied(r));

  composeOutside = (accountId: string, threadId: string, home: string | null): Promise<MailCompose> =>
    this.call("account_thread_compose", this.thread(accountId, threadId, home), 30_000).then(({ modes, from, default_from: defaultFrom, subject, people }) => ({
      modes,
      from,
      default_from: defaultFrom,
      subject,
      people,
    }));

  reactOutside = (accountId: string, threadId: string, messageId: string, name: string, on: boolean, home: string | null): Promise<void> =>
    this.run("account_thread_react", { ...this.thread(accountId, threadId, home), message_id: messageId, name, on }, 30_000);

  searchEmoji = (accountId: string, query: string, home: string | null): Promise<EmojiChoice[]> =>
    this.call("account_emoji_search", { account_id: accountId, query, home }).then((r) => r.emoji);

  searchPeople = (accountId: string, query: string, home: string | null): Promise<SlackPerson[]> =>
    this.call("account_people_search", { account_id: accountId, query, home }).then((r) => r.people);

  unsendOutside = (accountId: string, outboxId: string, home: string | null): Promise<boolean> =>
    this.call("account_thread_unsend", { account_id: accountId, outbox_id: outboxId, home }).then((r) => r.undone);

  resendOutside = (accountId: string, threadId: string, outboxId: string, home: string | null): Promise<OutsideReplied> =>
    this.call("account_thread_resend", { ...this.thread(accountId, threadId, home), outbox_id: outboxId }, REPLY_WAIT_MS).then((r) => this.replied(r));

  discardOutside = (accountId: string, outboxId: string, home: string | null): Promise<boolean> =>
    this.call("account_thread_discard", { account_id: accountId, outbox_id: outboxId, home }).then((r) => r.discarded);

  moveOutside = (accountId: string, threadId: string, move: OutsideMove, home: string | null): Promise<void> =>
    this.run("account_thread_move", { ...this.thread(accountId, threadId, home), ...move, picked: move.picked ?? false });

  handoffPropose = (accountId: string, threadId: string, home: string | null): Promise<HandoffProposal> =>
    this.call("account_thread_handoff_propose", this.thread(accountId, threadId, home)).then(
      ({ account_id, thread_id, owner_agent_id, proposed, choices, note }) => ({ account_id, thread_id, owner_agent_id, proposed, choices, note }),
    );

  handoff = (accountId: string, threadId: string, conversationId: string | null, home: string | null): Promise<{ agent_id: string; conversation_id: string }> =>
    this.call("account_thread_handoff", { ...this.thread(accountId, threadId, home), conversation_id: conversationId }, HANDOFF_WAIT_MS).then(
      ({ agent_id, conversation_id }) => ({ agent_id, conversation_id }),
    );

  updateConversation = async (conversationId: string, body: Record<string, unknown>, agentId?: string): Promise<void> =>
    this.run("chat_update", {
      agent_id: agentId ?? this.agentFor(conversationId),
      conversation_id: conversationId,
      ...(typeof body.summary === "string" || body.summary === null ? { title: body.summary } : {}),
      ...(typeof body.archived === "boolean" ? { archived: body.archived } : {}),
      ...(typeof body.hidden === "boolean" ? { hidden: body.hidden } : {}),
      ...(typeof body.purpose === "string" || body.purpose === null ? { purpose: body.purpose } : {}),
      ...(body.draft === null ? { draft: null } : {}),
    });

  renameConversation = (conversationId: string, name: string): Promise<void> => this.updateConversation(conversationId, { summary: name });

  async updateModel(rt: Runtime, choice: ModelSelection | string): Promise<AppliedModel> {
    const handle = typeof choice === "string" ? choice : choice.handle;
    const reasoningEffort = typeof choice === "string" ? null : (choice.reasoning_effort ?? null);
    await this.call("chat_model", { ...this.rt(rt), handle, reasoning_effort: reasoningEffort });
    return { handle, reasoning_effort: reasoningEffort };
  }

  listModels = (): Promise<ModelEntry[]> => this.call("chat_models", {}).then((r) => r.entries);
  listAgents = (): Promise<Array<{ id: string; name?: string; hidden?: boolean; home_mac?: string | null }>> =>
    this.call("chat_agents", {}).then((r) => r.agents);

  createAgent = (opts: NewAgentOptions): Promise<{ id: string; name: string; model: string | null }> =>
    this.call(
      "chat_agent_create",
      { name: opts.name, description: opts.description ?? null, persona: opts.persona ?? null, model: opts.model ?? null },
      30_000,
    ).then((created) => ({ id: created.id, name: created.name, model: opts.model ?? null }));

  updateAgent = (agentId: string, body: Record<string, unknown>): Promise<void> =>
    this.run("chat_agent_update", {
      agent_id: agentId,
      ...(typeof body.name === "string" ? { name: body.name } : {}),
      ...(typeof body.description === "string" ? { description: body.description } : {}),
      ...(typeof body.model === "string" ? { model: body.model } : {}),
    });

  deleteAgent = (agentId: string): Promise<void> => this.run("chat_agent_delete", { agent_id: agentId }, 30_000);

  respondApproval = (rt: Runtime, requestId: string, behavior: "allow" | "deny" | "always", optionId?: string): Promise<boolean> =>
    this.call("chat_approve", {
      ...this.rt(rt),
      approval_id: requestId,
      allow: behavior !== "deny",
      always: behavior === "always",
      message: null,
      ...(optionId ? { option_id: optionId } : {}),
    }).then((r) => r.accepted);

  answerQuestion = (rt: Runtime, requestId: string, updatedInput: Record<string, unknown>): Promise<boolean> =>
    this.call("chat_answer", { ...this.rt(rt), question_id: requestId, input: updatedInput }).then((r) => r.accepted);

  listConnectProviders = (): Promise<ConnectProvider[]> => this.call("chat_providers", {}).then((r) => r.providers);

  async connectProvider(providerId: string, fields: Partial<Record<string, string>>, authMethodId?: string): Promise<ConnectProvider[]> {
    if (authMethodId === "oauth_code") {
      await this.call("chat_provider_signin", { provider_id: providerId, code: fields.redirect_url ?? "" }, 30_000);
      return this.listConnectProviders();
    }
    if (authMethodId !== "oauth")
      return this.call("chat_provider_connect", { provider_id: providerId, api_key: fields.api_key ?? "" }, 30_000).then((r) => r.providers);
    const page = await this.call("chat_provider_signin", { provider_id: providerId, code: null }, 30_000);
    this.openUrl(page.url);
    const until = Date.now() + 5 * 60_000;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 2000));
      const list = await this.listConnectProviders();
      if (list.find((p) => p.id === providerId)?.connected.is_connected) return list;
    }
    throw new Error(page.instructions ? `sign-in did not finish: ${page.instructions}` : "sign-in did not finish");
  }

  disconnectProvider = (providerId: string): Promise<ConnectProvider[]> =>
    this.call("chat_provider_disconnect", { provider_id: providerId }).then((r) => r.providers);

  getPassSettings = (): Promise<PassSettings | null> => this.call("chat_passes_get", {});
  setPassSettings = (s: PassSettingsChange): Promise<PassSettings | null> => this.call("chat_passes_set", s);

  readonly labels = {
    get: () => this.call("chat_labels_get", {}),
    set: (rt: Runtime, labels: string[]): Promise<void> => this.run("chat_update", { ...this.rt(rt), labels }),
    edit: (change: InputOf<"chat_label_set">) => this.call("chat_label_set", change),
  };

  readonly suggestions = {
    decide: (rt: Runtime, suggestionId: string, action: SuggestionAction) =>
      this.call("suggestion_decide", { ...this.rt(rt), suggestion_id: suggestionId, action }),
    retarget: (rt: Runtime, suggestionId: string, target: SuggestionTarget) =>
      this.call("suggestion_retarget", { ...this.rt(rt), suggestion_id: suggestionId, target }),
  };

  readonly replies = {
    decide: (rt: Runtime, proposalId: string, action: ReplyAction, opts: ReplyDecideOptions = {}) =>
      this.call("reply_decide", {
        ...this.rt(rt),
        proposal_id: proposalId,
        action,
        ...(opts.text != null ? { text: opts.text } : {}),
        ...(opts.files ? { files: [...opts.files] } : {}),
        ...(opts.mentions?.length ? { mentions: [...opts.mentions] } : {}),
        ...(opts.title ? { title: opts.title } : {}),
      }),
    findPeople: (rt: Runtime, proposalId: string, query: string) => this.call("reply_people_find", { ...this.rt(rt), proposal_id: proposalId, query }),
  };

  readonly links = {
    list: () => this.call("chat_links_get", {}),
    close: (rt: Runtime, linkId: string) => this.call("chat_link_close", { ...this.rt(rt), link_id: linkId }),
    setDefault: (duration: LinkDuration) => this.call("chat_links_default", { duration }),
  };

  async executeCommand(rt: Runtime, commandId: string, args?: string): Promise<{ success: boolean; output: string }> {
    const input = `/${commandId}${args ? ` ${args}` : ""}`;
    this.emit(rt, [{ kind: "command", phase: "start", input }]);
    const r = await this.call(
      "chat_command",
      { ...this.rt(rt), command: commandId, args: args ?? null },
      commandId === "doctor" ? DOCTOR_WAIT_MS : 180_000,
    ).catch((err: unknown) => ({ success: false, output: messageOf(err) }));
    this.emit(rt, [{ kind: "command", phase: "end", input, success: r.success, output: r.output }]);
    return r;
  }
}
