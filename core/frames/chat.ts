import { Type } from "typebox";
import { parseLink, isLinkDuration } from "../chat-links.ts";
import { LABEL_COLORS, chatLabels, labelName } from "../labels.ts";
import type { ReasoningEffort } from "../models.ts";
import type { SavedDraft } from "../frame-types.ts";
import {
  AgentIdSchema,
  NonEmptyStr,
  agent,
  allStrings,
  chatRef,
  checkEngineId,
  checkNonEmpty,
  checkSha,
  compiledCheck,
  isInstant,
  isNum,
  linkEnd,
  lokiMode,
  nothing,
  parseSuggestionTarget,
  replyMentionOf,
  reqNonEmpty,
  str,
  strOr,
  strings,
  withAgent,
  withChat,
  type Raw,
} from "./primitives.ts";
import { BY_CHAT, BY_CHAT_RELISTED, LISTED_EVENTS, PHONE, push, request } from "./types.ts";

const checkSuggestionAction = compiledCheck(Type.Union([Type.Literal("send"), Type.Literal("draft"), Type.Literal("reject")]));
const checkReplyAction = compiledCheck(Type.Union([Type.Literal("approve"), Type.Literal("undo"), Type.Literal("reject")]));
const checkSavedDraft = compiledCheck(
  Type.Object({
    text: NonEmptyStr,
    suggestion_id: Type.String(),
    source: Type.Object({ agent_id: AgentIdSchema, conversation_id: NonEmptyStr }),
  }),
);

const stringRecord = (v: unknown): Record<string, string> | null => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) {
    if (typeof x !== "string") return null;
    out[k] = x;
  }
  return out;
};

function mcpEdit(
  v: unknown,
): { command: string; args: string[]; env: Record<string, string>; cwd: string | null } | { url: string; headers: Record<string, string> } | null | string {
  if (v === null) return null;
  if (!v || typeof v !== "object") return "edit required (or null to remove)";
  const e = v as Raw;
  if (str(e.command)) {
    const env = e.env === undefined ? {} : stringRecord(e.env);
    return env ? { command: e.command, args: strings(e.args), env, cwd: strOr(e.cwd, null) } : "env must map names to strings";
  }
  if (str(e.url)) {
    const headers = e.headers === undefined ? {} : stringRecord(e.headers);
    return headers ? { url: e.url, headers } : "headers must map names to strings";
  }
  return "a server needs a command or a url";
}

const savedDraft = (v: unknown): SavedDraft | null => {
  if (!checkSavedDraft(v)) return null;
  return { text: v.text, suggestion_id: v.suggestion_id, source: { agent_id: v.source.agent_id, conversation_id: v.source.conversation_id } };
};

const suggestionRef = withChat((m) => (checkNonEmpty(m.suggestion_id) ? { suggestion_id: m.suggestion_id } : "suggestion_id required"));

