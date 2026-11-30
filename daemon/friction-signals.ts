import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { TranscriptRow } from "../core/attention/transcript.ts";
import type { PolicyCapEvent } from "../core/policies.ts";

export const FRICTION_LEDGER_FILE = "friction-ledger.jsonl";
const MAX_LEDGER_READ_BYTES = 512 * 1024;
const MAX_FRICTION_CHARS = 3_500;
const MAX_STOP_SAMPLES = 5;
const MAX_PUSHBACK_SAMPLES = 8;

export interface FrictionPart {
  chatId: string;
  title: string | null;
  rows: readonly TranscriptRow[];
}

export interface FrictionLedgerEntry {
  kind: "chat_stretch";
  at: string;
  agent_id: string;
  chat_id: string;
  title: string | null;
  user_turns: number;
  assistant_turns: number;
  rubber_stamp_stops: number;
  explicit_pushbacks: number;
  subagent_calls: number;
  memory_edits: number;
  active_policy_ids: string[];
}

export type PushbackCategory = "unnecessary_stop" | "prose_slop" | "plan_drift_or_handoff";

export interface PushbackSample {
  chat_title: string | null;
  user_text: string;
  prev_assistant: string | null;
  category: PushbackCategory;
}

export interface StopSample {
  chat_title: string | null;
  user_text: string;
  prev_assistant: string;
}

export interface HighCeremonyChat {
  title: string | null;
  subagent_calls: number;
  memory_edits: number;
  user_turns: number;
}

export interface ChatFrictionReport {
  entries: FrictionLedgerEntry[];
  total_user_turns: number;
  total_assistant_turns: number;
  total_rubber_stamp_stops: number;
  total_explicit_pushbacks: number;
  pushbacks: PushbackSample[];
  stops: StopSample[];
  high_ceremony_chats: HighCeremonyChat[];
}

const RUBBER_STAMP_RE =
  /^(?:yes|yep|yeah|ok|okay|sure|go ahead|go aehad|proceed|proceed as is|continue|approved|approve|do it|sounds good|looks good|get to work|okay well,?\s*get to work|yes of ?course|cool,?\s*proceed|let['’]?s proceed|okay,?\s*proceed|okay,?\s*let['’]?s proceed|done)$/i;

const HUMAN_AUTH_WAIT_RE =
  /\b(?:log\s*in|sign\s*in|scan\s+(?:the\s+)?qr|browser\s+(?:approval|login|sign-in)|complete\s+(?:the\s+)?(?:login|sign-in|sso|auth))\b/i;

