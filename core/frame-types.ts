import type { Scope } from "./chat-scope.ts";
import type { AskedBy } from "./attention/priority.ts";
import type { ReasoningEffort } from "./models.ts";

export interface LocalAgent {
  id: string;
  name: string;
  description: string | null;
  model: string | null;
  /** The agent's own effort (`reasoning_effort`), context window and the like, as its record keeps them. */
  model_settings: Record<string, unknown>;
  tags: string[];
  favourite: boolean;
  /** The first line of the system prompt, for orientation; the prompt is the agent record's, not editable here. */
  system_head: string | null;
  /** The Mac the agent lives on (plan 023), or null when its record names none: then it lives on the Mac that has it. */
  home_mac: string | null;
}

/** One file of an agent's memory, its path relative to the memory root with forward slashes, as the `agent` frame lists them. */
export interface MemoryFile {
  path: string;
  bytes: number;
  modified_at: string;
}

/** One skill in an agent's memory (its skills/ folder), named by its folder. */
export interface MemorySkill {
  name: string;
  path: string;
  /** From the SKILL.md frontmatter, or its first heading. */
  description: string | null;
}

/** One commit to an agent's memory repo, as the `agent` and `memory_commits` frames carry it; `at` is ISO time. */
export interface MemoryCommit {
  sha: string;
  message: string;
  at: string;
  files: string[];
  /** The committer: the agent's name, or "Reflection Subagent" for a sleep-time pass (mod/reflection.ts). */
  author: string;
}

/** Where a memory skill came from: written by the agent itself, or installed from somewhere else (mod/skill-sources.ts). */
export type SkillOrigin = "self" | "other";

/** Where refreshing an installed skill fetches it from. */
export type SkillSource =
  /** A git checkout on this Mac; refresh pulls it. `rel` is the skill folder inside it. */
  | { kind: "checkout"; repo: string; rel: string; label: string }
  /** A plain folder on this Mac (no git); refresh copies from it. */
  | { kind: "folder"; path: string; label: string }
  /** A GitHub repository; refresh clones it shallowly. `path` is the skill folder inside it. */
  | { kind: "github"; url: string; path: string; ref: string | null; label: string };

export interface SkillProvenance {
  origin: SkillOrigin;
  /** Commits after the last install/refresh: the agent changed its copy. */
  edited: boolean;
  /** Where refresh would fetch from; null for a self skill or an other skill nobody told us the source of. */
  source: SkillSource | null;
}

export type MemorySkillInfo = MemorySkill & SkillProvenance;

/** How refreshing an installed skill went (`skill_refreshed`): already current, replaced with upstream, or staged for the agent to reconcile with its own edits. */
export type RefreshOutcome =
  | { outcome: "current"; label: string }
  | { outcome: "replaced"; label: string; changed: string[]; sha: string | null }
  | { outcome: "reconcile"; label: string; changed: string[]; upstream_path: string; prompt: string };

export interface GlobalSkill {
  name: string;
  /** Where the folder really is (the link target), or the folder itself. */
  path: string;
  is_link: boolean;
  description: string | null;
  /** Where it came from, when known (mod/skill-sources.ts describeGlobal): the checkout a link points into, or the repo the `skills` CLI recorded. */
  source?: string | null;
}

export interface ReflectionState {
  /** The newest memory commit a reflection pass made, or null when no pass has changed memory. */
  last_commit: MemoryCommit | null;
}

/** The two ways into the listener: the tailnet (a 100.x peer, or `tailscale serve` on loopback) or the Wi‑Fi. */
export type DeviceVia = "tailscale" | "lan";

export interface LocalDigest {
  last_role: "user" | "assistant" | null;
  last_assistant_text: string | null;
  /** Who sent the last message into the conversation: the inbox's score tells a reply to you from a cron's report by it. */
  last_ask: AskedBy | null;
}

/**
 * Where a chat lives when it is not on this Mac (plan 023, U4): the Mac's id and name, and whether it can be reached
 * now. Absent on this Mac's own chats.
 */
export interface ChatHome {
  home?: string;
  home_name?: string;
  reachable?: boolean;
}

/** One open chat in the Inbox list the mod sends (`flow`): the conversation, its agent, and its digest. Archived chats are left out. */
export interface FlowRow extends LocalDigest, ChatHome {
  id: string;
  agent_id: string;
  agent_name: string | null;
  title: string | null;
  last_message_at: string | null;
  archived: false;
  labels?: string[];
  /** The person's one line on what the chat is for (plan 049); null when none, absent from a mod that predates it. */
  purpose?: string | null;
  /** A suggestion saved as a draft waits in the chat's message box (plan 049, R9): the card says so. */
  has_draft?: boolean;
  /** That draft's text, which fills the chat's message box when it opens empty (plan 049, KTD7); null when none. */
  draft_text?: string | null;
  /** The folder the chat works in; null when it has none of its own. */
  cwd?: string | null;
  /** The replies its agent proposed that wait on the person or are being drafted (plan 067, KTD9): the card is blocked. */
  reply_proposals?: ReplyProposal[];
  /** Active goal title when this chat belongs to a tracked goal or [Goal] · Check-ins. */
  goal_title?: string | null;
  /**
   * An outside card (plan 067, KTD1): a Gmail or Slack thread or a Jira ticket, not a chat. Its `agent_id` is `account:<account_id>` and
   * its `id` is `<thread_id>#<generation>`, so moving the account's owner keeps the card's marks, and the card after a
   * hand-off starts clean. Absent on a chat's row.
   */
  kind?: "outside";
  /** What an outside card shows and acts on; present exactly when `kind` is `outside`. */
  outside?: OutsideFacts;
}

