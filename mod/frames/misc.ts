import { leanPage, type TranscriptRow } from "../../core/attention/transcript.ts";
import { SHARED_SCOPE, type Scope } from "../../core/chat-scope.ts";
import type { Pushes } from "../../core/frames.ts";
import type {
  ChatMeta,
  ChatStatus,
  ChatSummary,
  DeviceSummary,
  FlowRow,
  FolderCheck,
  GlobalSkill,
  LanStatus,
  LanVia,
  LocalAgent,
  MemoryCommit,
  MemoryFile,
  MemorySkill,
  MemorySkillInfo,
  RecentFolders,
  ReflectionState,
  RefreshOutcome,
} from "../../core/frame-types.ts";
import type { UsageReply, UsageRow } from "../../core/usage.ts";
import type { ChatMessages } from "../chat-links.ts";
import { HISTORY_MAX, HISTORY_PAGE } from "../chats.ts";
import type { ReplyProposals } from "../reply-proposals.ts";
import type { SeenStore } from "../seen.ts";
import type { Client } from "../server.ts";
import type { Suggestions } from "../suggestions.ts";
import { fail, reply, trying, type FrameHandlers } from "./context.ts";

// chats
export interface ChatsDeps {
  listChats?: () => ChatSummary[];
  chatMeta?: (scope: Scope) => ChatMeta;
  setPin?: (agentId: string, conversationId: string, pinned: boolean) => boolean;
  recentModels?: { read: () => string[]; add: (handle: string) => string[] };
}

export function chatMetaFrame(deps: ChatsDeps, scope: Scope): { type: "chat_meta" } & Pushes["chat_meta"] {
  const info = deps.chatMeta?.(scope) ?? { title: null, status: "none" as ChatStatus, agent_name: null, agent_id: null, model: null, reasoning_effort: null };
  return {
    type: "chat_meta",
    scope,
    title: info.title,
    status: info.status,
    agent_name: info.agent_name,
    agent_id: info.agent_id,
    model: info.model,
    reasoning_effort: info.reasoning_effort,
    mode: info.mode ?? null,
  };
}

export function chatsFrames(deps: ChatsDeps): FrameHandlers {
  const chats = (): { type: "chats" } & Pushes["chats"] => ({ type: "chats", chats: deps.listChats?.() ?? [] });
  return {
    chats_list: (_, ctx) => ctx.push(chats()),
    pin_set: ({ agent_id: agentId, conversation_id: conversationId, pinned }, ctx) => {
      if (!deps.setPin) return;
      deps.setPin(agentId, conversationId, pinned);
      ctx.broadcast(chats());
    },
    models_recent_add: ({ handle }, ctx) => {
      if (!deps.recentModels) return;
      ctx.broadcast({ type: "models_recent", recent: deps.recentModels.add(handle) });
    },
  };
}

const STATUS_RANK: Record<ChatStatus, number> = { live: 0, none: 0, archived: 1, deleted: 2 };

export function sortChats(desks: ChatSummary[]): ChatSummary[] {
  return [...desks].sort((a, b) => {
    if (b.scope === a.scope) return 0;
    if (a.scope === SHARED_SCOPE) return -1;
    if (b.scope === SHARED_SCOPE) return 1;
    if (STATUS_RANK[a.status] !== STATUS_RANK[b.status]) return STATUS_RANK[a.status] - STATUS_RANK[b.status];
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    if (a.active !== b.active) return a.active ? -1 : 1;
    return (b.last_active ?? "").localeCompare(a.last_active ?? "") || (a.title ?? a.scope).localeCompare(b.title ?? b.scope);
  });
}

// seen
export interface SeenDeps {
  seen?: SeenStore;
}

export function seenFrame(deps: SeenDeps): { type: "seen" } & Pushes["seen"] {
  const { seen } = deps;
  return {
    type: "seen",
    seen: seen?.all() ?? {},
    viewed: seen?.viewedAll() ?? {},
    focus: seen?.focusAll() ?? {},
    rests: seen?.restsAll() ?? {},
    return_times: seen?.returnTimes() ?? null,
    lanes: seen?.lanes() ?? [],
  };
}

export function seenChatFrame(seen: SeenStore, agentId: string | null, conversationId: string): { type: "seen_chat" } & Pushes["seen_chat"] {
  return { type: "seen_chat", ...seen.chat(agentId, conversationId) };
}