const UNNECESSARY_STOP_RE =
  /\b(?:why do you keep stopping|stop confirming|unnecessary stops|why are you waiting|stop asking|don't ask every|do not ask every|get to work then)\b/i;
const PROSE_SLOP_RE = /\b(?:deslop|too verbose|plain english|stop repeating yourself)\b/i;
const PLAN_DRIFT_RE = /\b(?:what happened to the plan|create a handoff prompt|handoff prompt for this task)\b/i;

const SYSTEM_USER_PREFIXES = ["<task-notification>", "<loki-handoff", "<loki-suggested", "<loki-advisor-answer>"];

function isHumanUserRow(row: TranscriptRow): boolean {
  if (row.role !== "user") return false;
  const trimmed = row.text.trim();
  if (!trimmed) return false;
  return !SYSTEM_USER_PREFIXES.some((p) => trimmed.startsWith(p));
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function normalizeRubberStamp(text: string): string {
  return text
    .trim()
    .replace(/[.!?]+$/, "")
    .trim();
}

function classifyPushback(text: string): PushbackCategory | null {
  if (UNNECESSARY_STOP_RE.test(text)) return "unnecessary_stop";
  if (PROSE_SLOP_RE.test(text)) return "prose_slop";
  if (PLAN_DRIFT_RE.test(text)) return "plan_drift_or_handoff";
  return null;
}

/** Analyzes reflected conversation stretches for supervision friction and ceremony churn. */
export function analyzeChatFriction(
  agentId: string,
  parts: readonly FrictionPart[],
  activePoliciesFor?: (agentId: string, chatId: string) => string[],
  now: Date = new Date(),
): ChatFrictionReport {
  const at = now.toISOString();
  const entries: FrictionLedgerEntry[] = [];
  const pushbacks: PushbackSample[] = [];
  const stops: StopSample[] = [];
  const highCeremony: HighCeremonyChat[] = [];

  let totalUser = 0;
  let totalAssistant = 0;
  let totalStops = 0;
  let totalPushbacks = 0;

  for (const part of parts) {
    let userTurns = 0;
    let assistantTurns = 0;
    let rubberStampStops = 0;
    let explicitPushbacks = 0;
    let subagentCalls = 0;
    let memoryEdits = 0;
    let lastAssistantText: string | null = null;

    for (const row of part.rows) {
      if (row.role === "assistant") {
        const text = row.text.trim();
        if (text) {
          assistantTurns++;
          lastAssistantText = text;
        }
        continue;
      }
      if (row.role === "tool") {
        const name = row.tool?.name;
        if (name === "subagent") subagentCalls++;
        else if (name === "memory_edit" || name === "memory_write") memoryEdits++;
        continue;
      }
      if (!isHumanUserRow(row)) continue;

      userTurns++;
      const text = row.text.trim();
      const pushbackCategory = classifyPushback(text);
      if (pushbackCategory) {
        explicitPushbacks++;
        if (pushbacks.length < MAX_PUSHBACK_SAMPLES) {
          pushbacks.push({
            chat_title: part.title,
            user_text: clip(text, 240),
            prev_assistant: lastAssistantText ? clip(lastAssistantText, 200) : null,
            category: pushbackCategory,
          });
        }
      }

      const normalized = normalizeRubberStamp(text);
      if (
        normalized.length > 0 &&
        normalized.length <= 40 &&
        RUBBER_STAMP_RE.test(normalized) &&
        lastAssistantText !== null &&
        !HUMAN_AUTH_WAIT_RE.test(lastAssistantText)
      ) {
        rubberStampStops++;
        if (stops.length < MAX_STOP_SAMPLES) {
          stops.push({
            chat_title: part.title,
            user_text: clip(text, 60),
            prev_assistant: clip(lastAssistantText, 200),
          });
        }
      }
    }

    totalUser += userTurns;
    totalAssistant += assistantTurns;
    totalStops += rubberStampStops;
    totalPushbacks += explicitPushbacks;

    if (userTurns > 0 && ((subagentCalls / userTurns >= 4 && subagentCalls >= 6) || (memoryEdits / userTurns >= 4 && memoryEdits >= 6))) {
      highCeremony.push({ title: part.title, subagent_calls: subagentCalls, memory_edits: memoryEdits, user_turns: userTurns });
    }

    entries.push({
      kind: "chat_stretch",
      at,
      agent_id: agentId,
      chat_id: part.chatId,
      title: part.title,
      user_turns: userTurns,
      assistant_turns: assistantTurns,
      rubber_stamp_stops: rubberStampStops,
      explicit_pushbacks: explicitPushbacks,
      subagent_calls: subagentCalls,
      memory_edits: memoryEdits,
      active_policy_ids: activePoliciesFor ? activePoliciesFor(agentId, part.chatId) : [],
    });
  }

  return {
    entries,
    total_user_turns: totalUser,
    total_assistant_turns: totalAssistant,
    total_rubber_stamp_stops: totalStops,
    total_explicit_pushbacks: totalPushbacks,
    pushbacks,
    stops,
    high_ceremony_chats: highCeremony,
  };
}

/** Appends friction entries and cap-hit events to friction-ledger.jsonl. */
export function appendFrictionRecords(stateDir: string, records: ReadonlyArray<FrictionLedgerEntry | PolicyCapEvent>): void {
  if (!records.length) return;
  mkdirSync(stateDir, { recursive: true });
  const payload = `${records.map((r) => JSON.stringify(r)).join("\n")}\n`;
  appendFileSync(join(stateDir, FRICTION_LEDGER_FILE), payload, "utf8");
}

function readTail(path: string): string {
  const size = statSync(path).size;
  if (size <= 0) return "";
  const start = Math.max(0, size - MAX_LEDGER_READ_BYTES);
  const length = size - start;
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.allocUnsafe(length);
    const read = readSync(fd, buf, 0, length, start);
    const text = buf.subarray(0, read).toString("utf8");
    if (start === 0) return text;
    const nl = text.indexOf("\n");
    return nl >= 0 ? text.slice(nl + 1) : "";
  } finally {
    closeSync(fd);
  }
}

/** Reads recent PolicyCapEvent records for an agent since a timestamp. */
export function readRecentCapHits(stateDir: string, agentId: string, since: string | null): PolicyCapEvent[] {
  const path = join(stateDir, FRICTION_LEDGER_FILE);
  if (!existsSync(path)) return [];
  let raw = "";
  try {
    raw = readTail(path);
  } catch {
    return [];
  }
  if (!raw) return [];
  const hits: PolicyCapEvent[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
      const r = parsed as Record<string, unknown>;
      if (r.kind !== "cap_hit" || r.agent_id !== agentId) continue;
      if (typeof r.at !== "string" || (since && r.at <= since)) continue;
      if (r.reason !== "always_cap" && r.reason !== "directive_chars" && r.reason !== "situational_cap") continue;
      const limit = typeof r.limit === "number" ? r.limit : 0;
      const actual = typeof r.actual === "number" ? r.actual : 0;
      const ids = Array.isArray(r.ids) ? r.ids.filter((x): x is string => typeof x === "string") : [];
      hits.push({
        kind: "cap_hit",
        at: r.at,
        reason: r.reason,
        agent_id: agentId,
        chat_id: typeof r.chat_id === "string" ? r.chat_id : null,
        limit,
        actual,
        ids,
      });
    } catch {
      continue;
    }
  }
  return hits;
}

