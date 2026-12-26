import type { Scope } from "./chat-scope.ts";
import type { AskedBy } from "./attention/priority.ts";
import type { ReasoningEffort } from "./models.ts";

export interface LocalAgent {
  id: string;
  name: string;
  description: string | null;
  model: string | null;
  model_settings: Record<string, unknown>;
  tags: string[];
  favourite: boolean;
  system_head: string | null;
  home_mac: string | null;
}

export interface MemoryFile {
  path: string;
  bytes: number;
  modified_at: string;
}

export interface MemorySkill {
  name: string;
  path: string;
  description: string | null;
}

export interface MemoryCommit {
  sha: string;
  message: string;
  at: string;
  files: string[];
  author: string;
}

export type SkillOrigin = "self" | "other";

export type SkillSource =
  | { kind: "checkout"; repo: string; rel: string; label: string }
  | { kind: "folder"; path: string; label: string }
  | { kind: "github"; url: string; path: string; ref: string | null; label: string };

export interface SkillProvenance {
  origin: SkillOrigin;
  edited: boolean;
  source: SkillSource | null;
}

export type MemorySkillInfo = MemorySkill & SkillProvenance;

export type RefreshOutcome =
  | { outcome: "current"; label: string }
  | { outcome: "replaced"; label: string; changed: string[]; sha: string | null }
  | { outcome: "reconcile"; label: string; changed: string[]; upstream_path: string; prompt: string };

export interface GlobalSkill {
  name: string;
  path: string;
  is_link: boolean;
  description: string | null;
  source?: string | null;
}

export interface ReflectionState {
  last_commit: MemoryCommit | null;
}

export type DeviceVia = "tailscale" | "lan";

export interface LocalDigest {
  last_role: "user" | "assistant" | null;
  last_assistant_text: string | null;
  last_ask: AskedBy | null;
}

export interface ChatHome {
  home?: string;
  home_name?: string;
  reachable?: boolean;
}

export interface FlowRow extends LocalDigest, ChatHome {
  id: string;
  agent_id: string;
  agent_name: string | null;
  title: string | null;
  last_message_at: string | null;
  archived: false;
  labels?: string[];
  purpose?: string | null;
  has_draft?: boolean;
  draft_text?: string | null;
  cwd?: string | null;
  reply_proposals?: ReplyProposal[];
  goal_title?: string | null;
  /** Outside cards use `agent_id = account:<account_id>` and `id = <thread_id>#<generation>`. */
  kind?: "outside";
  outside?: OutsideFacts;
}

export interface NotSentReply {
  outbox_id: string;
  text: string;
  reason: string;
  at: string;
}

export interface OutsideFacts {
  account_id: string;
  provider: AccountProvider;
  account_label: string;
  thread_id: string;
  generation: number;
  owner_agent_id: string;
  owner_name: string | null;
  sender: string;
  sender_address: string | null;
  subject: string;
  lines: string[];
  newest_message_id: string;
  newest_at: string;
  handoff_conversation_id: string | null;
  disconnected: AccountDisconnectCause | null;
  unread_out_there?: boolean;
  reach?: OutsideReach | null;
  place?: string | null;
  sender_avatar?: string | null;
  only_account?: boolean;
  starred?: boolean;
  not_sent?: NotSentReply | null;
  seeds?: OutsideSeed[];
}

export interface OutsideSeed {
  id: string;
  text: string;
  at: string;
}

export type OutsideReach = "dm" | "to_you" | "mention" | "thread" | "assigned" | "group" | "not_to_you" | "watching" | "channel" | "list" | "automated";

export interface OutsideMove {
  action: "read" | "later" | "archive" | "label" | "reply" | "handoff" | "undo" | "next";
  via: "key" | "click" | "swipe" | "tap" | null;
  dwell_ms: number | null;
  return_at?: string | null;
  labels?: string[] | null;
  picked?: boolean;
  after_reply?: ReplyThen | null;
}

export type OutsideWrite = "archive" | "read" | "unread" | "label";

export interface OutsideMessageChange {
  message_id: string;
  labels_added: string[];
  labels_removed: string[];
}

export interface OutsideChange {
  move: OutsideWrite;
  messages: OutsideMessageChange[];
  ended: boolean;
  was_unread: boolean;
}

export type ReplyThen = "read" | "later" | "archive" | "stay";

export type OutsideReplied =
  | {
      sent: true;
      then_error: string | null;
      change: OutsideChange | null;
      created?: string | null;
    }
  | { sent: false; undone: true };

export type MailMode = "reply" | "reply_all" | "forward";

export interface MailAddressing {
  mode: MailMode;
  to: string[];
  cc: string[];
  bcc: string[];
  from: string | null;
  signature: boolean;
}

export interface MailSender {
  address: string;
  name: string;
  signature: string;
}

export interface SlackPerson {
  id: string;
  handle: string;
  name: string;
  avatar: string | null;
}

export interface MailPerson {
  name: string;
  address: string;
}

export interface MailCompose {
  modes: Record<"reply" | "reply_all", { to: string[]; cc: string[] }>;
  from: MailSender[];
  default_from: string;
  subject: string;
  people: MailPerson[];
}