export function seenFrames(deps: SeenDeps): FrameHandlers {
  const { seen } = deps;
  return {
    seen_list: (_, ctx) => ctx.push(seenFrame(deps)),
    seen_mark: ({ agent_id: agentId, conversation_id: conversationId }, ctx) => {
      if (seen?.mark(agentId, conversationId)) ctx.broadcast(seenChatFrame(seen, agentId, conversationId));
    },
    seen_unmark: ({ agent_id: agentId, conversation_id: conversationId }, ctx) => {
      if (seen?.unmark(agentId, conversationId)) ctx.broadcast(seenChatFrame(seen, agentId, conversationId));
    },
    viewed_mark: ({ agent_id: agentId, conversation_id: conversationId }, ctx) => {
      const looked = seen?.view(agentId, conversationId);
      const engaged = seen?.engage(agentId, conversationId, "open");
      if (seen && (looked || engaged)) ctx.broadcast(seenChatFrame(seen, agentId, conversationId));
    },
    focus_add: ({ agent_id: agentId, conversation_id: conversationId, action }, ctx) => {
      if (seen?.engage(agentId, conversationId, action)) ctx.broadcast(seenChatFrame(seen, agentId, conversationId));
    },
    card_rest: ({ agent_id: agentId, conversation_id: conversationId, rest }, ctx) => {
      if (seen?.rest(agentId, conversationId, rest)) ctx.broadcast(seenChatFrame(seen, agentId, conversationId));
    },
    return_times_set: ({ return_times: times }, ctx) => {
      if (seen?.setReturnTimes(times)) ctx.broadcast(seenFrame(deps));
    },
    lanes_set: ({ lanes }, ctx) => {
      if (seen?.setLanes(lanes)) ctx.broadcast(seenFrame(deps));
    },
  };
}

// history & flow
export interface HistoryDeps {
  ensureTranscript?: (agentId: string | null, conversationId: string) => Promise<void> | void;
  transcript?: (
    agentId: string | null,
    conversationId: string,
    limit: number,
    before: number | null,
  ) => { rows: TranscriptRow[]; more: boolean; start: number };
  row?: (agentId: string | null, conversationId: string, row: number) => TranscriptRow | null;
  listFlow?: () => FlowRow[];
}

export function historyFrames(deps: HistoryDeps): FrameHandlers {
  const afterTranscript = <R>(agentId: string | null, conversationId: string, build: () => R) => {
    const wait = deps.ensureTranscript?.(agentId, conversationId);
    return wait ? wait.then(() => reply(build())) : reply(build());
  };
  return {
    history_get: ({ agent_id: agentId, conversation_id: conversationId, limit, before }) =>
      afterTranscript(agentId, conversationId, () => {
        const rows = Math.min(HISTORY_MAX, Math.max(HISTORY_PAGE, Math.floor(Number(limit)) || HISTORY_PAGE));
        const page = deps.transcript?.(agentId, conversationId, rows, before) ?? { rows: [], more: false, start: 0 };
        return { agent_id: agentId, conversation_id: conversationId, messages: leanPage(page.rows, page.start), more: page.more, start: page.start };
      }),
    history_step_get: ({ agent_id: agentId, conversation_id: conversationId, row }) =>
      afterTranscript(agentId, conversationId, () => {
        const whole = deps.row?.(agentId, conversationId, row);
        return { step: whole?.role === "tool" ? (whole.tool ?? null) : null, detail: whole?.role === "event" ? (whole.detail ?? null) : null };
      }),
    flow_get: () => reply({ conversations: deps.listFlow?.() ?? [] }),
  };
}

// folders
export interface FoldersDeps {
  folders?: {
    recent: () => RecentFolders;
    complete: (prefix: string) => string[];
    check: (path: string) => FolderCheck;
    pick: (defaultPath?: string) => Promise<string | null>;
  };
}

export function foldersFrames({ folders }: FoldersDeps): FrameHandlers {
  return {
    folders_get: () => reply(folders?.recent() ?? { by_agent: {}, by_conversation: {} }),
    folder_complete: ({ prefix }) => reply({ matches: prefix !== null ? (folders?.complete(prefix) ?? []) : [] }),
    folder_check: ({ path }) => reply(path !== null && folders ? folders.check(path) : { ok: false, path: path ?? "", branch: null, reason: "no path" }),
    folder_pick: async ({ default_path: defaultPath }) => reply({ path: (await folders?.pick(defaultPath)) ?? null }),
  };
}

