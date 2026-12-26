import type { ChatEvent } from "../attention/model.ts";
import type { Scope } from "../chat-scope.ts";
import type { ChatLink, LinkDuration } from "../chat-links.ts";
import type { SubagentView } from "../subagents.ts";
import type { FocusEntry } from "../attention/focus.ts";
import type { Lane } from "../attention/lanes.ts";
import type { Rest, ReturnTimes } from "../attention/rest.ts";
import type { CardWithSchedule, LearnReply } from "../learn/model.ts";
import type { GoalsSnapshot } from "../goals.ts";
import type { ConnectProvider, PassSettings } from "../attention/protocol.ts";
import type { ToolStep, TranscriptRow } from "../attention/transcript.ts";
import type { LabelView } from "../labels.ts";
import type { UsageReply } from "../usage.ts";
import { REPLY_WAIT_MS } from "../frame-client.ts";
import type { ChatEngineView, ModelEntry, ReasoningEffort } from "../models.ts";
import type {
  AccountLabel,
  AccountView,
  ChatStatus,
  ChatSummary,
  DeviceSummary,
  EmojiChoice,
  EnginesView,
  FlowRow,
  FolderCheck,
  GlobalSkill,
  HandoffProposal,
  JiraCardTicket,
  LanStatus,
  LocalAgent,
  MacIdentity,
  MailCompose,
  McpServerStatus,
  McpView,
  MemoryCommit,
  MemoryFile,
  MemorySkill,
  MemorySkillInfo,
  OutsideChange,
  OutsideMessage,
  OutsideReplied,
  OutsideWindow,
  PeerSummary,
  PreparedOutsideFile,
  RecentFolders,
  ReflectionState,
  RefreshOutcome,
  ReplyMention,
  ReplyPersonChoice,
  ReplyProposal,
  SlackPerson,
  SlackWorkspaceView,
  Suggestion,
  TailnetDevice,
} from "../frame-types.ts";

export type Raw = Record<string, unknown>;

export type Parse<P> = (m: Raw) => P | string;

export const STATE_FOLDERS = ["learn", "mods"] as const;
export type StateFolder = (typeof STATE_FOLDERS)[number];

export function stateFolders(v: unknown): StateFolder[] | undefined {
  return Array.isArray(v) ? STATE_FOLDERS.filter((f) => v.includes(f)) : undefined;
}

/** Why a chat refuses a saved draft: it already holds another suggestion's, which is never replaced. */
export const DRAFT_HELD = "that chat already holds a saved draft";

export type SuggestionAction = "send" | "draft" | "reject";
export type ReplyAction = "approve" | "undo" | "reject";

export interface ReplyDecideOptions {
  text?: string | null;
  files?: readonly string[] | null;
  mentions?: readonly ReplyMention[] | null;
  title?: string | null;
}

export type NoPayload = object;

export interface MacAccountView extends AccountView {
  mac_id: string;
  mac_name: string;
}

export interface PendingSwitchView {
  from: string;
  to: string;
  at: string;
}

export interface ChatState {
  agent_id: string;
  conversation_id: string;
  loop: "running" | "idle" | "approval";
  mode: string | null;
  cwd: string | null;
  streaming?: { text: string; at: string | null } | null;
  engine?: ChatEngineView | null;
  pending_switch?: PendingSwitchView | null;
  suggestions?: Suggestion[];
  reply_proposals?: ReplyProposal[];
  links?: ChatLink[];
  subagents?: SubagentView[];
}