export interface NotSentReply {
  outbox_id: string;
  text: string;
  reason: string;
  at: string;
}

/**
 * An outside card's own facts (plan 067, R10): the account and its owner, who wrote last and about what, the thread's
 * last few messages as plain text, and the chat a hand-off took it to. Message text stays on this Mac's clients and
 * paired Macs; it reaches a model only through a hand-off or the owner's tools (R23).
 */
export interface OutsideFacts {
  account_id: string;
  provider: AccountProvider;
  /** The account as the card names it: the mailbox's address, or the workspace's name. */
  account_label: string;
  thread_id: string;
  /** Rises with each hand-off, so a new message after one is a new card (R19). */
  generation: number;
  owner_agent_id: string;
  /** The owner's name; null when its record gives none. */
  owner_name: string | null;
  /** Who wrote the newest message, as the card shows it. */
  sender: string;
  /** The sender's email address, which email focus is learned by (R9); null for Slack. */
  sender_address: string | null;
  /** The subject, or a Slack message's first line. */
  subject: string;
  /** The last few messages as plain text, oldest first. */
  lines: string[];
  newest_message_id: string;
  newest_at: string;
  /** The chat the thread was handed to before; null when it never was. */
  handoff_conversation_id: string | null;
  /** Why the account is not watched now (R22); null while it is connected. */
  disconnected: AccountDisconnectCause | null;
  /**
   * Whether the thread is unread in its service (plan 070, KTD2). For email it is Gmail's own read state, which the
   * card's unread follows, since reading a mail in Gmail keeps its card; a Slack card is always unread until it ends.
   * A paired Mac on a loki older than plan 070 sends no value, which reads as unread, as the mod reads its own records.
   */
  unread_out_there?: boolean;
  /** How directly the newest message is meant for the person (plan 073); absent from an older loki. */
  reach?: OutsideReach | null;
  /** Where a Slack message was posted, as `#channel`; null for a DM and for mail (plan 073). */
  place?: string | null;
  /** The sender's photo: a Slack profile image's address; null for mail (plan 073). */
  sender_avatar?: string | null;
  /** Whether this is the only connected account of its service, so the card need not name it (plan 073). */
  only_account?: boolean;
  /** A Gmail thread one of whose messages is starred (plan 097, U9); absent when it is not, and from an older loki. */
  starred?: boolean;
  /**
   * The person's mail reply that did not go (plan 096): its words, why, and when. The card says "not sent" with send
   * again and discard until one of them settles it. Absent while there is none, and from an older loki.
   */
  not_sent?: NotSentReply | null;
  /**
   * Comments the owning agent proposed on a Jira ticket and the person approved (plan 2026-11-10-1451, KTD18), oldest
   * first, waiting for the card's comment box until the person sends one or the agent takes it back. Absent when there
   * are none, and on every other kind of card.
   */
  seeds?: OutsideSeed[];
}

/**
 * An approved comment waiting for a Jira card's comment box (plan 2026-11-10-1451, KTD18): the proposal it came from,
 * its text, and when it was approved, which is what makes a card that had been read come up again. Nothing is posted
 * until the person sends it from the box.
 */
export interface OutsideSeed {
  /** The reply proposal's id, so a box adds the same seed once. */
  id: string;
  text: string;
  /** ISO time of the approval. */
  at: string;
}

/**
 * How directly a card's newest message is meant for the person (plan 073): a Slack DM or a mail to them, a mention of
 * them, a reply in their thread or a Jira ticket assigned to them, a mention of a user group they are in, a mail not
 * addressed to them or a Jira ticket they only watch, @channel or a mailing list, a mail sent by a machine.
 * `core/outside-reach.ts` orders them.
 */
export type OutsideReach = "dm" | "to_you" | "mention" | "thread" | "assigned" | "group" | "not_to_you" | "watching" | "channel" | "list" | "automated";

/**
 * One of the person's moves on an outside card, for the ledger (plans 069 and 070): read (⌘]), later (⌘[), archive,
 * label, their reply, a hand-off to the owning agent, or an undo of the last of those; how it was made (a key or a
 * click on the Mac, a swipe or a tap on the phone; null when the box's own send made it), and how long the card was on
 * top first, when the app knows. `next` is what ⌘] was called before plan 070, kept so older clients still reach the
 * ledger; clients send `read` now.
 */
export interface OutsideMove {
  action: "read" | "later" | "archive" | "label" | "reply" | "handoff" | "undo" | "next";
  via: "key" | "click" | "swipe" | "tap" | null;
  dwell_ms: number | null;
  /** ISO time the move's rest brings the card back (read and later, and a reply followed by either); null when none. */
  return_at?: string | null;
  /** The Gmail label ids a label move put on; null for every other move. */
  labels?: string[] | null;
  /** Whether the person chose the return time themselves, at the second ⌘[ (R7). */
  picked?: boolean;
  /** For a reply, the key that followed it (R11); null for every other move. */
  after_reply?: ReplyThen | null;
}

/** A move loki writes back to an outside card's service (plan 070, KTD3). */
export type OutsideWrite = "archive" | "read" | "unread" | "label";

/** What one write-back did to one message: the Gmail labels it put on and took off, so an undo takes back just those. */
export interface OutsideMessageChange {
  message_id: string;
  labels_added: string[];
  labels_removed: string[];
}