/** Formats supervision friction and cap hits into a compact Reflection signal block. */
export function formatChatFrictionSignal(report: ChatFrictionReport, capHits: readonly PolicyCapEvent[] = []): string | null {
  if (report.total_rubber_stamp_stops === 0 && report.total_explicit_pushbacks === 0 && report.high_ceremony_chats.length === 0 && capHits.length === 0) {
    return null;
  }

  const lines: string[] = [
    `Supervision summary: ${report.total_user_turns} user turns, ${report.total_assistant_turns} assistant turns, ${report.total_rubber_stamp_stops} rubber-stamp stops, ${report.total_explicit_pushbacks} explicit pushbacks.`,
  ];

  if (report.pushbacks.length > 0) {
    lines.push("", "Explicit pushbacks:");
    for (const p of report.pushbacks) {
      const label = p.chat_title ? `"${clip(p.chat_title, 40)}"` : "chat";
      lines.push(`- [${p.category}] ${label}: user="${p.user_text}"${p.prev_assistant ? ` | after="${p.prev_assistant}"` : ""}`);
    }
  }

  if (report.stops.length > 0) {
    lines.push("", "Rubber-stamp stops (agent paused for routine permission/continue):");
    for (const s of report.stops) {
      const label = s.chat_title ? `"${clip(s.chat_title, 40)}"` : "chat";
      lines.push(`- ${label}: user="${s.user_text}" | after="${s.prev_assistant}"`);
    }
  }

  if (report.high_ceremony_chats.length > 0) {
    lines.push("", "High ceremony churn:");
    for (const c of report.high_ceremony_chats) {
      const label = c.title ? `"${clip(c.title, 40)}"` : "chat";
      lines.push(`- ${label}: ${c.subagent_calls} subagents, ${c.memory_edits} memory edits across ${c.user_turns} user turns`);
    }
  }

  if (capHits.length > 0) {
    lines.push("", `Policy cap hits (${capHits.length}):`);
    for (const hit of capHits.slice(-5)) {
      lines.push(`- ${hit.reason} (${hit.actual}/${hit.limit}): ${hit.ids.join(", ")}`);
    }
  }

  const body = lines.join("\n");
  return `<chat-friction>\n${body.length > MAX_FRICTION_CHARS ? `${body.slice(0, MAX_FRICTION_CHARS)}…` : body}\n</chat-friction>`;
}