export const chatFrames = {
  history_get: request(
    "history",
    (m: Raw) =>
      str(m.conversation_id)
        ? {
            agent_id: strOr(m.agent_id, null),
            conversation_id: m.conversation_id,
            limit: isNum(m.limit) ? m.limit : null,
            before: isNum(m.before) && m.before >= 0 ? m.before : null,
          }
        : "conversation_id required",
    PHONE,
    BY_CHAT,
  ),
  history_step_get: request(
    "history_step",
    (m: Raw) =>
      str(m.conversation_id) && isNum(m.row) && m.row >= 0
        ? { agent_id: strOr(m.agent_id, null), conversation_id: m.conversation_id, row: Math.floor(m.row) }
        : "conversation_id and row required",
    PHONE,
    BY_CHAT,
  ),
  flow_get: request("flow", nothing, PHONE),

  chat_open: request(
    "chat_state",
    withChat((m) => ({ mode: strOr(m.mode, null) })),
    PHONE,
    BY_CHAT,
  ),
  chat_approve: request(
    "chat_accepted",
    withChat((m) =>
      str(m.approval_id) && typeof m.allow === "boolean"
        ? {
            approval_id: m.approval_id,
            allow: m.allow,
            message: strOr(m.message, null),
            always: m.always === true,
            ...(typeof m.option_id === "string" && m.option_id ? { option_id: m.option_id } : {}),
          }
        : "approval_id and allow required",
    ),
    PHONE,
    BY_CHAT,
  ),
  chat_answer: request(
    "chat_accepted",
    withChat((m) =>
      str(m.question_id) && m.input && typeof m.input === "object" ? { question_id: m.question_id, input: m.input as Raw } : "question_id and input required",
    ),
    PHONE,
    BY_CHAT,
  ),
  chat_create: request(
    "chat_created",
    withAgent((m) => ({ cwd: strOr(m.cwd, null), title: strOr(m.title, null), home: strOr(m.home, null) })),
    PHONE,
    { route: "new-chat", relists: true },
  ),
  chat_send: request(
    "chat_accepted",
    withChat((m) => {
      if (!str(m.text)) return "text required";
      const images = Array.isArray(m.images)
        ? (m.images as Raw[]).filter((i) => str(i.media_type) && str(i.data)).map((i) => ({ media_type: i.media_type as string, data: i.data as string }))
        : [];
      return { text: m.text, images, send_id: strOr(m.send_id, null), context: strOr(m.context, null), ...(m.steer === true ? { steer: true } : {}) };
    }),
    PHONE,
    BY_CHAT,
  ),
  chat_abort: request("chat_done", chatRef, PHONE, BY_CHAT),
  suggestion_decide: request(
    "suggestion_decided",
    (m: Raw) => {
      const r = suggestionRef(m);
      if (typeof r === "string") return r;
      return checkSuggestionAction(m.action) ? { ...r, action: m.action } : "action must be send, draft or reject";
    },
    PHONE,
    BY_CHAT,
  ),
  suggestion_retarget: request(
    "suggestion_decided",
    (m: Raw) => {
      const r = suggestionRef(m);
      if (typeof r === "string") return r;
      const target = parseSuggestionTarget(m.target);
      return target ? { ...r, target } : "target needs agent_id and a conversation_id or a folder";
    },
    PHONE,
    BY_CHAT,
  ),
  reply_people_find: request(
    "reply_people_found",
    withChat((m) => {
      if (!checkNonEmpty(m.proposal_id)) return "proposal_id required";
      if (!str(m.query) || !m.query.trim() || m.query.length > 100) return "query required";
      return { proposal_id: m.proposal_id, query: m.query };
    }),
    PHONE,
    BY_CHAT,
  ),
  reply_decide: request(
    "reply_decided",
    withChat((m) => {
      if (!checkNonEmpty(m.proposal_id)) return "proposal_id required";
      if (!checkReplyAction(m.action)) return "action must be approve, undo or reject";
      if (m.files !== undefined && m.files !== null && !allStrings(m.files)) return "files must be a list of file names";
      const files = allStrings(m.files) ? m.files : null;
      if (m.mentions !== undefined && m.mentions !== null && !(Array.isArray(m.mentions) && m.mentions.every((x: unknown) => replyMentionOf(x) !== null)))
        return "mentions must be a list of people, each with a display name and an id or address";
      const mentions = Array.isArray(m.mentions) ? m.mentions.flatMap((x: unknown) => replyMentionOf(x) ?? []) : null;
      if (m.title !== undefined && m.title !== null && (!str(m.title) || m.title.length > 255)) return "title must be text of 255 characters at most";
      const title = str(m.title) && m.title.trim() ? m.title : null;
      return { proposal_id: m.proposal_id, action: m.action, text: str(m.text) ? m.text : null, files, mentions, title };
    }),
    PHONE,
    BY_CHAT,
  ),
  chat_message: request(
    "chat_accepted",
    withChat((m) => {
      const from = linkEnd(m.from);
      return from && str(m.text) && checkNonEmpty(m.send_id)
        ? { from, text: m.text, send_id: m.send_id, cap: lokiMode(m.cap) }
        : "from, text and send_id required";
    }),
    false,
    BY_CHAT,
  ),
  chat_link_put: request(
    "chat_accepted",
    withChat((m) => {
      const link = parseLink(m.link);
      return link ? { link } : "link required";
    }),
    false,
    BY_CHAT,
  ),
  chat_link_close: request(
    "chat_accepted",
    withChat((m) => (checkNonEmpty(m.link_id) ? { link_id: m.link_id } : "link_id required")),
    PHONE,
    BY_CHAT,
  ),
  chat_links_get: request("chat_links", nothing),
  chat_links_default: request("chat_links", (m: Raw) => (isLinkDuration(m.duration) ? { duration: m.duration } : "duration must be hour, day or always")),
  chat_update: request(
    "chat_done",
    withChat((m) => {
      if (m.purpose !== undefined && m.purpose !== null && !str(m.purpose)) return "purpose must be text";
      const draft = m.draft === undefined || m.draft === null ? m.draft : savedDraft(m.draft);
      if (draft === null && m.draft !== null) return "draft needs text, suggestion_id and source";
      return {
        title: m.title === null || str(m.title) ? m.title : undefined,
        archived: typeof m.archived === "boolean" ? m.archived : undefined,
        hidden: typeof m.hidden === "boolean" ? m.hidden : undefined,
        labels: Array.isArray(m.labels) ? chatLabels(strings(m.labels)) : undefined,
        ...(m.purpose !== undefined ? { purpose: (str(m.purpose) && m.purpose.replace(/\s+/g, " ").trim()) || null } : {}),
        ...(draft !== undefined ? { draft } : {}),
      };
    }),
    PHONE,
    BY_CHAT_RELISTED,
  ),
  chat_folder: request(
    "chat_state",
    withChat((m) => (checkNonEmpty(m.cwd) ? { cwd: m.cwd } : "cwd required")),
    PHONE,
    BY_CHAT_RELISTED,
  ),
  chat_file_read: request(
    "chat_file",
    withChat((m) => (str(m.path) && m.path.trim() ? { path: m.path } : "path required")),
    PHONE,
    BY_CHAT,
  ),
  chat_model: request(
    "chat_done",
    withChat((m) =>
      checkNonEmpty(m.handle) ? { handle: m.handle, reasoning_effort: strOr(m.reasoning_effort, null) as ReasoningEffort | null } : "handle required",
    ),
    PHONE,
    BY_CHAT_RELISTED,
  ),
  chat_models: request("chat_models", nothing, PHONE),
  chat_agents: request("chat_agents", nothing, PHONE),
  chat_agent_create: request("chat_agent_created", (m: Raw) =>
    str(m.name) && m.name.trim()
      ? { name: m.name.trim(), description: strOr(m.description, null), persona: strOr(m.persona, null), model: strOr(m.model, null) }
      : "name required",
  ),
  chat_agent_update: request(
    "chat_done",
    withAgent((m) => ({
      name: strOr(m.name, undefined),
      description: strOr(m.description, undefined),
      model: strOr(m.model, undefined),
      home_mac: strOr(m.home_mac, undefined),
    })),
  ),
  chat_agent_delete: request("chat_done", agent),
  chat_passes_get: request("chat_passes", nothing),
  chat_passes_set: request("chat_passes", (m: Raw) => {
    const part = (v: unknown) => (v && typeof v === "object" ? (v as Raw) : undefined);
    const r = part(m.reflection),
      l = part(m.learn),
      a = part(m.acp);
    if (r?.enabled !== undefined && typeof r.enabled !== "boolean") return "reflection.enabled must be true or false";
    if (a?.enabled !== undefined && typeof a.enabled !== "boolean") return "acp.enabled must be true or false";
    if (l?.enabled !== undefined && typeof l.enabled !== "boolean") return "learn.enabled must be true or false";
    if (l?.daily_cap !== undefined && !(isNum(l.daily_cap) && l.daily_cap >= 0)) return "learn.daily_cap must be a number, 0 or more";
    return {
      ...(r?.enabled !== undefined ? { reflection: { enabled: r.enabled } } : {}),
      ...(a?.enabled !== undefined ? { acp: { enabled: a.enabled } } : {}),
      ...(l
        ? {
            learn: { ...(l.enabled !== undefined ? { enabled: l.enabled } : {}), ...(l.daily_cap !== undefined ? { daily_cap: Math.floor(l.daily_cap) } : {}) },
          }
        : {}),
    };
  }),
  chat_command: request(
    "chat_command_done",
    withChat((m) => (checkNonEmpty(m.command) ? { command: m.command, args: strOr(m.args, null) } : "command required")),
    PHONE,
  ),
  chat_memory_write: request(
    "chat_done",
    withAgent((m) =>
      checkNonEmpty(m.path)
        ? { path: m.path, content: m.content === null ? null : strOr(m.content, ""), message: strOr(m.message, undefined) }
        : "agent_id and path required",
    ),
  ),
  chat_memory_revert: request(
    "chat_done",
    withAgent((m) => (checkSha(m.sha) ? { sha: m.sha } : "agent_id and a commit sha required")),
  ),
  chat_approvals_get: request("chat_approvals", nothing),
  chat_approvals_set: request("chat_approvals", (m: Raw) =>
    checkNonEmpty(m.tool) && typeof m.on === "boolean" ? { tool: m.tool, on: m.on } : "tool and on required",
  ),
  chat_labels_get: request("chat_labels", nothing, PHONE),
  chat_label_set: request("chat_labels", (m: Raw) => {
    const name = str(m.name) ? labelName(m.name) : null;
    if (!name) return "name required";
    if (m.remove === true) return { name, remove: true as const };
    const rename = str(m.rename) ? labelName(m.rename) : null;
    if (str(m.rename) && !rename) return "rename to a label of letters, digits or dashes";
    const color = typeof m.color === "number" && Number.isInteger(m.color) && m.color >= 0 && m.color < LABEL_COLORS ? m.color : null;
    return rename || color !== null ? { name, ...(rename ? { rename } : {}), ...(color !== null ? { color } : {}) } : "rename, color or remove required";
  }),
  chat_engines_get: request("chat_engines", nothing),
  chat_engine_set: request("chat_engines", (m: Raw) => {
    if (!checkEngineId(m.id) || !str(m.name) || !m.name.trim() || !str(m.command) || !m.command.trim()) {
      return "id (lowercase letters, digits and dashes), name and command required";
    }
    const env = m.env === undefined ? undefined : stringRecord(m.env);
    if (env === null) return "env must map names to strings";
    if (m.auth_method !== undefined && typeof m.auth_method !== "string") return "auth_method must be a string";
    if (m.login !== undefined && typeof m.login !== "string") return "login must be a string";
    return {
      id: m.id,
      name: m.name.trim(),
      command: m.command.trim(),
      args: strings(m.args),
      ...(env !== undefined ? { env } : {}),
      ...(typeof m.auth_method === "string" ? { auth_method: m.auth_method.trim() } : {}),
      ...(typeof m.login === "string" ? { login: m.login.trim() } : {}),
    };
  }),
  chat_engine_remove: request("chat_engines", reqNonEmpty("id")),
  chat_engine_check: request("chat_engines", reqNonEmpty("id")),
  chat_mcp_get: request("chat_mcp", nothing),
  chat_mcp_server: request("chat_mcp", (m: Raw) => {
    if (!str(m.entry) || !m.entry.trim()) return "entry required";
    const edit = mcpEdit(m.edit);
    return typeof edit === "string" ? edit : { entry: m.entry, edit, rename: strOr(m.rename, null) };
  }),
  chat_mcp_always_load: request("chat_mcp", (m: Raw) => (checkNonEmpty(m.entry) ? { entry: m.entry, tools: strings(m.tools) } : "entry required")),
  chat_mcp_restart: request("chat_mcp", reqNonEmpty("name")),
  chat_mcp_signout: request("chat_mcp", reqNonEmpty("name")),
  chat_mcp_agent: request(
    "chat_mcp",
    withAgent((m) => (checkNonEmpty(m.server) && typeof m.on === "boolean" ? { server: m.server, on: m.on } : "agent_id, server and on required")),
  ),
  chat_mcp_secret: request("chat_mcp_secret", (m: Raw) =>
    checkNonEmpty(m.name) && checkNonEmpty(m.value) ? { name: m.name, value: m.value } : "name and value required",
  ),
  chat_skill_enable: request("chat_skill_enabled", reqNonEmpty("path")),
  chat_skill_disable: request("chat_done", (m: Raw) =>
    checkNonEmpty(m.name) && !m.name.includes("/") && !m.name.includes("..") ? { name: m.name } : "a skill name required",
  ),
  chat_providers: request("chat_providers", nothing),
  chat_provider_connect: request("chat_providers", (m: Raw) =>
    checkNonEmpty(m.provider_id) && str(m.api_key) ? { provider_id: m.provider_id, api_key: m.api_key } : "provider_id and api_key required",
  ),
  chat_provider_disconnect: request("chat_providers", reqNonEmpty("provider_id")),
  chat_provider_signin: request("chat_signin", (m: Raw) =>
    checkNonEmpty(m.provider_id) ? { provider_id: m.provider_id, code: strOr(m.code, null) } : "provider_id required",
  ),
  usage_get: request(
    "usage",
    (m: Raw) => (isInstant(m.since) && isInstant(m.until) ? { since: m.since, until: m.until } : "since and until required, as ISO instants"),
    PHONE,
  ),

  lists_changed: push(),
  chat_changed: push({ lists: true }),
  chat_event: push({ relay: "chat", lists: LISTED_EVENTS }),
  usage_changed: push(),
  error: push(),
} as const;