export interface AccountLabel {
  id: string;
  name: string;
  type: "system" | "user";
}

export interface OutsideMessage {
  id: string;
  sender: string;
  at: string;
  text: string;
  mine: boolean;
  html?: string;
  avatar?: string;
  in_thread?: boolean;
  unread?: boolean;
  replies?: number;
  more_after?: boolean;
  body?: SlackBlock[];
  attachments?: SlackAttachment[];
  brought?: boolean;
  mentions_me?: boolean;
  new_replies?: number | true;
  reactions?: SlackReaction[];
  reactable?: true;
  slack_files?: SlackFile[];
  to?: string;
  cc?: string;
  files?: MailFile[];
  /** Maps Content-ID (without angle brackets) to `/chat-images/<name>` for `cid:` inline HTML images. */
  inline_images?: Record<string, string>;
}

export interface MailFile {
  name: string;
  size: number;
  id?: string;
  part?: string;
  mime_type?: string;
  preview?: { name: string; width: number; height: number };
}

export interface PreparedOutsideFile {
  key: string;
  name: string;
  mime_type: string;
  size: number;
  local_path?: string;
}

export interface OutsideRead {
  messages: OutsideMessage[];
  window: OutsideWindow | null;
  link?: string;
  ticket?: JiraCardTicket;
}

export interface JiraCardTicket {
  key: string;
  summary: string;
  type: string | null;
  project: string | null;
  fields: JiraCardFields;
  description: string[];
  changed: JiraFieldChange[];
  also_changed: JiraOtherChange[];
  comment_count: number;
  attachments?: SlackFile[];
}

export interface JiraCardFields {
  status: string | null;
  assignee: string | null;
  reporter: string | null;
  priority: string | null;
  sprint: string | null;
  labels: string[];
}

export interface JiraFieldChange {
  field: string;
  from: string | null;
  to: string | null;
  by: string;
  at: string;
}

export interface JiraOtherChange {
  field: string;
  by: string;
  at: string;
}

export type SlackCardView = "thread" | "channel";

export interface OutsideWindowAsk {
  view?: SlackCardView;
  thread_ts?: string;
  direction?: "before" | "after";
  from?: string;
  shown_from?: string;
  ticket?: boolean;
}

export interface OutsideWindow {
  view: SlackCardView;
  thread_ts: string | null;
  more_before: number | boolean;
  more_after: number | boolean;
}

export type SlackSpan =
  | { kind: "text"; text: string; bold?: true; italic?: true; strike?: true; code?: true }
  | { kind: "link"; text: string; url: string; bold?: true; italic?: true; strike?: true }
  | { kind: "mention"; text: string }
  | { kind: "emoji"; text: string; image?: string };

export interface SlackReaction {
  name: string;
  count: number;
  mine: boolean;
  emoji: Extract<SlackSpan, { kind: "emoji" }> | null;
}

export interface EmojiChoice {
  name: string;
  emoji: Extract<SlackSpan, { kind: "emoji" }>;
}

export interface SlackBlock {
  kind: "text" | "quote" | "code";
  spans: SlackSpan[];
}

export interface SlackAttachment {
  pretext?: SlackBlock[];
  title?: SlackSpan[];
  body?: SlackBlock[];
  fields?: Array<{ title: string; value: SlackBlock[] }>;
  color?: string;
}

export interface SlackFile {
  name: string;
  kind: string | null;
  size: number | null;
  link: string | null;
  id?: string;
  mime_type?: string;
  gone?: "deleted" | "hidden";
  preview?: { name: string; width: number; height: number };
}

export type HandoffTarget = { kind: "existing"; conversation_id: string; title: string } | { kind: "new"; title: string };

export interface HandoffProposal {
  account_id: string;
  thread_id: string;
  owner_agent_id: string;
  proposed: HandoffTarget;
  choices: Array<{ conversation_id: string; title: string }>;
  note: string | null;
}

export type SuggestionTarget = { agent_id: string; conversation_id: string } | { agent_id: string; folder: string };
export type SuggestionStatus = "pending" | "sending" | "sent" | "drafted" | "rejected" | "withdrawn";

// oxlint-disable-next-line typescript/consistent-type-definitions -- kept in ChatInfo, a pi-durable document
export type Suggestion = {
  id: string;
  title: string;
  text: string;
  target: SuggestionTarget;
  status: SuggestionStatus;
  reason?: string | null;
  decided_by?: string | null;
  decided_at?: string | null;
  created_at: string;
  made_conversation_id?: string | null;
};

export type ReplyProposalStatus = "pending" | "sending" | "sent" | "drafted" | "rejected" | "withdrawn";

export interface ReplyProposal {
  id: string;
  account_id: string;
  provider: AccountProvider;
  account_label: string;
  thread_id: string;
  subject: string;
  to: string[];
  cc: string[];
  place: string | null;
  text: string;
  proposed_text?: string;
  proposed_subject?: string;
  status: ReplyProposalStatus;
  reason: string | null;
  created_at: string;
  decided_by?: string | null;
  decided_at?: string | null;
  attachments?: ReplyAttachment[];
  outbox_id?: string | null;
  people_added?: string[];
  people_removed?: string[];
  attached?: string[];
  in_flow?: boolean;
  shared_outside?: boolean;
  heard_by?: ReplyHeardBy;
  mentions?: ReplyMention[];
  kind?: "email" | "dm" | "ticket";
  ticket?: ReplyTicket;
  people?: ReplyMention[];
  result?: string;
}