/**
 * What a write-back changed (plan 070, KTD3), kept by the client so an undo (R14) puts back exactly that. `messages`
 * lists only the messages whose labels changed; a Slack write has none, since Slack has no labels. `ended` says the
 * move ended the card in loki (an archive, or reading a Slack card), and `was_unread` how loki showed the thread before.
 */
export interface OutsideChange {
  move: OutsideWrite;
  messages: OutsideMessageChange[];
  ended: boolean;
  was_unread: boolean;
}

/**
 * The move that follows a reply the person sent from an outside card (plan 070, R11, KTD6): mark the thread read, leave
 * it unread and waiting for an answer (`later`), or archive it; or none (`stay`, plan 083), so the card stays for the
 * person's own next move, as Enter leaves a Slack card.
 */
export type ReplyThen = "read" | "later" | "archive" | "stay";

/**
 * How a reply went (plan 070, KTD6): it was sent, and the move after it is told apart, so a move that failed can be
 * tried again without sending the reply twice. `then_error` is that move's reason when it failed, and `change` what it
 * wrote, for an undo, or null when it failed or wrote nothing.
 */
export type OutsideReplied =
  | {
      sent: true;
      then_error: string | null;
      change: OutsideChange | null;
      /** What the send made, as the service named it: a thread id or a Slack `<channel>:<ts>`. */
      created?: string | null;
    }
  | { sent: false; undone: true };

/** How a mail reply is addressed (plan 076): to the sender, to everyone on the newest message, or forwarded to no one yet. */
export type MailMode = "reply" | "reply_all" | "forward";

/**
 * What the person chose on a mail card's recipients line (plan 076): the mode, who it goes to, the address it is sent
 * from (null for the one the mail came to), and whether their Gmail signature goes under it. A reply sent without it
 * goes to all, from that address, with the signature, as a reply from before plan 076 did, plus the signature.
 */
export interface MailAddressing {
  mode: MailMode;
  to: string[];
  cc: string[];
  bcc: string[];
  from: string | null;
  signature: boolean;
}

/** One address the person sends from in Gmail (plan 076): the address, the name it shows, and its signature as plain text. */
export interface MailSender {
  address: string;
  name: string;
  signature: string;
}

/**
 * Someone in a Slack workspace the person can mention (plan 082): Slack's id for them, the handle a reply names them
 * by (`@handle`), the name Slack shows, and their photo.
 */
export interface SlackPerson {
  id: string;
  handle: string;
  name: string;
  avatar: string | null;
}

/** Someone the account has mail with (plan 076), for the recipients line's suggestions: the name they show, if any, and their address. */
export interface MailPerson {
  name: string;
  address: string;
}

/**
 * What a mail card's recipients line starts from (plan 076), read on the Mac the account lives on: who reply and reply
 * all go to, the addresses the person sends from with the default for this thread, the subject, and the people the
 * account has mail with, most often and most lately first.
 */
export interface MailCompose {
  modes: Record<"reply" | "reply_all", { to: string[]; cc: string[] }>;
  from: MailSender[];
  default_from: string;
  subject: string;
  people: MailPerson[];
}

/** One of an account's Gmail labels (plan 070, R12): Gmail's own (`system`, as STARRED) or one the person made (`user`). */
export interface AccountLabel {
  id: string;
  name: string;
  type: "system" | "user";
}

/**
 * One message of an outside card's thread as the card draws it (plan 068): who wrote it, when (ISO, "" when unknown), its
 * text as plain text, and whether the account's own person wrote it.
 */
export interface OutsideMessage {
  /** The message's id in its service (Gmail's id, Slack's ts); unique within its thread. */
  id: string;
  sender: string;
  at: string;
  text: string;
  mine: boolean;
  /**
   * A mail's HTML as its sender wrote it, which the card draws in a frame where no script or form runs; absent for
   * Slack, for mail with only a plain part, and from a Mac on a loki older than this field.
   */
  html?: string;
  /**
   * The sender's photo: a Slack profile image (plan 074) or a Jira comment author's 48 px avatar (plan 091); absent for
   * mail, for a sender with none, and from an older loki.
   */
  avatar?: string;
  /** A reply under the card's thread's first message, drawn indented as an open thread (plan 074). */
  in_thread?: boolean;
  /** Not yet read by the person in Slack, so the card draws the New line before the first such message (plan 074). */
  unread?: boolean;
  /** How many replies a channel message around the card has in its own thread, which the card does not open. */
  replies?: number;
  /** The channel has more messages after this one than the card shows (plan 074). */
  more_after?: boolean;
  /**
   * A Slack message read the way Slack draws it (plan 075), or a Jira comment's document in the same shape (plan 091);
   * absent for mail, for a Jira field change, and from an older loki, which draw `text`.
   */
  body?: SlackBlock[];
  /** What a Slack app attached under its message (plan 075). */
  attachments?: SlackAttachment[];
  /**
   * One of the messages that brought the card into the Flow (plan 077, R12), which a Slack card draws with Slack's
   * mention look; a Jira card gives that look to `mentions_me` instead (plan 091).
   */
  brought?: boolean;
  /**
   * A Jira comment that mentions the person (plan 091, Decision 4), drawn with Slack's mention look: any event brings a
   * Jira card, so a look on every new comment would say nothing. Absent for mail and Slack, and from an older loki.
   */
  mentions_me?: boolean;
  /**
   * New replies in this channel message's own thread (plan 077, R11): how many, or true when there are some but they
   * could not be counted. The card offers to open that thread.
   */
  new_replies?: number | true;
  /**
   * A message's reactions as Slack shows them under it (plan 079), in Slack's order, or a mail's Gmail reactions folded
   * from the reaction mails that answer it, in the order they came; absent when it has none.
   */
  reactions?: SlackReaction[];
  /**
   * True when Gmail takes a reaction to this mail. Absent for list mail, more than 20 people in To and Cc, mail where
   * the person is only in Bcc, encrypted mail, a mail with 20 of the person's reactions, Slack, Jira, and an older loki.
   */
  reactable?: true;
  /**
   * The files shared in a Slack message (plan 080) or a Jira comment (plan 093), shown as chips under it; absent when
   * it has none.
   */
  slack_files?: SlackFile[];
  /** A mail's To and Cc headers as written (plan 078), for its header line; absent for Slack and from an older loki. */
  to?: string;
  cc?: string;
  /** The files a mail carries, by name and size in bytes (plan 078), shown as chips; absent when it has none. */
  files?: MailFile[];
  /**
   * The pictures pasted into a mail: each part's Content-ID, without its angle brackets, to the
   * chat-images file name served at `/chat-images/<name>`, which the card draws where the HTML names it as `cid:`.
   * Absent for Slack and Jira, for a mail without pasted pictures, and from an older loki.
   */
  inline_images?: Record<string, string>;
}

