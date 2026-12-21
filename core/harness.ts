import type { EventKind, FileRef, PlanItem, ToolStep } from "./attention/transcript.ts";
import { shellTitle } from "./shell-title.ts";

const ANSWER_BLOCK = /<loki-advisor-answer\b[^>]*>[\s\S]*?<\/loki-advisor-answer>/g;

export function stripHarnessMarkup(text: string): string {
  return text
    .replace(ANSWER_BLOCK, "")
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<lo[ck]i-desk[^>]*>[\s\S]*?<\/lo[ck]i-desk>/g, "")
    .replace(/<loki-tasks>[\s\S]*?<\/loki-tasks>/g, "")
    .replace(/<loki-moved\b[^>]*\/>/g, "")
    .replace(/<loki-switched\b[^>]*\/>/g, "")
    .replace(/<loki-suggested\b[^>]*\/>/g, "")
    .replace(/<loki-chat-message\b[^>]*>[\s\S]*?<\/loki-chat-message>/g, "")
    .replace(REPLIES_BLOCK, "")
    .replace(/<attachment\b[^>]*\/>/g, "")
    .replace(/<attachment\b[^>]*>[\s\S]*?<\/attachment>/g, "")
    .replace(/<loki-image\b[^>]*\/>/g, "")
    .replace(/<skill_content[^>]*>[\s\S]*?<\/skill_content>/g, "")
    .replace(/<task-notification>[\s\S]*?<\/task-notification>/g, "");
}

const REPLIES_BLOCK = /<loki-replies>[\s\S]*?<\/loki-replies>/g;
const OPEN_TAG = "<loki-replies>";
const REPLIES_MIN = 2;
export const REPLIES_MAX = 4;
const REPLY_CHARS = 80;

export function repliesOf(text: string): string[] | null {
  const m = /<loki-replies>([\s\S]*?)<\/loki-replies>\s*$/.exec(text);
  if (!m) return null;
  const lines = m[1]
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.every((l) => /^[-*]\s+\S/.test(l))) return null;
  const options = lines.map((l) => l.replace(/^[-*]\s+/, ""));
  if (options.length < REPLIES_MIN || options.length > REPLIES_MAX || options.some((o) => o.length > REPLY_CHARS)) return null;
  return new Set(options).size === options.length ? options : null;
}

export function withoutReplies(text: string): string {
  const cut = text.replace(REPLIES_BLOCK, "");
  const open = cut.indexOf(OPEN_TAG);
  if (open >= 0) return cut.slice(0, open).trimEnd();
  const lt = cut.lastIndexOf("<");
  const tail = lt >= 0 ? cut.slice(lt) : "";
  return tail.length >= 2 && OPEN_TAG.startsWith(tail) ? cut.slice(0, lt).trimEnd() : cut;
}

export function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

export interface HarnessEvent {
  text: string;
  summary: string | null;
  command?: string;
  detail: string | null;
  link?: { agent_id: string; conversation_id: string };
  subagent_chat?: string;
  event?: EventKind;
  /** Set on what the person did before writing (e.g. the suggestion they sent from): placed before their words. */
  yours?: true;
}

