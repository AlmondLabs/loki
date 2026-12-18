import { Type } from "typebox";
import { HANDOFF_WAIT_MS } from "../frame-client.ts";
import type { MailAddressing, MailMode, OutsideMove, OutsideWindowAsk, ReplyThen } from "../frame-types.ts";
import {
  addressLike,
  allStrings,
  checkEmojiName,
  checkNonEmpty,
  checkOutboxId,
  checkThreadTs,
  compiledCheck,
  isAgentId,
  isNum,
  nothing,
  parseOutsideChange,
  replyMentionOf,
  reqNonEmpty,
  str,
  strOr,
  threadRef,
  withThread,
  type Raw,
} from "./primitives.ts";
import { BY_HOME, PHONE, SENDS_REPLY, push, request } from "./types.ts";

const OUTSIDE_MOVES: ReadonlyArray<OutsideMove["action"]> = ["read", "later", "archive", "label", "reply", "handoff", "undo", "next"];
const MOVE_VIAS: ReadonlyArray<NonNullable<OutsideMove["via"]>> = ["key", "click", "swipe", "tap"];
const REPLY_THENS: readonly ReplyThen[] = ["read", "later", "archive"];
const SEND_THENS: readonly ReplyThen[] = [...REPLY_THENS, "stay"];
const MAIL_MODES: readonly MailMode[] = ["reply", "reply_all", "forward"];
const MAX_RECIPIENTS = 100;

const checkOwnApp = compiledCheck(Type.Object({ client_id: Type.String(), client_secret: Type.String() }));

function parseMailAddressing(v: unknown): MailAddressing | null | string {
  if (v === undefined || v === null) return null;
  if (typeof v !== "object") return "mail must be an object";
  const m = v as Raw;
  const mode = MAIL_MODES.find((x) => x === m.mode);
  if (!mode) return "mail.mode must be reply, reply_all or forward";
  const lists: Record<"to" | "cc" | "bcc", string[]> = { to: [], cc: [], bcc: [] };
  for (const k of ["to", "cc", "bcc"] as const) {
    const l = m[k] ?? [];
    if (!Array.isArray(l) || !l.every(addressLike)) return `mail.${k} must be a list of addresses`;
    lists[k] = l;
  }
  if (lists.to.length + lists.cc.length + lists.bcc.length > MAX_RECIPIENTS) return "that reply goes to too many people";
  if (m.from !== undefined && m.from !== null && !addressLike(m.from)) return "mail.from must be an address";
  return { mode, ...lists, from: addressLike(m.from) ? m.from : null, signature: m.signature !== false };
}

const accountQuery = (m: Raw) =>
  checkNonEmpty(m.account_id) && str(m.query) && m.query.length <= 100
    ? { account_id: m.account_id, query: m.query, home: strOr(m.home, null) }
    : "account_id and query required";

const accountOutbox = (m: Raw) =>
  checkNonEmpty(m.account_id) && checkNonEmpty(m.outbox_id)
    ? { account_id: m.account_id, outbox_id: m.outbox_id, home: strOr(m.home, null) }
    : "account_id and outbox_id required";