/** A file a mail carries, as its card lists it (plan 078): its name and its size in bytes. */
export interface MailFile {
  name: string;
  size: number;
}

export interface OutsideRead {
  messages: OutsideMessage[];
  /** Null for mail, and from a Mac on a loki older than plan 077, which reads the whole view at once. */
  window: OutsideWindow | null;
  /** A Jira ticket's address in the browser (R14), on the site's own domain; absent for mail and Slack. */
  link?: string;
  /**
   * A Jira card's ticket (plan 089): its header, fields, description and what changed since the card was last read.
   * Given with the opening window only, not with a load of earlier comments; absent for mail and Slack, and from a Mac
   * on a loki older than plan 089, whose Jira messages are its comments and field changes together.
   */
  ticket?: JiraCardTicket;
}

/**
 * A Jira ticket as its card shows it (plan 089, Decisions 1-4): the type, key and project of its header, its summary as
 * the title, a fixed set of fields, its description as plain lines (KTD15), and the changes someone else made since
 * the card's dealt mark. The card's messages are the ticket's comments alone.
 */
export interface JiraCardTicket {
  key: string;
  summary: string;
  /** The issue type, as in `Task` or `Bug`; null when Jira gave none. */
  type: string | null;
  /** The project's name; null when Jira gave none. */
  project: string | null;
  fields: JiraCardFields;
  /** The description as plain lines, top to bottom; empty when the ticket has none. */
  description: string[];
  /**
   * The shown parts someone else changed since the dealt mark, one entry for each, in the order of their newest change.
   * `field` is the name Jira's history gives it: `status`, `assignee`, `reporter`, `priority`, `Sprint`, `labels`,
   * `description`, `summary`, `issuetype` or `project`.
   */
  changed: JiraFieldChange[];
  /** The fields the card does not show (rank, story points and the like) that someone else changed since the dealt mark. */
  also_changed: JiraOtherChange[];
  /** How many comments the ticket has in all, which the card's window of them may show only some of. */
  comment_count: number;
}

/** The fields a Jira card shows (plan 089, Decision 2), each null, or empty for labels, when the ticket has none. */
export interface JiraCardFields {
  status: string | null;
  /** People by the names Jira shows. */
  assignee: string | null;
  reporter: string | null;
  priority: string | null;
  /** The sprint the ticket is in; null on a site without a sprint field. */
  sprint: string | null;
  labels: string[];
}

/**
 * A shown field changed by someone else since the card's dealt mark (plan 089, Decision 3): what it was before the
 * first such change, what the newest made it, and who made the newest and when. Changes the person made themselves are
 * never new, and one of theirs after someone else's means they have seen it. The description's old and new text are
 * left out (null): the card shows its text and marks it edited. Values are as Jira's history writes them, so labels
 * are one text, parted by spaces.
 */
export interface JiraFieldChange {
  field: string;
  from: string | null;
  to: string | null;
  /** Who made the newest change, by the name Jira shows. */
  by: string;
  /** When, in UTC to the millisecond. */
  at: string;
}

/** A field the card does not show that someone else changed since the dealt mark: its name in Jira's history, who and when. */
export interface JiraOtherChange {
  field: string;
  by: string;
  at: string;
}

/** Which of a Slack card's two views a window is (plan 077, R10): one thread alone, or the channel or DM around it. */
export type SlackCardView = "thread" | "channel";

/**
 * What a Slack card asks for beyond its opening window (plan 077, R3, R11): a view and its thread, and 20 more messages
 * before or after the message `from`. Asking nothing gets what the card opens on.
 */
export interface OutsideWindowAsk {
  view?: SlackCardView;
  /** The thread a thread view shows, by its first message's ts. */
  thread_ts?: string;
  direction?: "before" | "after";
  from?: string;
  /**
   * With `direction: "after"` on a Slack channel or DM, the first message the card shows: the read also answers the
   * shown messages from it to `from`, both included, so the card can take their reactions as they are now. A mod older
   * than this ignores it and answers the newer messages alone.
   */
  shown_from?: string;
  /**
   * A Jira card drawn as its ticket (plan 089): its comments alone, and with the opening window the ticket itself. Left
   * out, as an app older than plan 089 leaves it, the card's messages are its comments and field changes together.
   */
  ticket?: boolean;
}