/** Reply payloads by reply name (the payload beside `type` and `request_id`). */
export interface Replies {
  folders: RecentFolders;
  folder_matches: { matches: string[] };
  folder_status: FolderCheck;
  folder_picked: { path: string | null };
  learn: LearnReply;
  goals: GoalsSnapshot;
  goals_pulse: { note: string; agent_id: string | null; conversation_id: string | null };
  goals_chat: { agent_id: string; conversation_id: string; created: boolean; brief: string | null };
  usage: UsageReply;
  learn_card: { card: CardWithSchedule | null };
  learn_ran: { note: string };
  learn_export: { tsv: string };
  learn_lesson: { agent_id: string; conversation_id: string };
  skills_global: { skills: GlobalSkill[] };
  skill_installed: { agent_id: string; output: string };
  skill_refreshed: { agent_id: string; name: string } & RefreshOutcome;
  agent: { agent: LocalAgent; files: MemoryFile[]; skills: Array<MemorySkill | MemorySkillInfo>; has_profile: boolean; last_commit: MemoryCommit | null };
  reflection_state: { agent_id: string } & ReflectionState;
  memory_file: { agent_id: string; path: string; content: string | null };
  memory_commits: { agent_id: string; commits: MemoryCommit[] };
  memory_diff: { agent_id: string; sha: string; diff: string };
  flow: { conversations: FlowRow[] };
  history: { agent_id: string | null; conversation_id: string; messages: TranscriptRow[]; more: boolean; start: number };
  history_step: { step: ToolStep | null; detail?: string | null };
  chat_file: {
    resolved_path: string;
    display_path: string;
    name: string;
    kind: "markdown" | "text" | "binary";
    content: string | null;
    size: number;
    mtime_ms: number;
    truncated: boolean;
    reason?: string | null;
    mime_type?: string | null;
    file_key?: string | null;
    staged_path?: string | null;
  };
  chat_state: ChatState;
  chat_created: { agent_id: string; conversation_id: string };
  chat_accepted: { accepted: boolean };
  chat_models: { entries: ModelEntry[] };
  chat_agents: { agents: Array<{ id: string; name: string; home_mac?: string | null }> };
  chat_agent_created: { id: string; name: string };
  chat_done: { draft_suggestion_id?: string };
  chat_providers: { providers: ConnectProvider[] };
  chat_signin: { url: string; instructions: string | null };
  chat_command_done: { success: boolean; output: string };
  chat_skill_enabled: { name: string; link_path: string };
  chat_approvals: { always: string[] };
  chat_mcp: McpView;
  mcp_server: McpServerStatus;
  chat_engines: EnginesView;
  chat_labels: { labels: LabelView[] };
  chat_requirements: { agent_id: string; missing: string[] };
  peer_paired: { peer: PeerSummary };
  peer_agents: { agents: Array<{ id: string; record: Record<string, unknown> }>; tombstones: Array<{ id: string; at: string; mac: string }> };
  peer_memory: { agent_id: string; bundle: string | null };
  peer_state: { marks: object; pins: object; labels: object; learn?: object; mcp: object; mods?: object };
  peer_moves: { chats: Array<{ agent_id: string; conversation_id: string }> };
  peer_chat: { chat: object | null; busy: boolean };
  peer_group: { macs: Array<MacIdentity & { host: string }> };
  peer_invite: { host: string; code: string };
  peer_here: { held: boolean; moved_to: string | null };
  peer_chat_taken: { moved: boolean; busy: boolean };
  peer_chats: { chats: ChatSummary[]; flow: FlowRow[]; outside?: FlowRow[] };
  peer_pong: MacIdentity & { build: string | null; protocol: number };
  chat_mcp_secret: { ref: string };
  chat_passes: PassSettings;
  suggestion_decided: { suggestion: Suggestion; done: boolean; message: string | null };
  reply_decided: { proposal: ReplyProposal; done: boolean; message: string | null };
  reply_people_found: { people: ReplyPersonChoice[]; notice: string | null };
  accounts: { accounts: AccountView[]; other_macs?: MacAccountView[] };
  account_thread_archived: { account_id: string; thread_id: string; change: OutsideChange | null };
  account_thread_changed: { account_id: string; thread_id: string; change: OutsideChange | null };
  account_thread_replied: { account_id: string; thread_id: string } & OutsideReplied;
  account_compose: { account_id: string; thread_id: string } & MailCompose;
  account_thread_unsent: { account_id: string; outbox_id: string; undone: boolean };
  account_thread_discarded: { account_id: string; outbox_id: string; discarded: boolean };
  account_thread_reacted: { account_id: string; thread_id: string; message_id: string; name: string; on: boolean };
  account_emoji: { account_id: string; emoji: EmojiChoice[] };
  account_people: { account_id: string; people: SlackPerson[] };
  account_labels: { account_id: string; labels: AccountLabel[] };
  account_thread: { account_id: string; thread_id: string; messages: OutsideMessage[]; window?: OutsideWindow; link?: string; ticket?: JiraCardTicket };
  account_attachment_prepared: { account_id: string; thread_id: string; file: PreparedOutsideFile };
  account_move_kept: { account_id: string; thread_id: string; kept: boolean };
  account_thread_handoff_proposal: HandoffProposal;
  account_thread_handed_off: { account_id: string; thread_id: string; agent_id: string; conversation_id: string };
  account_signin: { url: string };
  slack_workspaces: { workspaces: SlackWorkspaceView[]; account: AccountView | null };
  chat_links: { links: ChatLink[]; default_duration: LinkDuration };
}
export type ReplyName = keyof Replies;