export const accountsFrames = {
  account_list: request("accounts", nothing),
  account_move: request("accounts", (m: Raw) =>
    checkNonEmpty(m.account_id) && isAgentId(m.owner_agent_id)
      ? { account_id: m.account_id, owner_agent_id: m.owner_agent_id }
      : "account_id and owner_agent_id required",
  ),
  account_disconnect: request("accounts", reqNonEmpty("account_id")),
  account_thread_archive: request("account_thread_archived", threadRef, PHONE, { route: "home", relists: true }),
  account_thread_mark_read: request("account_thread_changed", threadRef, PHONE, { route: "home", relists: true }),
  account_thread_mark_unread: request("account_thread_changed", threadRef, PHONE, { route: "home", relists: true }),
  account_thread_label: request(
    "account_thread_changed",
    withThread((m) =>
      allStrings(m.labels) && m.labels.length > 0 && m.labels.every(Boolean) ? { labels: m.labels } : "labels required: one label id or more",
    ),
    PHONE,
    BY_HOME,
  ),
  account_thread_restore: request(
    "account_thread_changed",
    withThread((m) => {
      const change = parseOutsideChange(m.change);
      return change ? { change } : "change required, as a write-back answered it";
    }),
    PHONE,
    { route: "home", relists: true },
  ),
  account_labels_list: request(
    "account_labels",
    (m: Raw) => (checkNonEmpty(m.account_id) ? { account_id: m.account_id, home: strOr(m.home, null) } : "account_id required"),
    PHONE,
    BY_HOME,
  ),
  account_thread_read: request(
    "account_thread",
    withThread((m) => {
      const ask: OutsideWindowAsk = {};
      if (m.view === "thread" || m.view === "channel") ask.view = m.view;
      else if (m.view !== undefined) return "view must be thread or channel";
      if (checkNonEmpty(m.thread_ts)) ask.thread_ts = m.thread_ts;
      if (m.direction === "before" || m.direction === "after") ask.direction = m.direction;
      else if (m.direction !== undefined) return "direction must be before or after";
      if (checkNonEmpty(m.from)) ask.from = m.from;
      if (ask.direction && !ask.from) return "from required with direction";
      if (ask.direction === "after" && checkNonEmpty(m.shown_from)) ask.shown_from = m.shown_from;
      if (m.ticket === true) ask.ticket = true;
      return ask;
    }),
    PHONE,
    { ...BY_HOME, timeout_ms: 30_000 },
  ),
  account_attachment_prepare: request(
    "account_attachment_prepared",
    withThread((m) => {
      if (!checkNonEmpty(m.attachment_id)) return "attachment_id required";
      return {
        attachment_id: m.attachment_id,
        message_id: checkNonEmpty(m.message_id) ? m.message_id : null,
        part: checkNonEmpty(m.part) ? m.part : null,
        name: checkNonEmpty(m.name) ? m.name : null,
      };
    }),
    PHONE,
    { ...BY_HOME, timeout_ms: 30_000 },
  ),
  account_thread_reply: request(
    "account_thread_replied",
    (m: Raw) => {
      if (!checkNonEmpty(m.account_id) || !checkNonEmpty(m.thread_id) || !str(m.text) || !m.text.trim()) return "account_id, thread_id and text required";
      const then = m.then === undefined ? "archive" : SEND_THENS.find((t) => t === m.then);
      if (!then) return "then must be read, later, archive or stay";
      const mail = parseMailAddressing(m.mail);
      if (typeof mail === "string") return mail;
      if (m.outbox_id !== undefined && !checkOutboxId(m.outbox_id)) return "outbox_id must be a short id";
      if (m.thread_ts !== undefined && !checkThreadTs(m.thread_ts)) return "thread_ts must be a Slack message time";
      if (m.mentions !== undefined && m.mentions !== null && !(Array.isArray(m.mentions) && m.mentions.every((x: unknown) => replyMentionOf(x) !== null)))
        return "mentions must be a list of people, each with a display name and an id or address";
      return {
        account_id: m.account_id,
        thread_id: m.thread_id,
        text: m.text,
        then,
        mail,
        outbox_id: str(m.outbox_id) ? m.outbox_id : null,
        thread_ts: str(m.thread_ts) ? m.thread_ts : null,
        mentions: Array.isArray(m.mentions) ? m.mentions.flatMap((x: unknown) => replyMentionOf(x) ?? []) : [],
        home: strOr(m.home, null),
      };
    },
    PHONE,
    SENDS_REPLY,
  ),
  account_thread_compose: request("account_compose", threadRef, PHONE, { ...BY_HOME, timeout_ms: 30_000 }),
  account_thread_react: request(
    "account_thread_reacted",
    (m: Raw) => {
      if (!checkNonEmpty(m.account_id) || !checkNonEmpty(m.thread_id) || !checkNonEmpty(m.message_id)) return "account_id, thread_id and message_id required";
      if (!checkEmojiName(m.name)) return "name must be an emoji name";
      if (typeof m.on !== "boolean") return "on must be true or false";
      return { account_id: m.account_id, thread_id: m.thread_id, message_id: m.message_id, name: m.name, on: m.on, home: strOr(m.home, null) };
    },
    PHONE,
    { ...BY_HOME, timeout_ms: 30_000 },
  ),
  account_emoji_search: request("account_emoji", accountQuery, PHONE, BY_HOME),
  account_people_search: request("account_people", accountQuery, PHONE, BY_HOME),
  account_thread_unsend: request("account_thread_unsent", accountOutbox, PHONE, BY_HOME),
  account_thread_resend: request(
    "account_thread_replied",
    withThread((m) => (checkOutboxId(m.outbox_id) ? { outbox_id: m.outbox_id } : "account_id, thread_id and outbox_id required")),
    PHONE,
    SENDS_REPLY,
  ),
  account_thread_discard: request("account_thread_discarded", accountOutbox, PHONE, BY_HOME),
  account_thread_move: request(
    "account_move_kept",
    withThread((m) => {
      const action = OUTSIDE_MOVES.find((a) => a === m.action);
      if (!action) return "action must be read, later, archive, label, reply, handoff, undo or next";
      return {
        action,
        via: MOVE_VIAS.find((v) => v === m.via) ?? null,
        dwell_ms: isNum(m.dwell_ms) && m.dwell_ms >= 0 ? Math.round(m.dwell_ms) : null,
        return_at: str(m.return_at) && !Number.isNaN(Date.parse(m.return_at)) ? m.return_at : null,
        labels: allStrings(m.labels) ? m.labels : null,
        picked: m.picked === true,
        after_reply: REPLY_THENS.find((t) => t === m.after_reply) ?? null,
      };
    }),
    PHONE,
    BY_HOME,
  ),
  account_thread_handoff_propose: request("account_thread_handoff_proposal", threadRef, PHONE, BY_HOME),
  account_thread_handoff: request(
    "account_thread_handed_off",
    withThread((m) => ({ conversation_id: checkNonEmpty(m.conversation_id) ? m.conversation_id : null })),
    PHONE,
    { route: "home", relists: true, timeout_ms: HANDOFF_WAIT_MS },
  ),
  account_connect_gmail: request("account_signin", (m: Raw) => {
    if (!isAgentId(m.owner_agent_id)) return "owner_agent_id required";
    const accountId = checkNonEmpty(m.account_id) ? m.account_id : null;
    if (m.own_app === undefined || m.own_app === null) return { owner_agent_id: m.owner_agent_id, own_app: null, account_id: accountId };
    return checkOwnApp(m.own_app)
      ? { owner_agent_id: m.owner_agent_id, own_app: { client_id: m.own_app.client_id, client_secret: m.own_app.client_secret }, account_id: accountId }
      : "own_app needs client_id and client_secret";
  }),
  account_connect_slack: request("slack_workspaces", (m: Raw) =>
    isAgentId(m.owner_agent_id) ? { owner_agent_id: m.owner_agent_id, team_id: checkNonEmpty(m.team_id) ? m.team_id : null } : "owner_agent_id required",
  ),
  account_connect_jira: request("accounts", (m: Raw) => {
    if (!isAgentId(m.owner_agent_id)) return "owner_agent_id required";
    const [site, email, token] = [m.site, m.email, m.token].map((v) => (str(v) ? v.trim() : ""));
    if (!site || !email || !token) return "site, email and token required";
    return { owner_agent_id: m.owner_agent_id, site, email, token, account_id: checkNonEmpty(m.account_id) ? m.account_id : null };
  }),

  accounts_changed: push(),
} as const;