// agents & memory
export interface AgentsDeps {
  agents?: {
    get: (agentId: string) => LocalAgent | null;
    tree: (agentId: string) => MemoryFile[];
    skills: (agentId: string) => MemorySkill[];
    hasProfile: (agentId: string) => boolean;
    read: (agentId: string, path: string) => string | null;
    log: (agentId: string, opts: { path?: string; limit?: number }) => Promise<MemoryCommit[]>;
    diff: (agentId: string, sha: string) => Promise<string>;
    reflection?: (agentId: string) => Promise<ReflectionState>;
    globalSkills?: () => GlobalSkill[];
    install?: (agentId: string, source: string, force: boolean) => Promise<string>;
    skillsInfo?: (agentId: string) => Promise<MemorySkillInfo[]>;
    refreshSkill?: (agentId: string, name: string, spec?: string) => Promise<RefreshOutcome>;
  };
}

export function agentsFrames({ agents: ag }: AgentsDeps): FrameHandlers {
  const off = () => fail("agents are not available in this mod");
  return {
    agent_get: async ({ agent_id: agentId }) => {
      if (!ag) return off();
      const agent = ag.get(agentId);
      if (!agent) return fail("no local record for this agent");
      const [last, skills] = await Promise.all([
        ag.log(agentId, { limit: 1 }).catch((): MemoryCommit[] => []),
        ag.skillsInfo ? ag.skillsInfo(agentId).catch(() => ag.skills(agentId)) : ag.skills(agentId),
      ]);
      return reply({ agent, files: ag.tree(agentId), skills, has_profile: ag.hasProfile(agentId), last_commit: last[0] ?? null });
    },
    memory_read: ({ agent_id: agentId, path }) => (ag ? reply({ agent_id: agentId, path, content: ag.read(agentId, path) }) : off()),
    memory_log: async ({ agent_id: agentId, path, limit }) => (ag ? reply({ agent_id: agentId, commits: await ag.log(agentId, { path, limit }) }) : off()),
    memory_diff: async ({ agent_id: agentId, sha }) => (ag ? reply({ agent_id: agentId, sha, diff: await ag.diff(agentId, sha) }) : off()),
    reflection_state: async ({ agent_id: agentId }) =>
      ag?.reflection ? reply({ agent_id: agentId, ...(await ag.reflection(agentId)) }) : fail("reflection is not available in this mod"),
    skills_global: () => reply({ skills: ag?.globalSkills?.() ?? [] }),
    skill_install: async ({ agent_id: agentId, source, force }) =>
      ag?.install ? reply({ agent_id: agentId, output: await ag.install(agentId, source, force) }) : fail("skill install is not available in this mod"),
    skill_refresh: async ({ agent_id: agentId, name, source }) =>
      ag?.refreshSkill
        ? reply({ agent_id: agentId, name, ...(await ag.refreshSkill(agentId, name, source)) })
        : fail("skill refresh is not available in this mod"),
  };
}

// lan
export interface LanDeps {
  lan?: {
    status: () => LanStatus;
    refresh: () => Promise<LanStatus>;
    setEnabled: (enabled: boolean) => Promise<LanStatus>;
    setVia: (via: LanVia) => LanStatus;
    setServe: (enabled: boolean) => Promise<LanStatus>;
    pairBegin: () => Pushes["pair_code"];
    devices: () => DeviceSummary[];
    forget: (id: string) => boolean;
  };
}

export function lanFrames({ lan }: LanDeps): FrameHandlers {
  const need = () => {
    if (!lan) throw new Error("the phone listener is not available in this mod");
    return lan;
  };
  const status = (s: LanStatus) => ({ type: "lan_status" as const, ...s });
  return {
    lan_get: (_, ctx) =>
      need()
        .refresh()
        .then((s) => ctx.push(status(s))),
    lan_set: ({ enabled }, ctx) =>
      need()
        .setEnabled(enabled)
        .then((s) => ctx.push(status(s))),
    lan_via_set: ({ via }, ctx) => ctx.push(status(need().setVia(via))),
    lan_serve_set: ({ enabled }, ctx) =>
      need()
        .setServe(enabled)
        .then((s) => ctx.push(status(s))),
    pair_begin: (_, ctx) => ctx.push({ type: "pair_code", ...need().pairBegin() }),
    devices_list: (_, ctx) => ctx.push({ type: "devices", devices: need().devices() }),
    device_forget: ({ id }, ctx) => {
      const l = need();
      if (id) l.forget(id);
      ctx.broadcast({ type: "devices", devices: l.devices() });
    },
  };
}

// suggestions, replies & chat links
const deviceOf = (client: Client) => (client.deviceId ? "phone" : client.peerId ? "another Mac" : "desktop");

export interface SuggestionDeps {
  suggestions?: Pick<Suggestions, "decide" | "retarget">;
  decidedBy?: (client: Client) => string;
}