/**
 * The window a Slack card was given (plan 077): its view, the thread it shows, and what more there is on each side,
 * as a count when Slack tells loki, else whether there is any.
 */
export interface OutsideWindow {
  view: SlackCardView;
  thread_ts: string | null;
  more_before: number | boolean;
  more_after: number | boolean;
}

/**
 * A run of a Slack message's words as the card draws it (plan 075): text in its styles, a link with its address, a
 * mention of a person, channel or group, or an emoji, which is the character itself, else the workspace's own image.
 */
export type SlackSpan =
  | { kind: "text"; text: string; bold?: true; italic?: true; strike?: true; code?: true }
  | { kind: "link"; text: string; url: string; bold?: true; italic?: true; strike?: true }
  | { kind: "mention"; text: string }
  | { kind: "emoji"; text: string; image?: string };

/**
 * One emoji reaction on a Slack message (plan 079): Slack's name for it (`eyes`, `+1::skin-tone-2`), how many people
 * reacted with it, whether the person is one of them, and the emoji to draw, a character or the workspace's own image;
 * null when loki does not know the name, so the card shows `:name:`.
 */
export interface SlackReaction {
  name: string;
  count: number;
  mine: boolean;
  emoji: Extract<SlackSpan, { kind: "emoji" }> | null;
}

/** An emoji the person can react with (plan 079): Slack's name for it and how it draws. */
export interface EmojiChoice {
  name: string;
  emoji: Extract<SlackSpan, { kind: "emoji" }>;
}

/** A paragraph of a Slack message (plan 075): ordinary lines, a `>` quote, or a code block. */
export interface SlackBlock {
  kind: "text" | "quote" | "code";
  spans: SlackSpan[];
}

/**
 * What a Slack app attached to a message (plan 075): a lead line above it, a title that may link somewhere, its text
 * and fields, and the bar colour the app chose (`#rrggbb`), all optional as Slack's are.
 */
export interface SlackAttachment {
  pretext?: SlackBlock[];
  title?: SlackSpan[];
  body?: SlackBlock[];
  fields?: Array<{ title: string; value: SlackBlock[] }>;
  color?: string;
}

/**
 * A file shared in a Slack message (plan 080): its title, the kind Slack names it ("PDF", "PNG"), its size in bytes and
 * its page in Slack, each null when Slack gave none, and a picture's thumbnail. A file deleted since, or hidden by the
 * workspace's plan, keeps only that `gone` reason. A Jira comment's file takes the same shape (plan 093), its link the
 * file on the Jira site, or the ticket when it could not be matched to one of the ticket's attachments.
 */
export interface SlackFile {
  name: string;
  kind: string | null;
  size: number | null;
  link: string | null;
  gone?: "deleted" | "hidden";
  /**
   * A picture's thumbnail as the card draws it: the name its account's Mac saved it under, served as a message's
   * pictures are (`/chat-images/<name>`, plan 029), and its size in pixels; absent for any other file.
   */
  preview?: { name: string; width: number; height: number };
}

/** The chat a hand-off proposes (plan 067, KTD12): one of the owner's chats, or a new chat with it by this title. */
export type HandoffTarget = { kind: "existing"; conversation_id: string; title: string } | { kind: "new"; title: string };

/**
 * What handing an outside card's thread off proposes (plan 067, R15): the chat loki picked and the owner's other open
 * chats to pick from instead, newest first. `note` says why the chat the thread went to before is not proposed.
 */
export interface HandoffProposal {
  account_id: string;
  thread_id: string;
  owner_agent_id: string;
  proposed: HandoffTarget;
  choices: Array<{ conversation_id: string; title: string }>;
  note: string | null;
}

/**
 * Where a suggestion's message goes (plan 049, R1): an existing chat of any agent, or a new chat of an agent in a
 * folder.
 */
export type SuggestionTarget = { agent_id: string; conversation_id: string } | { agent_id: string; folder: string };

/**
 * Where a suggestion stands: waiting on the person, being sent, or settled by sending it, saving it as a draft,
 * rejecting it, or its agent taking it back.
 */
export type SuggestionStatus = "pending" | "sending" | "sent" | "drafted" | "rejected" | "withdrawn";

/** A message an agent suggests for another chat (plan 049), kept on the chat it was made in until the person acts. */
// oxlint-disable-next-line typescript/consistent-type-definitions -- kept in ChatInfo, a pi-durable document
export type Suggestion = {
  id: string;
  title: string;
  /** The message as it would be sent. */
  text: string;
  target: SuggestionTarget;
  status: SuggestionStatus;
  /** Why an action was refused or failed, shown on the card; absent or null when nothing went wrong. */
  reason?: string | null;
  /** Who settled it and when. */
  decided_by?: string | null;
  decided_at?: string | null;
  created_at: string;
  /** The chat made for a new-chat target, kept once made so a retry never makes a second one. */
  made_conversation_id?: string | null;
};

/**
 * Where a reply proposal stands (plan 067; plan 2026-11-14-1134, KTD3): waiting on the person, held for its undo and
 * being sent after their Send, or settled: sent, rejected by the person, or taken back (a move of the account).
 * `drafted` is settled from before replies were sent, when approving wrote a draft; nothing new becomes it.
 */