export function extractHarnessEvents(whole: string): HarnessEvent[] {
  const text = whole.replace(ANSWER_BLOCK, "");
  const out: HarnessEvent[] = [];
  for (const m of text.matchAll(/<loki-moved\b([^>]*)\/>/g)) {
    const was = decodeEntities(/\bfrom="([^"]*)"/.exec(m[1])?.[1] ?? "");
    const now = decodeEntities(/\bto="([^"]*)"/.exec(m[1])?.[1] ?? "");
    out.push({ text: `Moved to ${now || "this Mac"}`, summary: was ? `from ${was}` : null, detail: null, event: "moved" });
  }
  for (const m of text.matchAll(/<loki-switched\b([^>]*)\/>/g)) {
    const was = decodeEntities(/\bfrom="([^"]*)"/.exec(m[1])?.[1] ?? "");
    const now = decodeEntities(/\bto="([^"]*)"/.exec(m[1])?.[1] ?? "");
    const noHistory = /\bno_history_tools="1"/.test(m[1]);
    out.push({
      text: switchedText(was, now),
      summary: noHistory ? NO_HISTORY_TOOLS_NOTE : null,
      detail: null,
      event: "switched",
    });
  }
  const suggested = suggestedOf(text);
  if (suggested)
    out.push({
      text: "suggested in another chat",
      summary: suggested.title || null,
      detail: null,
      link: { agent_id: suggested.from_agent, conversation_id: suggested.from_chat },
      yours: true,
    });
  const message = chatMessageOf(text);
  if (message)
    out.push({
      text: `From ${message.title || "another chat"}`,
      summary:
        message.text
          .split("\n")
          .find((l) => l.trim())
          ?.trim()
          .slice(0, 120) ?? null,
      detail: message.text,
      link: { agent_id: message.from_agent, conversation_id: message.from_chat },
      event: "chat_message",
    });
  for (const m of text.matchAll(/<skill_content(?:\s+name="([^"]*)")?[^>]*>([\s\S]*?)<\/skill_content>/g)) {
    const body = m[2].trim();
    out.push({ text: "skill loaded", summary: m.at(1) ?? null, detail: body || null });
  }
  for (const m of text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
    const body = m[1];
    const tag = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)<\\/${name}>`).exec(body)?.[1]?.trim() ?? null;
    const kind = tag("kind");
    const id = tag("task-id");
    const subagentChat = tag("chat-id");
    const status = tag("status");
    const summary = tag("summary");
    const command = tag("command");
    const result = tag("result");
    const title = summary ? decodeEntities(summary) : null;
    const isSubagent = kind === "subagent" || subagentChat !== null;
    const trimmed = !isSubagent && title ? shellTitle(title) : title;
    const label = isSubagent ? "subagent" : "background task";
    out.push({
      text: `${label}${id ? ` ${id}` : ""}${status ? ` ${status}` : ""}`,
      ...(command
        ? { summary: title, command: decodeEntities(command) }
        : title && trimmed !== title
          ? { summary: trimmed, command: title }
          : { summary: title }),
      detail: result ? decodeEntities(result) : null,
      ...(isSubagent ? { event: "subagent" as const, ...(subagentChat ? { subagent_chat: decodeEntities(subagentChat) } : {}) } : {}),
    });
  }
  return out;
}

export function messageFiles(text: string): FileRef[] {
  const out: FileRef[] = [];
  for (const m of text.matchAll(/<attachment\b([^>]*?)\/?>/g)) {
    const attrs = new Map([...m[1].matchAll(/([a-z_]+)="([^"]*)"/g)].map((a) => [a[1], decodeEntities(a[2])]));
    const path = attrs.get("local_path");
    if (!path) continue;
    const size = Number(attrs.get("size_bytes"));
    out.push({
      path,
      name: attrs.get("name") || path.split("/").pop() || path,
      ...(Number.isFinite(size) ? { size } : {}),
      ...(attrs.get("mime_type") ? { mime: attrs.get("mime_type") } : {}),
    });
  }
  return out;
}

export function messageImageNames(text: string): Map<number, string> {
  const out = new Map<number, string>();
  let pos = 0;
  for (const m of text.matchAll(/<loki-image\b([^>]*?)\/?>/g)) {
    const attrs = new Map([...m[1].matchAll(/([a-z_]+)="([^"]*)"/g)].map((a) => [a[1], decodeEntities(a[2])]));
    const name = attrs.get("name")?.trim();
    const rawIdx = attrs.get("index");
    const parsedIdx = rawIdx !== undefined && /^\d+$/.test(rawIdx) ? Number(rawIdx) : pos;
    pos++;
    if (name && Number.isSafeInteger(parsedIdx) && parsedIdx >= 0) out.set(parsedIdx, name);
  }
  return out;
}

export function contentImages(content: unknown): Array<{ data: string; mimeType: string }> {
  if (!Array.isArray(content)) return [];
  return content.flatMap((p) => {
    const part = p as { type?: unknown; data?: unknown; mimeType?: unknown } | null;
    return part?.type === "image" && typeof part.data === "string" && typeof part.mimeType === "string" ? [{ data: part.data, mimeType: part.mimeType }] : [];
  });
}

export function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const lines: string[] = [];
  for (const p of content) {
    if (typeof p !== "object" || p === null) continue;
    const type = (p as { type?: string }).type;
    if (type === "text" && typeof (p as { text?: unknown }).text === "string") lines.push((p as { text: string }).text);
    else if (type === "image") lines.push("[image]");
  }
  return lines.join("\n");
}

export const isScheduledPrompt = (text: string): boolean => /^\s*Scheduled task\b/.test(text);

export function looksLikeQuestion(text: string | null): boolean {
  if (!text) return false;
  const tail = text.trim().split("\n").filter(Boolean).slice(-3).join(" ");
  return /\?\s*$/.test(tail) || /\b(should I|do you want|which (one|of)|let me know|your call|confirm)\b/i.test(tail);
}

export const TOOL_TEXT_MAX = 4000;

/**
 * A copy of `s` that holds its own characters (plan 042). V8 keeps a cut of a long text as a view into the whole of it,
 * so a 4,000-character cut of a megabyte of tool output kept the megabyte for as long as the daemon kept the step. A
 * round trip through JSON is the one copy every engine makes whole, lone surrogates included.
 */
export function ownText(s: string): string {
  return JSON.parse(JSON.stringify(s)) as string;
}

const MORE = /\n… \d+ more characters$/;

const cap = (s: string): string => {
  if (s.length <= TOOL_TEXT_MAX) return s;
  const more = MORE.exec(s);
  if (more && s.length - more[0].length === TOOL_TEXT_MAX) return s;
  return ownText(`${s.slice(0, TOOL_TEXT_MAX)}\n… ${s.length - TOOL_TEXT_MAX} more characters`);
};

const shrink = (v: unknown): unknown => {
  if (typeof v === "string") return v.length > TOOL_TEXT_MAX ? ownText(v.slice(0, TOOL_TEXT_MAX)) : v;
  if (Array.isArray(v)) return v.map(shrink);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shrink(x)]));
  return v;
};

export function toolArgsShown(args: unknown, opts?: { uncapped?: boolean }): unknown {
  if (opts?.uncapped) return args;
  return typeof args === "string" ? args : shrink(args);
}

const argsOf = (input: unknown): Record<string, unknown> | null => {
  if (input && typeof input === "object" && !Array.isArray(input)) return input as Record<string, unknown>;
  if (typeof input !== "string") return null;
  try {
    const parsed = JSON.parse(input) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const ARG_KEYS = ["command", "CommandLine", "file_path", "filePath", "path", "Path", "TargetFile", "pattern", "query", "url", "skill", "prompt", "Prompt"];
const PATH_KEYS: ReadonlySet<string> = new Set(["file_path", "filePath", "path", "Path", "TargetFile"]);
const argKey = (args: Record<string, unknown>): string | undefined => ARG_KEYS.find((k) => typeof args[k] === "string" && args[k].trim());
const argOf = (args: Record<string, unknown>): string | undefined => {
  const key = argKey(args);
  return key ? (args[key] as string).trim() : undefined;
};

const LABEL_MAX = 80;
const capLabel = (target: string, keepEnd: boolean): string => {
  if (target.length <= LABEL_MAX) return target;
  return keepEnd ? `…${target.slice(-(LABEL_MAX - 1))}` : `${target.slice(0, LABEL_MAX - 3)}…`;
};

const TITLED_BY: Partial<Record<string, readonly string[]>> = {
  suggestion_create: ["title"],
  chat_message: ["text"],
  reply_propose: ["text"],
  message_propose: ["subject", "text"],
  SendAgentMessage: ["message"],
  send_message: ["Message", "message"],
  invoke_subagent: ["Role", "Prompt"],
  run_workflow: ["Description", "ScriptPath"],
  skill: ["name"],
};

const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/m;

const unprefixLoki = (name: string): string => {
  if (name.startsWith("mcp__loki__")) return name.slice("mcp__loki__".length);
  if (name.startsWith("mcp_loki_")) return name.slice("mcp_loki_".length);
  return name;
};

const PROGRAMMATIC_ID = /^(?:[a-z][a-z0-9_-]*_[a-z0-9_-]+|[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*)$/;
const RUN_TOOL_NAME = /^Run ((?:[a-z][a-z0-9_-]*_[a-z0-9_-]+)|(?:[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*))$/;

export function extractProgrammaticTitle(title: string | null | undefined): string | undefined {
  if (typeof title !== "string") return undefined;
  const trimmed = title.trim();
  if (!trimmed) return undefined;
  const runMatch = RUN_TOOL_NAME.exec(trimmed)?.[1];
  if (runMatch) return runMatch;
  return PROGRAMMATIC_ID.test(trimmed) ? trimmed : undefined;
}

export function canonicalToolName(name: string): string {
  const stripped = RUN_TOOL_NAME.exec(name)?.[1] ?? name;
  return unprefixLoki(stripped);
}

const titleOf = (name: string, args: Record<string, unknown>): string | undefined => {
  const key = TITLED_BY[canonicalToolName(name)]?.find((k) => typeof args[k] === "string" && args[k].trim());
  if (key) return (args[key] as string).trim();
  for (const v of Object.values(args)) {
    const file = typeof v === "string" ? PATCH_FILE.exec(v)?.[1]?.trim() : undefined;
    if (file) return file;
  }
  return undefined;
};

const QUESTION_TOOLS: ReadonlySet<string> = new Set(["user_ask", "AskUserQuestion", "ask_question", "question"]);
const isQuestionTool = (name: string): boolean => QUESTION_TOOLS.has(canonicalToolName(name));

const NAMED_BY_INSTEAD_OF_DESCRIPTION: Partial<Record<string, string>> = { ticket_propose: "title" };

const SCRIPT_TOOL_NAMES = new Set(["codemode", "script"]);

export const SCRIPT_DESCRIPTION_PREFIX = "// @description:";

export const isScriptDescriptionLine = (line: string): boolean => line.trimStart().startsWith(SCRIPT_DESCRIPTION_PREFIX);

const scriptDescriptionOf = (code: string): string | undefined =>
  code.split("\n").find(isScriptDescriptionLine)?.trimStart().slice(SCRIPT_DESCRIPTION_PREFIX.length);

const DESCRIPTION_KEYS = ["description", "toolSummary", "Description"] as const;

const descriptionKeyOf = (name: string, args: Record<string, unknown>): (typeof DESCRIPTION_KEYS)[number] | undefined => {
  const canonical = canonicalToolName(name);
  if (NAMED_BY_INSTEAD_OF_DESCRIPTION[canonical] || SCRIPT_TOOL_NAMES.has(canonical)) return undefined;
  return DESCRIPTION_KEYS.find((k) => typeof args[k] === "string" && args[k].trim());
};

const saidIn = (args: Record<string, unknown>, name: string): { text: unknown; key?: (typeof DESCRIPTION_KEYS)[number] } => {
  if (SCRIPT_TOOL_NAMES.has(canonicalToolName(name)) && typeof args.code === "string") return { text: scriptDescriptionOf(args.code) };
  const key = descriptionKeyOf(name, args);
  return key ? { text: args[key], key } : { text: undefined };
};

const descriptionOf = (name: string, args: Record<string, unknown>): string | undefined => {
  if (NAMED_BY_INSTEAD_OF_DESCRIPTION[canonicalToolName(name)]) return undefined;
  const { text: said } = saidIn(args, name);
  return typeof said === "string" && said.trim() ? said.trim() : undefined;
};

const DESCRIPTION_MAX = 200;

const isWholeTitle = (said: string): boolean => !said.includes("\n") && said.length <= DESCRIPTION_MAX;

function toolInputOf(name: string, args: Record<string, unknown> | null, uncapped = false): string | undefined {
  if (!args) return undefined;
  const keep = (s: string) => (uncapped ? s : cap(s));
  const pick = isQuestionTool(name) ? undefined : argOf(args);
  if (pick) return keep(pick);
  const { text, key } = saidIn(args, name);
  const said = typeof text === "string" && text.trim() ? text.trim() : undefined;
  const rest = said && key && isWholeTitle(said) ? Object.fromEntries(Object.entries(args).filter(([k]) => k !== key)) : args;
  const json = JSON.stringify(rest, null, 2);
  return json === "{}" ? undefined : keep(json);
}

export function toolInput(name: string, input: unknown, toolName?: string): string | undefined {
  return toolInputOf(toolName ?? name, argsOf(input));
}

function toolText(raw: unknown): string | undefined {
  let text: string;
  if (typeof raw === "string") text = raw;
  else if (Array.isArray(raw))
    text = raw
      .map((p) =>
        typeof p === "string" ? p : p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string" ? (p as { text: string }).text : "",
      )
      .join("\n");
  else if (raw === undefined || raw === null) return undefined;
  else text = JSON.stringify(raw, null, 2);
  return text || undefined;
}

export function toolOutput(raw: unknown, opts?: { uncapped?: boolean }): string | undefined {
  const text = toolText(raw);
  if (!text) return undefined;
  return opts?.uncapped ? text : cap(text);
}

function toolStepOf(name: string, args: Record<string, unknown> | null, id?: string | null, kind?: string, toolName?: string, uncapped = false): ToolStep {
  const effective = toolName ?? name;
  const step: ToolStep = { name };
  if (id) step.id = id;
  if (kind) step.acp_kind = kind;
  if (toolName) step.acp_tool = toolName;
  const given = toolInputOf(effective, args, uncapped);
  if (given !== undefined) step.input = given;
  const said = args && descriptionOf(effective, args);
  if (said && said !== given) step.description = said.split("\n")[0].slice(0, DESCRIPTION_MAX);
  if (isPlanTool(effective)) {
    const plan = planItemsFromInput(args);
    if (plan) step.plan = plan;
  }
  return step;
}

export function toolStep(name: string, input: unknown, id?: string | null, kind?: string, toolName?: string): ToolStep {
  return toolStepOf(name, argsOf(input), id, kind, toolName);
}

const lastLine = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1) ?? "";

/**
 * What a failed call's result says went wrong: its last line before the harness's own note (pi closes a failed bash
 * result with `<harness>[error] Command exited with code 127</harness>`), and that note too when it says more than an
 * exit code (a timeout).
 */
export function errorOf(output: string): string {
  const note = /<harness>\s*([\s\S]*?)\s*<\/harness>\s*$/.exec(output);
  const said = lastLine(note ? output.slice(0, note.index) : output);
  const why = note ? lastLine(note[1]).replace(/^\[error\]\s*/, "") : "";
  return [said, /exited with code \d+/.test(why) ? "" : why].filter(Boolean).join(" — ");
}

export function withResult(step: ToolStep, raw: unknown, failed: boolean, images?: readonly string[], opts?: { uncapped?: boolean }): ToolStep {
  const output = toolOutput(raw, opts);
  const error = failed ? errorOf(toolText(raw) ?? "") : "";
  const effective = step.acp_tool ?? step.name;
  const plan = !failed && isPlanTool(effective) ? (planItems(toolText(raw) ?? "") ?? step.plan ?? planItemsFromInput(step.input)) : null;
  const { plan: _dropped, ...base } = step;
  return {
    ...base,
    ...(output !== undefined ? { output } : {}),
    ...(failed ? { failed: true } : {}),
    ...(error ? { error } : {}),
    ...(plan ? { plan } : {}),
    ...(images?.length ? { images: [...images] } : {}),
  };
}

export const PLAN_TOOL = "plan";

const PLAN_TOOLS: ReadonlySet<string> = new Set([PLAN_TOOL, "update_steps", "TodoWrite", "UpdatePlan", "update_plan", "todowrite"]);
export const isPlanTool = (name: string): boolean => PLAN_TOOLS.has(canonicalToolName(name));

const PLAN_MARK: Partial<Record<string, PlanItem["status"]>> = {
  "[x]": "completed",
  "[~]": "in_progress",
  "[ ]": "pending",
  "[-]": "skipped",
  "[!]": "failed",
};

export function planItems(text: string): PlanItem[] | null {
  const lines = text.split("\n").filter((l) => l.trim());
  if (!lines.length) return null;
  const items: PlanItem[] = [];
  for (const l of lines) {
    const status = PLAN_MARK[l.slice(0, 3)];
    if (!status || l[3] !== " ") return null;
    items.push({ content: l.slice(4).trim(), status });
  }
  return items;
}

function normalizePlanStatus(raw: unknown): PlanItem["status"] | null {
  if (raw === "completed" || raw === "done") return "completed";
  if (raw === "in_progress") return "in_progress";
  if (raw === "pending" || raw === "not_started") return "pending";
  if (raw === "skipped" || raw === "cancelled" || raw === "canceled") return "skipped";
  if (raw === "failed") return "failed";
  return null;
}

export function planItemsFromInput(input: unknown): PlanItem[] | null {
  const args = argsOf(input);
  if (!args) return null;
  const list = [args.steps, args.todos, args.plan].find((v) => Array.isArray(v));
  if (!Array.isArray(list) || !list.length) return null;
  const items: PlanItem[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const entry = raw as { title?: unknown; content?: unknown; step?: unknown; status?: unknown };
    const text = [entry.title, entry.content, entry.step].find((v): v is string => typeof v === "string" && v.trim() !== "");
    const status = normalizePlanStatus(entry.status);
    if (!text || !status) return null;
    items.push({ content: text.replace(/\s+/g, " ").trim(), status });
  }
  return items;
}

function toolLabelOf(name: string, args: Record<string, unknown> | null, toolName?: string): string {
  if (!args) return name;
  const effective = toolName ?? name;
  const question = isQuestionTool(effective) ? (args.questions as Array<{ question?: string }> | undefined)?.[0]?.question?.trim() : undefined;
  const cmd =
    typeof args.command === "string" && args.command.trim()
      ? args.command.trim()
      : typeof args.CommandLine === "string" && args.CommandLine.trim()
        ? args.CommandLine.trim()
        : undefined;
  const arg = cmd ? shellTitle(cmd) : (argOf(args) ?? titleOf(effective, args));
  const namedBy = NAMED_BY_INSTEAD_OF_DESCRIPTION[canonicalToolName(effective)];
  const ownName = namedBy && typeof args[namedBy] === "string" ? args[namedBy].trim() : undefined;
  const target = question || (arg ?? ownName)?.split("\n")[0];
  if (!target) return name;
  const key = argKey(args);
  const isPath = !question && target === arg && key !== undefined && PATH_KEYS.has(key);
  return `${name} · ${capLabel(target, isPath)}`;
}

export function toolLabel(name: string, input: unknown, toolName?: string): string {
  return toolLabelOf(name, argsOf(input), toolName);
}

export function toolCall(
  name: string,
  input: unknown,
  id?: string | null,
  kind?: string,
  toolName?: string,
  opts?: { uncapped?: boolean },
): { text: string; step: ToolStep } {
  const args = argsOf(input);
  return { text: toolLabelOf(name, args, toolName), step: toolStepOf(name, args, id, kind, toolName, opts?.uncapped === true) };
}

export const NO_HISTORY_TOOLS_NOTE = "Earlier turns are not searchable by this harness";

export function switchedText(from: string, to: string): string {
  if (from && to) return `Switched from ${from} to ${to}`;
  return to ? `Switched to ${to}` : "Switched harness";
}

export function movedMark(from: string, to: string): string {
  const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<loki-moved from="${attr(from)}" to="${attr(to)}"/>`;
}

