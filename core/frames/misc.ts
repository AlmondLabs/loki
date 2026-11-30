import { Type } from "typebox";
import { parseLanes } from "../attention/lanes.ts";
import { isRest, isReturnTimes } from "../attention/rest.ts";
import { MOVE_TIMEOUT_MS } from "../frame-client.ts";
import {
  agent,
  chatRef,
  checkLearnId,
  checkNonEmpty,
  compiledCheck,
  isAgentId,
  isLanVia,
  isNum,
  mark,
  nothing,
  reqNonEmpty,
  str,
  strOr,
  strings,
  withChat,
  withMark,
  type Raw,
} from "./primitives.ts";
import { BETWEEN_MACS, BY_HOME, PHONE, push, request, send, stateFolders } from "./types.ts";

const checkGrade = compiledCheck(Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3), Type.Literal(4)]));
const checkFocusAction = compiledCheck(Type.Union([Type.Literal("answer"), Type.Literal("decide")]));

const learnId = <T extends object>(m: Raw, rest: (id: string) => T | string = () => ({}) as T): ({ id: string } & T) | string => {
  if (!checkLearnId(m.id)) return "a card or lead id required";
  const r = rest(m.id);
  return typeof r === "string" ? r : { id: m.id, ...r };
};

export const miscFrames = {
  // folders
  folders_get: request("folders", (m: Raw) => ({ home: strOr(m.home, null) }), PHONE, BY_HOME),
  folder_complete: request("folder_matches", (m: Raw) => ({ prefix: strOr(m.prefix, null), home: strOr(m.home, null) }), false, BY_HOME),
  folder_check: request("folder_status", (m: Raw) => ({ path: strOr(m.path, null), home: strOr(m.home, null) }), false, BY_HOME),
  folder_pick: request("folder_picked", (m: Raw) => ({ default_path: strOr(m.default_path, undefined) })),

  // lan & daemon
  lan_get: send(nothing, { causes: ["lan_status"] }),
  lan_set: send((m: Raw) => ({ enabled: m.enabled === true }), { causes: ["lan_status"] }),
  lan_via_set: send((m: Raw) => (isLanVia(m.via) ? { via: m.via } : 'via must be "tailscale" or "lan"'), { causes: ["lan_status"] }),
  lan_serve_set: send((m: Raw) => ({ enabled: m.enabled === true }), { causes: ["lan_status"] }),
  pair_begin: send(nothing, { causes: ["pair_code"] }),
  devices_list: send(nothing, { causes: ["devices"] }),
  device_forget: send((m: Raw) => ({ id: strOr(m.id, null) }), { causes: ["devices"] }),
  daemon_restart: request("chat_done", (m: Raw) => ({ anyway: m.anyway === true })),
  lan_status: push(),
  devices: push(),
  pair_code: push(),
  app_build: push(),
  restart_due: push(),

  // chats
  chats_list: send(nothing, { phone: PHONE, causes: ["chats"] }),
  pin_set: send(
    (m: Raw) =>
      str(m.agent_id) && m.agent_id && str(m.conversation_id) && m.conversation_id
        ? { agent_id: m.agent_id, conversation_id: m.conversation_id, pinned: m.pinned === true }
        : "agent_id and conversation_id required",
    { phone: PHONE, causes: ["chats"] },
  ),
  models_recent_add: send((m: Raw) => (checkNonEmpty(m.handle) ? { handle: m.handle } : "handle required"), {
    phone: PHONE,
    causes: ["models_recent"],
  }),
  chat_meta: push(),
  switch_chat: push(),
  chats: push({ lists: true }),
  models_recent: push(),
  models_usual: push(),

  // agents & memory
  agent_get: request("agent", agent, PHONE),
  memory_read: request(
    "memory_file",
    (m: Raw) => (isAgentId(m.agent_id) ? (checkNonEmpty(m.path) ? { agent_id: m.agent_id, path: m.path } : "path required") : "agent_id required"),
    PHONE,
  ),
  memory_log: request(
    "memory_commits",
    (m: Raw) =>
      isAgentId(m.agent_id)
        ? { agent_id: m.agent_id, path: strOr(m.path, undefined), limit: typeof m.limit === "number" ? m.limit : undefined }
        : "agent_id required",
    PHONE,
  ),
  memory_diff: request(
    "memory_diff",
    (m: Raw) => (isAgentId(m.agent_id) ? (checkNonEmpty(m.sha) ? { agent_id: m.agent_id, sha: m.sha } : "sha required") : "agent_id required"),
    PHONE,
  ),
  reflection_state: request("reflection_state", agent),
  skills_global: request("skills_global", nothing),
  skill_install: request("skill_installed", (m: Raw) =>
    isAgentId(m.agent_id) && str(m.source) && m.source ? { agent_id: m.agent_id, source: m.source, force: m.force === true } : "agent_id and source required",
  ),
  skill_refresh: request("skill_refreshed", (m: Raw) =>
    isAgentId(m.agent_id) && str(m.name) && m.name ? { agent_id: m.agent_id, name: m.name, source: strOr(m.source, undefined) } : "agent_id and name required",
  ),
  agents_changed: push({ lists: true }),
  memory_changed: push(),

  // learn
  learn_list: request("learn", nothing, PHONE),
  learn_grade: request("learn_card", (m: Raw) => learnId(m, () => (checkGrade(m.grade) ? { grade: m.grade } : "a grade is 1 (again) to 4 (easy)")), PHONE),
  learn_edit: request(
    "learn_card",
    (m: Raw) =>
      learnId(m, () => ({ front: strOr(m.front, undefined), back: strOr(m.back, undefined), tags: Array.isArray(m.tags) ? strings(m.tags) : undefined })),
    PHONE,
  ),
  learn_reject: request("learn_card", (m: Raw) => learnId(m), PHONE),
  learn_restore: request("learn_card", (m: Raw) => learnId(m), PHONE),
  learn_forget: request("learn_card", (m: Raw) => learnId(m)),
  learn_settings: request("learn", (m: Raw) => ({
    enabled: typeof m.enabled === "boolean" ? m.enabled : undefined,
    daily_cap: isNum(m.daily_cap) && m.daily_cap >= 0 ? Math.round(m.daily_cap) : undefined,
  })),
  learn_run: request("learn_ran", nothing),
  learn_export: request("learn_export", nothing, PHONE),
  learn_lead_dismiss: request("learn", (m: Raw) => learnId(m), PHONE),
  learn_lead_restore: request("learn", (m: Raw) => learnId(m), PHONE),
  learn_lead_start: request("learn_lesson", (m: Raw) => learnId(m), PHONE),
  learn_changed: push(),

  // seen, focus & lanes
  seen_list: send(nothing, { phone: PHONE, causes: ["seen"] }),
  seen_mark: send(mark, { phone: PHONE, causes: ["seen_chat"] }),
  seen_unmark: send(mark, { phone: PHONE, causes: ["seen_chat"] }),
  viewed_mark: send(mark, { phone: PHONE, causes: ["seen_chat"] }),
  focus_add: send(
    withMark((m) => (checkFocusAction(m.action) ? { action: m.action } : "action must be answer or decide")),
    { phone: PHONE, causes: ["seen_chat"] },
  ),
  card_rest: send(
    withMark((m) => (isRest(m.rest) ? { rest: m.rest } : "rest must be { n, until, stamp, at }")),
    { phone: PHONE, causes: ["seen_chat"] },
  ),
  return_times_set: send(
    (m: Raw) => (isReturnTimes(m.return_times) ? { return_times: m.return_times } : "return_times must be { read_first, later } of known choices"),
    {
      phone: PHONE,
      causes: ["seen"],
    },
  ),
  lanes_set: send((m: Raw) => (Array.isArray(m.lanes) ? { lanes: parseLanes(m.lanes) } : "lanes must be a list of lanes"), { causes: ["seen"] }),
  seen: push(),
  seen_chat: push(),

  // peers
  peers_get: send(nothing, { causes: ["peers"] }),
  peer_pair_begin: send(nothing, { causes: ["peer_pair_code"] }),
  peer_pair_join: request("peer_paired", (m: Raw) =>
    str(m.host) && m.host.trim() && str(m.code) && m.code.trim() ? { host: m.host.trim(), code: m.code.trim() } : "expected {host, code}",
  ),
  chat_move: request(
    "chat_done",
    withChat((m) => (checkNonEmpty(m.to) ? { to: m.to } : "to required")),
    false,
    { route: "chat", relists: true, timeout_ms: MOVE_TIMEOUT_MS },
  ),
  chat_move_keep: request("chat_done", chatRef, PHONE, { route: "chat", relists: true }),
  chat_requirements: request(
    "chat_requirements",
    (m: Raw) => (isAgentId(m.agent_id) ? { agent_id: m.agent_id, home: strOr(m.home, null) } : "agent_id required"),
    false,
    BY_HOME,
  ),
  peer_ping: request("peer_pong", nothing, false, BETWEEN_MACS),
  peer_agents_get: request("peer_agents", nothing, false, BETWEEN_MACS),
  peer_memory_get: request(
    "peer_memory",
    (m: Raw) => (isAgentId(m.agent_id) ? { agent_id: m.agent_id, have: strings(m.have) } : "agent_id required"),
    false,
    BETWEEN_MACS,
  ),
  peer_state_get: request("peer_state", (m: Raw) => ({ folders: stateFolders(m.folders) }), false, BETWEEN_MACS),
  peer_moves_get: request("peer_moves", nothing, false, BETWEEN_MACS),
  peer_chat_export: request("peer_chat", chatRef, false, BETWEEN_MACS),
  peer_chat_moved: request("chat_done", chatRef, false, BETWEEN_MACS),
  peer_chats_get: request("peer_chats", nothing, false, BETWEEN_MACS),
  peer_group_get: request("peer_group", nothing, false, BETWEEN_MACS),
  peer_introduce: request("peer_invite", reqNonEmpty("mac_id"), false, BETWEEN_MACS),
  peer_invite_get: request("peer_invite", reqNonEmpty("for"), false, BETWEEN_MACS),
  peer_where: request(
    "peer_here",
    (m: Raw) => (checkNonEmpty(m.conversation_id) ? { agent_id: strOr(m.agent_id, null), conversation_id: m.conversation_id } : "conversation_id required"),
    false,
    BETWEEN_MACS,
  ),
  peer_chat_take: request("peer_chat_taken", chatRef, false, BETWEEN_MACS),
  peer_accounts_get: request("accounts", nothing, false, BETWEEN_MACS),
  peer_forget: send((m: Raw) => (str(m.mac_id) ? { mac_id: m.mac_id } : "expected {mac_id}"), { causes: ["peers"] }),
  peers: push(),
  peer_pair_code: push(),
  state_changed: push(),
  group_changed: push(),
  chat_left: push({ lists: true }),
} as const;