export type ReplyProposalStatus = "pending" | "sending" | "sent" | "drafted" | "rejected" | "withdrawn";

/**
 * A reply an agent proposes in a thread of its account (plan 067, R18; plan 2026-11-14-1134), kept on its chat until
 * the person acts. Only their Send sends it, held 10 seconds with Undo, as the person, in that same thread. The people
 * it goes to come from the thread, never from the agent: Gmail's reply-all to the newest message, Slack's same
 * conversation and thread (`place`), or the Jira ticket.
 */
export interface ReplyProposal {
  id: string;
  account_id: string;
  provider: AccountProvider;
  /** The account as a card names it: the mailbox's address, or the workspace's name. */
  account_label: string;
  thread_id: string;
  /** The thread's subject, or a Slack thread's first line. */
  subject: string;
  /** Gmail: who the reply goes to and is copied to, as the card shows them; empty for Slack and Jira. */
  to: string[];
  cc: string[];
  /** Slack: where the reply goes, in words ("the DM with Grace", "the thread in #ops"); Jira: the ticket's key; null for Gmail. */
  place: string | null;
  /** The text as the agent wrote it, or as the person last edited it on a Send. */
  text: string;
  /** The text as the agent originally proposed it when the person edited `text` before sending. */
  proposed_text?: string;
  /** The ticket title as the agent originally proposed it when the person edited `subject` before sending. */
  proposed_subject?: string;
  status: ReplyProposalStatus;
  /** Why an action was refused or a send did not go, shown on the card; null when nothing went wrong. */
  reason: string | null;
  created_at: string;
  /** Who pressed Send (while sending, and once sent), rejected it, or withdrew it, and when it settled. */
  decided_by?: string | null;
  decided_at?: string | null;
  /** The files it carries, from the chat's folder, as they were when proposed; the ones the person took off are gone. */
  attachments?: ReplyAttachment[];
  /**
   * The outbox entry of its Send: the one held while sending, or the last one that did not go, which the next Send of a
   * Gmail reply looks for in the thread first, so it never goes twice (KTD9).
   */
  outbox_id?: string | null;
  /** Gmail, after a Send refused because the thread's people changed (R7): the bare addresses that joined and left. */
  people_added?: string[];
  people_removed?: string[];
  /** Jira: the names of its files already on the ticket from an earlier Send, which a later one does not attach again (KTD8). */
  attached?: string[];
  /**
   * Whether the thread had a record in Flow when the reply was proposed (plan 2026-11-14-1530, R10): a reply where it
   * had none says so on its card. Absent on one stored before, which could only be proposed where it had one.
   */
  in_flow?: boolean;
  /** Slack: people outside the workspace are in the conversation, read from Slack when proposed (R10). */
  shared_outside?: boolean;
  /** Jira: who Jira usually tells of the comment, read from the ticket when proposed (R10). */
  heard_by?: ReplyHeardBy;
  /**
   * The people the reply mentions (plan 2026-11-14-1530, KTD3), resolved when proposed or picked on the card, each
   * shown in the text as `@display`. Only those still in the text when it is sent are written as the service's own.
   */
  mentions?: ReplyMention[];
  /**
   * What the proposal starts, when it is not a reply in an existing thread: a new email
   * from a Gmail account, to `to` and `cc` under `subject`, a new Slack DM with `people`, or a new Jira ticket titled
   * `subject` and described by `text`, with the fields in `ticket`. Absent on a reply.
   */
  kind?: "email" | "dm" | "ticket";
  /** A new Jira ticket's fields, each as Jira named it when proposed; absent otherwise. */
  ticket?: ReplyTicket;
  /** A new Slack DM's people, each resolved in the workspace; absent otherwise. */
  people?: ReplyMention[];
  /**
   * What the send made, as the service named it: a new email's thread id, a Slack
   * post's `<channel>:<ts>`, or a new ticket's key; absent until sent, and where the service gave nothing back.
   */
  result?: string;
}

/** The fields of a new Jira ticket an agent proposes, each id beside the name the card shows. */
export interface ReplyTicket {
  project: string;
  project_name: string;
  type_id: string;
  type_name: string;
  assignee: ReplyMention | null;
  priority: { id: string; name: string } | null;
  labels: string[];
  /** The key of the ticket a sub-task goes under. */
  parent: string | null;
}

/**
 * Someone the card's `@` picker offers (plan 2026-11-14-1530, R18): the mention a pick stores, and one detail that tells
 * them apart from others of the same name (an address, a title, a handle), or null.
 */
export interface ReplyPersonChoice extends ReplyMention {
  detail: string | null;
}

/**
 * A person a reply mentions (plan 2026-11-14-1530, KTD3): the full name the text shows them by, and who they are in the
 * service, a Slack user id or a Jira account id, or for Gmail the address a mention adds to cc.
 */
export interface ReplyMention {
  display: string;
  id: string | null;
  address: string | null;
  /** Slack: they are not in the conversation, so the mention will not notify them (R22). */
  not_member?: boolean;
}

/**
 * Who Jira usually tells of a comment on a ticket (plan 2026-11-14-1530, R10): its assignee and reporter by name, its
 * watchers by count, and whether it is a service desk's ticket, whose customer sees a comment posted as loki posts one.
 */
export interface ReplyHeardBy {
  assignee: string | null;
  reporter: string | null;
  watchers: number;
  customer_sees: boolean;
}