export interface ReplyTicket {
  project: string;
  project_name: string;
  type_id: string;
  type_name: string;
  assignee: ReplyMention | null;
  priority: { id: string; name: string } | null;
  labels: string[];
  parent: string | null;
}

export interface ReplyPersonChoice extends ReplyMention {
  detail: string | null;
}

export interface ReplyMention {
  display: string;
  id: string | null;
  address: string | null;
  not_member?: boolean;
}

export interface ReplyHeardBy {
  assignee: string | null;
  reporter: string | null;
  watchers: number;
  customer_sees: boolean;
}

export interface ReplyAttachment {
  name: string;
  path: string;
  size: number;
  md5: string;
}

// oxlint-disable-next-line typescript/consistent-type-definitions -- kept in ChatInfo, a pi-durable document
export type SavedDraft = { text: string; suggestion_id: string; source: { agent_id: string; conversation_id: string } };

export interface RecentFolders {
  by_agent: Partial<Record<string, string[]>>;
  by_conversation: Partial<Record<string, string>>;
}

export interface FolderCheck {
  ok: boolean;
  path: string;
  branch: string | null;
  reason?: string;
}

export interface LanStatus {
  enabled: boolean;
  address: string | null;
  addresses: string[];
  host: string | null;
  port: number;
  app_served: boolean;
  error: string | null;
  via: LanVia;
  tailscale: TailscaleStatus | null;
}

export type LanVia = "tailscale" | "lan";

export interface TailscaleStatus {
  installed: boolean;
  running: boolean;
  ip: string | null;
  name: string | null;
  serve_url: string | null;
  error: string | null;
}

export type ChatStatus = "live" | "archived" | "deleted" | "none";

export interface ChatMeta {
  title: string | null;
  status: ChatStatus;
  agent_name: string | null;
  agent_id: string | null;
  model: string | null;
  reasoning_effort: ReasoningEffort | null;
  mode?: string | null;
  labels?: string[];
  purpose?: string | null;
  has_draft?: boolean;
  cwd?: string | null;
}

export interface ChatSummary extends ChatMeta, ChatHome {
  scope: Scope;
  conversation_id: string | null;
  pinned?: boolean;
  active: boolean;
  last_active: string | null;
}

export interface DeviceSummary {
  id: string;
  name: string;
  created_at: string;
  last_seen_at: string;
  last_via?: DeviceVia;
}

export interface TailnetDevice {
  name: string;
  address: string;
  os: string;
  online: boolean;
}

export interface MacIdentity {
  mac_id: string;
  name: string;
}

export interface PeerSummary extends MacIdentity {
  host: string;
  paired_at: string;
  last_seen_at: string;
  build: string | null;
  outdated: boolean;
  reachable: boolean;
}

export interface McpToolView {
  name: string;
  description: string;
  read_only: boolean;
  destructive: boolean;
  tokens: number;
}

export interface McpServerView {
  name: string;
  entry: string;
  kind: "local" | "remote";
  state: "starting" | "connected" | "down" | "signin";
  sign_in: { url: string | null; signed_in: boolean } | null;
  error: string | null;
  purpose: string | null;
  tools: McpToolView[];
  tokens: number;
  config: { command: string; args: string[]; env: Record<string, string>; cwd: string | null } | { url: string; headers: Record<string, string> };
  off_for: string[];
}

export interface EngineView {
  id: string;
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  auth_method?: string;
  login?: string;
  builtin: boolean;
  changed: boolean;
  status: "ready" | "started" | "not_found" | "signed_out" | "failed" | "unknown";
  detail: string | null;
}

export interface EnginesView {
  engines: EngineView[];
  config_path: string;
}

export interface McpView {
  servers: McpServerView[];
  problems: string[];
  config_path: string;
}

export interface McpServerStatus {
  enabled: boolean;
  url: string;
  token: string | null;
}

export type AccountProvider = "gmail" | "slack" | "jira";
export type AccountDisconnectCause = "sign_in_again" | "admin_blocks" | "slack_signed_out" | "temporarily_failing";
export type GoogleService = "gmail" | "drive" | "sheets" | "docs" | "calendar";
export type GoogleContactSource = "contacts" | "other_contacts" | "directory";
export type AccountStatus = "connected" | { disconnected: AccountDisconnectCause };

export interface AccountView {
  /** Format: `gmail:<address>`, `slack:<team_id>:<user_id>`, or `jira:<host>:<account_id>`. */
  account_id: string;
  provider: AccountProvider;
  address: string;
  owner_agent_id: string;
  status: AccountStatus;
  connected_at: string;
  services?: GoogleService[];
  contacts?: GoogleContactSource[];
}

export interface SlackWorkspaceView {
  team_id: string;
  team_name: string;
  url: string;
  user_id: string | null;
}