/** Server-initiated push payloads by push name (the payload beside `type`). */
export interface Pushes {
  chat_meta: {
    scope: Scope;
    title: string | null;
    status: ChatStatus;
    agent_name: string | null;
    agent_id: string | null;
    model: string | null;
    reasoning_effort: ReasoningEffort | null;
    mode?: string | null;
  };
  switch_chat: { scope: Scope };
  chats: { chats: ChatSummary[] };
  seen: {
    seen: Record<string, string>;
    viewed?: Record<string, string>;
    focus?: Record<string, FocusEntry>;
    rests?: Record<string, Rest>;
    return_times?: ReturnTimes | null;
    lanes?: Lane[];
  };
  seen_chat: { key: string; seen: string | null; viewed: string | null; focus: FocusEntry | null; rest: Rest | null };
  models_recent: { recent: string[] };
  models_usual: { usual: Record<string, Array<{ handle: string; reasoning_effort: ReasoningEffort | null; uses: number }>> };
  models_changed: NoPayload;
  learn_changed: NoPayload;
  goals_changed: NoPayload;
  usage_changed: NoPayload;
  agents_changed: NoPayload;
  lists_changed: NoPayload;
  chat_changed: NoPayload;
  memory_changed: { agent_id: string };
  state_changed: { folders: StateFolder[] };
  lan_status: LanStatus;
  devices: { devices: DeviceSummary[] };
  pair_code: { code: string; url: string; expires_at: string };
  peers: { me: MacIdentity & { host: string | null }; peers: PeerSummary[]; tailnet?: Array<TailnetDevice & { paired: boolean }> };
  peer_pair_code: { code: string; host: string | null; expires_at: string };
  app_build: { build: string };
  chat_event: { agent_id: string; conversation_id: string; events: ChatEvent[] };
  error: { message: string; request_id?: string; moved_to?: string | null };
  restart_due: { file: string | null };
  group_changed: NoPayload;
  chat_left: { agent_id: string | null; conversation_id: string; to: string };
  accounts_changed: NoPayload;
}
export type PushName = keyof Pushes;

export interface PeerMeaning {
  route?: "chat" | "home" | "new-chat";
  relists?: true;
  timeout_ms?: number;
}

export interface PushPeerMeaning {
  relay?: "chat";
  lists?: true | ReadonlyArray<ChatEvent["kind"]>;
}

export interface RequestEntry<R extends ReplyName, P> {
  kind: "request";
  reply: R;
  phone: boolean;
  peer: PeerMeaning | null;
  parse: Parse<P>;
}

export interface SendEntry<P> {
  kind: "send";
  phone: boolean;
  peer: PeerMeaning | null;
  causes: PushName[];
  parse: Parse<P>;
}

export interface PushEntry {
  kind: "push";
  peer?: PushPeerMeaning;
}

export const request = <R extends ReplyName, P>(reply: R, parse: Parse<P>, phone = false, peer: PeerMeaning | null = null): RequestEntry<R, P> => ({
  kind: "request",
  reply,
  phone,
  peer,
  parse,
});

export const send = <P>(parse: Parse<P>, opts: { phone?: boolean; peer?: PeerMeaning; causes?: PushName[] } = {}): SendEntry<P> => ({
  kind: "send",
  phone: opts.phone ?? false,
  peer: opts.peer ?? null,
  causes: opts.causes ?? [],
  parse,
});

export const push = (peer?: PushPeerMeaning): PushEntry => ({ kind: "push", ...(peer ? { peer } : {}) });

export const PHONE = true;
export const BY_CHAT: PeerMeaning = { route: "chat" };
export const BY_CHAT_RELISTED: PeerMeaning = { route: "chat", relists: true };
export const BY_HOME: PeerMeaning = { route: "home" };
export const SENDS_REPLY: PeerMeaning = { route: "home", relists: true, timeout_ms: REPLY_WAIT_MS };
export const BETWEEN_MACS: PeerMeaning = {};
export const LISTED_EVENTS: ReadonlyArray<ChatEvent["kind"]> = ["loop", "turn_end", "approval", "question", "error", "device", "reply_proposals"];