/**
 * A file on a proposed reply (plan 2026-11-14-1134, R8): where it is in the chat's folder, and its size and MD5 when
 * the reply was proposed, so a Send sends the file the card named or refuses (R10). Its bytes are never kept.
 */
export interface ReplyAttachment {
  name: string;
  path: string;
  size: number;
  md5: string;
}

/**
 * A suggestion saved as a draft (plan 049, KTD7), kept on the chat it is for until that chat sends or the person
 * empties its box: its text, the suggestion it came from, and the chat that suggestion was made in.
 */
// oxlint-disable-next-line typescript/consistent-type-definitions -- kept in ChatInfo, a pi-durable document
export type SavedDraft = { text: string; suggestion_id: string; source: { agent_id: string; conversation_id: string } };

export interface RecentFolders {
  /** agentId → folders, most recently used first. */
  by_agent: Partial<Record<string, string[]>>;
  /** conversationDirName → folder, for the desk you are on. */
  by_conversation: Partial<Record<string, string>>;
}

/** Whether a path is a folder a chat can work in, and its git branch (`folder_status`, the answer to folder_check); `reason` says why not when `ok` is false. */
export interface FolderCheck {
  ok: boolean;
  path: string;
  branch: string | null;
  reason?: string;
}

export interface LanStatus {
  /** The persisted setting. `error` says whether the listener is up when this is true. */
  enabled: boolean;
  /** First non-internal IPv4 (en0 preferred), or null when the machine is off the network. */
  address: string | null;
  /** Every Wi‑Fi/Ethernet address; the tailnet's 100.x address is in `tailscale.ip`, not here. */
  addresses: string[];
  /** The Mac's Bonjour name with `.local`: what the QR and the bookmark carry, because it survives a new address on a new network. */
  host: string | null;
  port: number;
  /** A built canvas was found to serve. */
  app_served: boolean;
  /** A bind error (EADDRINUSE …) or a missing network; null when all is well. */
  error: string | null;
  /** Which route the QR encodes: the tailnet (Addendum 3) or the Wi‑Fi. Persisted when the user chose; else tailscale iff it runs. */
  via: LanVia;
  /** The tailnet's view of the Mac (mod/tailscale.ts); null when the listener was built without Tailscale. */
  tailscale: TailscaleStatus | null;
}

/** Which route the phone's QR code encodes: the tailnet or the Wi-Fi. */
export type LanVia = "tailscale" | "lan";

export interface TailscaleStatus {
  /** A CLI binary was found. False → say how to install it. */
  installed: boolean;
  /** BackendState === "Running": the Mac is on the tailnet right now. */
  running: boolean;
  /** The 100.x address, or null. */
  ip: string | null;
  /** The MagicDNS name, lower-cased, no trailing dot: `my-macbook-pro.tail1234.ts.net`. */
  name: string | null;
  /** `https://<name>` when `tailscale serve` proxies 443 to the listener; else null. */
  serve_url: string | null;
  /** The CLI's complaint (trimmed, ≤ 400 chars), or null when all is well. */
  error: string | null;
}

/** live: conversation exists. archived: the chat was archived. deleted: bound once, conversation gone. none: never bound (shared, orphan folder). */
export type ChatStatus = "live" | "archived" | "deleted" | "none";

export interface ChatMeta {
  title: string | null;
  status: ChatStatus;
  /** Which agent owns the conversation behind this desk. */
  agent_name: string | null;
  agent_id: string | null;
  /** The model this conversation runs on: its own override, else the agent's. */
  model: string | null;
  reasoning_effort: ReasoningEffort | null;
  /** The permission mode the daemon keeps for this conversation (default: unrestricted). */
  mode?: string | null;
  /** The person's labels on the chat (plan 022); absent from a mod that predates them. */
  labels?: string[];
  /** The person's one line on what the chat is for (plan 049); null when none, absent from a mod that predates it. */
  purpose?: string | null;
  /** A suggestion saved as a draft waits in the chat's message box (plan 049). */
  has_draft?: boolean;
  /** The folder the chat works in; null when it has none of its own. */
  cwd?: string | null;
}

export interface ChatSummary extends ChatMeta, ChatHome {
  scope: Scope;
  conversation_id: string | null;
  /** Pinned in loki's pins file (mod/pins.ts). */
  pinned?: boolean;
  active: boolean;
  last_active: string | null;
}

/** A paired phone as the canvas sees it: never its token hash (mod/devices.ts DeviceRecord adds that). */
export interface DeviceSummary {
  id: string;
  name: string;
  created_at: string;
  last_seen_at: string;
  /** Which route the phone's last request came in by (mod/lan.ts requestVia); absent for a phone not seen since this field existed. */
  last_via?: DeviceVia;
}

export interface TailnetDevice {
  /** Its name on the tailnet (the device's host name). */
  name: string;
  /** Its MagicDNS name, lower-cased, no trailing dot: what another Mac types to reach it. */
  address: string;
  /** "macOS", "iOS", "linux", "windows" … as Tailscale says. */
  os: string;
  online: boolean;
}

/** A Mac as loki names it (plan 023): its install id (`state/device-id`) and the Mac's own name. */
export interface MacIdentity {
  mac_id: string;
  name: string;
}