export function switchedMark(from: string, to: string, noHistoryTools = false): string {
  const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<loki-switched from="${attr(from)}" to="${attr(to)}"${noHistoryTools ? ' no_history_tools="1"' : ""}/>`;
}

export interface SuggestedFrom {
  from_agent: string;
  from_chat: string;
  title: string;
}

export function suggestedMark(from: SuggestedFrom): string {
  const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<loki-suggested from_agent="${attr(from.from_agent)}" from_chat="${attr(from.from_chat)}" title="${attr(from.title)}"/>`;
}

export function suggestedOf(text: string): SuggestedFrom | null {
  const m = /<loki-suggested\b([^>]*)\/>/.exec(text);
  if (!m) return null;
  const field = (name: string) => decodeEntities(new RegExp(`\\b${name}="([^"]*)"`).exec(m[1])?.[1] ?? "");
  const fromChat = field("from_chat");
  return fromChat ? { from_agent: field("from_agent"), from_chat: fromChat, title: field("title") } : null;
}

export function chatMessageBlock(from: SuggestedFrom, text: string): string {
  const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const body = text.replace(/<\/loki-chat-message/g, "&lt;/loki-chat-message");
  return `<loki-chat-message from_agent="${attr(from.from_agent)}" from_chat="${attr(from.from_chat)}" title="${attr(from.title)}">\n${body}\n</loki-chat-message>`;
}

export function chatMessageOf(text: string): (SuggestedFrom & { text: string }) | null {
  const m = /<loki-chat-message\b([^>]*)>([\s\S]*?)<\/loki-chat-message>/.exec(text);
  if (!m) return null;
  const field = (name: string) => decodeEntities(new RegExp(`\\b${name}="([^"]*)"`).exec(m[1])?.[1] ?? "");
  const fromChat = field("from_chat");
  return fromChat
    ? {
        from_agent: field("from_agent"),
        from_chat: fromChat,
        title: field("title"),
        text: m[2].trim().replace(/&lt;\/loki-chat-message/g, "</loki-chat-message"),
      }
    : null;
}