export function suggestionFrames(deps: SuggestionDeps): FrameHandlers {
  const by = deps.decidedBy ?? deviceOf;
  const off = () => fail("suggestions are kept by loki's daemon, not this host");
  return {
    suggestion_decide: (p, ctx) => {
      const s = deps.suggestions;
      return s ? trying(() => s.decide({ agent_id: p.agent_id, conversation_id: p.conversation_id }, p.suggestion_id, p.action, by(ctx.client))) : off();
    },
    suggestion_retarget: (p) => {
      const s = deps.suggestions;
      return s ? trying(() => s.retarget({ agent_id: p.agent_id, conversation_id: p.conversation_id }, p.suggestion_id, p.target)) : off();
    },
  };
}

export interface ReplyDeps {
  replies?: Pick<ReplyProposals, "decide" | "findPeople">;
  decidedBy?: (client: Client) => string;
}

export function replyFrames(deps: ReplyDeps): FrameHandlers {
  const by = deps.decidedBy ?? deviceOf;
  const off = () => fail("replies are kept by loki's daemon, not this host");
  return {
    reply_decide: (p, ctx) => {
      const r = deps.replies;
      return r
        ? trying(() =>
            r.decide({ agent_id: p.agent_id, conversation_id: p.conversation_id }, p.proposal_id, p.action, by(ctx.client), {
              text: p.text,
              files: p.files,
              mentions: p.mentions,
              title: p.title,
            }),
          )
        : off();
    },
    reply_people_find: (p) => {
      const r = deps.replies;
      return r ? trying(() => r.findPeople({ agent_id: p.agent_id, conversation_id: p.conversation_id }, p.proposal_id, p.query)) : off();
    },
  };
}

export interface LinkDeps {
  messages?: Pick<ChatMessages, "receive" | "put" | "close" | "view" | "setDefault">;
}

const LINKS_OFF = "chat links are kept by loki's daemon, not this host";

export function linkFrames(deps: LinkDeps): FrameHandlers {
  return {
    chat_message: async (p) => {
      if (!deps.messages) return fail(LINKS_OFF);
      const out = await deps.messages.receive({ type: "chat_message", ...p });
      return out.ok ? reply({ accepted: true }) : fail(out.message);
    },
    chat_link_put: (p) => {
      if (!deps.messages) return fail(LINKS_OFF);
      deps.messages.put(p.link);
      return reply({ accepted: true });
    },
    chat_link_close: (p, ctx) => {
      const messages = deps.messages;
      return messages ? trying(async () => ({ accepted: await messages.close(p.link_id, Boolean(ctx.client.peerId)) })) : fail(LINKS_OFF);
    },
    chat_links_get: () => (deps.messages ? reply(deps.messages.view()) : fail(LINKS_OFF)),
    chat_links_default: (p) => (deps.messages ? reply(deps.messages.setDefault(p.duration)) : fail(LINKS_OFF)),
  };
}

// usage
export interface UsageDeps {
  usage?: {
    rows: () => UsageRow[];
    priced: (model: string) => boolean;
    seeded: () => string | null;
  };
}

export function usageFrames({ usage }: UsageDeps): FrameHandlers {
  return {
    usage_get: ({ since, until }) => {
      if (!usage) return reply<UsageReply>({ rows: [], priced: {}, seeded_until: null });
      const from = new Date(Date.parse(since)).toISOString().slice(0, 13);
      const rows = usage.rows().filter((r) => r.hour.slice(0, 13) >= from && r.hour < until);
      const priced = Object.fromEntries([...new Set(rows.map((r) => r.model))].map((m) => [m, usage.priced(m)]));
      return reply<UsageReply>({ rows, priced, seeded_until: usage.seeded() });
    },
  };
}

// daemon
export type RestartAnswer = { code: "not_updated"; reason: string } | { code: "updated" } | { code: "restart"; restart: () => void };

export interface DaemonDeps {
  daemon?: {
    restartDue: () => string | null;
    restart: (anyway: boolean) => Promise<RestartAnswer>;
  };
}

export function daemonFrames({ daemon }: DaemonDeps): FrameHandlers {
  return {
    daemon_restart: async ({ anyway }) => {
      if (!daemon) return fail("this loki cannot restart itself: quit and open it again");
      const answer = await daemon.restart(anyway);
      if (answer.code === "not_updated") return fail(answer.reason);
      return answer.code === "restart" ? { ok: true, reply: {}, afterReply: answer.restart } : reply({});
    },
  };
}