/** Another Mac paired with this one, as Preferences › Macs shows it: never the token it holds (mod/peers.ts PeerRecord adds that). */
export interface PeerSummary extends MacIdentity {
  /** Where this Mac reaches it: its tailnet name and port, as the person typed it or it sent when pairing. */
  host: string;
  paired_at: string;
  last_seen_at: string;
  /** Its loki build when last heard from, or null. */
  build: string | null;
  /** True when it speaks another peer protocol than this Mac: paired, but nothing syncs until one of them updates. */
  outdated: boolean;
  /** True while this Mac's peer link to it is open and speaking the same protocol (plan 023, U2). */
  reachable: boolean;
}

/** One MCP tool as Settings shows it (daemon/mcp/): its hints, whether it skips search, and its definition's cost. */
export interface McpToolView {
  name: string;
  description: string;
  read_only: boolean;
  destructive: boolean;
  always_load: boolean;
  /** About how many tokens its definition costs when loaded (name, description and schema, four characters a token). */
  tokens: number;
}

/** One MCP server as Settings shows and edits it. Secrets show as the `${keychain:…}` names the file holds. */
export interface McpServerView {
  /** Safe for tool names (`mcp__<name>__…`). */
  name: string;
  /** The key as written in mcp.json, which edits name. */
  entry: string;
  kind: "local" | "remote";
  /** `signin`: a remote server waiting for an OAuth sign-in (`signIn.url`). */
  state: "starting" | "connected" | "down" | "signin";
  /** A remote server that signs in with OAuth (one with no Authorization header of its own); null for any other. */
  sign_in: { url: string | null; signed_in: boolean } | null;
  error: string | null;
  purpose: string | null;
  tools: McpToolView[];
  /** About how many tokens loading every tool would cost. */
  tokens: number;
  config: { command: string; args: string[]; env: Record<string, string>; cwd: string | null } | { url: string; headers: Record<string, string> };
  /** The agents it is switched off for. */
  off_for: string[];
}

/**
 * One ACP agent as Preferences › Engines shows it (plan 020, R10): how loki starts it, and how it stands. `ready`: a
 * message went through; `started`: it starts, and sign-in shows on the first message; `not_found`: its command is
 * not on loki's PATH; `signed_out`: it said it needs signing in; `failed`: it failed for another reason; `unknown`:
 * not tried yet.
 */
export interface EngineView {
  id: string;
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  auth_method?: string;
  login?: string;
  /** Built into loki; `changed` when the person's file overrides how it starts. */
  builtin: boolean;
  changed: boolean;
  status: "ready" | "started" | "not_found" | "signed_out" | "failed" | "unknown";
  detail: string | null;
}

/** Preferences › Engines: the ACP agents and the file the person's own are kept in. */
export interface EnginesView {
  engines: EngineView[];
  config_path: string;
}

/** The MCP servers Settings shows (`chat_mcp`), with the problems found reading mcp.json and where that file is. */
export interface McpView {
  servers: McpServerView[];
  /** Entries in mcp.json that could not be read, one line each. */
  problems: string[];
  config_path: string;
}

/** The services an Inbox account connects (plan 067): a Gmail mailbox, a Slack workspace or a Jira site. */
export type AccountProvider = "gmail" | "slack" | "jira";
/**
 * Why an account stopped working, as an id the app turns into words and a way back (plan 067, R22): Google wants a new
 * sign-in, a workspace admin blocks the app, the Slack desktop app signed out, or the service keeps failing for now.
 */
export type AccountDisconnectCause = "sign_in_again" | "admin_blocks" | "slack_signed_out" | "temporarily_failing";
/** The Google services a Google account can let loki use (plan 2026-11-11 scripts, R16), as the app names them. */
export type GoogleService = "gmail" | "drive" | "sheets" | "docs" | "calendar";
/**
 * Where a Google account lets loki look people up by name (plan 2026-11-14-1530, KTD7): its saved contacts, the people
 * it has mailed (other contacts), and its organisation's directory. A grant apart from the services scripts use.
 */
export type GoogleContactSource = "contacts" | "other_contacts" | "directory";
/** Whether an account is watched: connected, or disconnected with its cause. */
export type AccountStatus = "connected" | { disconnected: AccountDisconnectCause };

/**
 * One connected account as the app sees it (plan 067, KTD2): which service, the address it shows (an email address, a
 * Slack workspace's name, or a Jira site's host), and the one agent that owns it. It never carries a token.
 */
export interface AccountView {
  /**
   * The provider and its stable id: `gmail:<address>`, `slack:<team_id>:<user_id>` or `jira:<host>:<account id>`
   * (mod/accounts.ts accountIdOf).
   */
  account_id: string;
  provider: AccountProvider;
  address: string;
  owner_agent_id: string;
  status: AccountStatus;
  connected_at: string;
  /**
   * The Google services a Gmail account's sign-in granted (plan 2026-11-11 scripts, R17). Absent on an account signed
   * in before loki asked for more than Gmail, which reads as Gmail only; absent on Slack and Jira accounts.
   */
  services?: GoogleService[];
  /**
   * Where a Gmail account's sign-in lets loki find people by name (KTD7). Absent on an account signed in before loki
   * asked, which finds people by address only until it signs in again; absent on Slack and Jira accounts.
   */
  contacts?: GoogleContactSource[];
}

/** A workspace signed in to the Slack desktop app on this Mac, as the person picks one to connect (plan 067, R21). */
export interface SlackWorkspaceView {
  team_id: string;
  team_name: string;
  /** The workspace's address, `https://<domain>.slack.com/`. */
  url: string;
  /** The person in that workspace, when the desktop app records it. */
  user_id: string | null;
}
