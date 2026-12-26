import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { defineExtension, section, type ConversationId, type DocumentReader, type Extension } from "@earendil-works/pi-durable";
import type { FileRef, TranscriptRow } from "../core/attention/transcript.ts";
import type { JsonValue } from "@earendil-works/chord/json";
import { piTool, type ChatTool, type ChatToolResult } from "./chat-tools.ts";
import { SCRIPT_TOOL } from "./scripts.ts";
import type { ChatProjection } from "./chats.ts";
import { AgentInfoDoc, ChatDoc } from "./kernel/index.ts";

export type ChatHistory = Pick<ChatProjection, "thread" | "compactedSince"> &
  Partial<Pick<ChatProjection, "ensureLoaded" | "list" | "info" | "hasReset" | "fullThread">>;

const SCRIPTS_ONLY = ["tools"] as const;

const HITS = 10;
const MAX_HITS = 50;
const EXCERPT = 300;
const READ_CHARS = 8000;
const FULL_READ_CHARS = 32_000;
const LOAD_AT_ONCE = 4;

const SUMMARIZED = "Earlier turns of this conversation were summarized; every one is stored.";
const SWITCHED = "Earlier turns of this conversation are outside your active context; every one is stored in full.";
const FIND_IN_SCRIPT = "Find them with history_search and read them with history_read, in a script, before you guess.";
const FIND_DIRECT = "Find them with history_search and read them with history_read before you guess.";

const ROLES = new Set<TranscriptRow["role"]>(["user", "assistant", "tool", "event"]);

export interface RowImage {
  name?: string;
  path: string;
}

export interface SearchOptions {
  query?: string;
  role?: TranscriptRow["role"] | null;
  hasImages?: boolean;
  hasFiles?: boolean;
  afterMs?: number | null;
  beforeMs?: number | null;
  limit?: number;
  offset?: number;
  chatImagesDir?: string;
}

export interface ReadOptions {
  full?: boolean;
  charOffset?: number;
  chatImagesDir?: string;
}

async function chatOf(
  read: DocumentReader,
  conversationId: ConversationId,
  context: Context,
): Promise<{ agentId: string; chatId: string; switched: boolean } | null> {
  const [agent, chat] = await Promise.all([read.snapshot(AgentInfoDoc, context), read.snapshot(ChatDoc, conversationId, context)]);
  return agent?.id && chat?.id ? { agentId: agent.id, chatId: chat.id, switched: chat.switched === true } : null;
}

function speaker(row: TranscriptRow): string {
  if (row.role === "user") return "person";
  if (row.role === "assistant") return "you";
  if (row.role === "tool") return `tool ${row.tool?.name ?? row.text}`;
  return "event";
}

export function rowImages(row: TranscriptRow, chatImagesDir?: string): RowImage[] {
  const toPath = (img: string) => (chatImagesDir ? join(chatImagesDir, img) : img);
  if (row.role === "user" && row.images?.length) {
    return row.images.map((img, i) => {
      const name = row.image_names?.[i]?.trim();
      return name ? { name, path: toPath(img) } : { path: toPath(img) };
    });
  }
  if (row.role === "tool" && row.tool?.images?.length) {
    return row.tool.images.map((img) => ({ path: toPath(img) }));
  }
  return [];
}

function body(row: TranscriptRow, chatImagesDir?: string): string {
  if (row.role === "event") {
    const text = row.text.trim();
    const summary = row.summary?.trim();
    const parts = [summary ? `${text} (${summary})` : text];
    if (row.command?.trim()) parts.push(`command: ${row.command.trim()}`);
    if (row.subagent_chat?.trim()) parts.push(`subagent_chat: ${row.subagent_chat.trim()}`);
    if (row.detail?.trim()) parts.push(row.detail.trim());
    return parts.filter(Boolean).join("\n");
  }
  if (row.role === "tool" && row.tool) {
    const { input, output, failed, error } = row.tool;
    const parts: string[] = [];
    if (input) parts.push(`input: ${input}`);
    if (failed) {
      if (error) {
        parts.push(`failed: ${error}`);
        if (output && output.trim() !== error.trim()) parts.push(`output: ${output}`);
      } else {
        parts.push(`failed: ${output ?? ""}`);
      }
    } else if (output) {
      parts.push(`output: ${output}`);
    }
    for (const img of rowImages(row, chatImagesDir)) parts.push(`[image: ${img.path}]`);
    return parts.length ? parts.join("\n") : row.text.trim();
  }
  const parts: string[] = [];
  const text = row.text.trim();
  if (text) parts.push(text);
  for (const img of rowImages(row, chatImagesDir)) {
    parts.push(img.name ? `[image: ${img.name} (${img.path})]` : `[image: ${img.path}]`);
  }
  for (const f of row.files ?? []) {
    parts.push(`[file: ${f.name} (${f.path})]`);
  }
  return parts.join("\n");
}

function rowLine(row: TranscriptRow, n: number, words?: string, chatImagesDir?: string): string {
  const at = row.at ? ` ${row.at.slice(0, 16).replace("T", " ")}` : "";
  return `#${n} ${speaker(row)}${at}: ${words ?? body(row, chatImagesDir)}`;
}

function excerpt(text: string, at: number, length: number): string {
  const start = Math.max(0, at - Math.floor((EXCERPT - length) / 2));
  const end = Math.min(text.length, start + EXCERPT);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

export function parseQueryTerms(raw: string): string[] {
  const terms: string[] = [];
  for (const match of raw.matchAll(/"([^"]+)"|(\S+)/g)) {
    const piece = (match.at(1) || match.at(2) || "").replace(/\s+/g, " ").trim().toLowerCase();
    if (piece) terms.push(piece);
  }
  return terms;
}

export function parseBound(raw: unknown, kind: "after" | "before"): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") throw new Error(`invalid ${kind} date: expected an ISO date string`);
  const s = raw.trim();
  if (!s) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(s) ? (kind === "after" ? `${s}T00:00:00.000Z` : `${s}T23:59:59.999Z`) : s;
  const ms = Date.parse(normalized);
  if (Number.isNaN(ms)) throw new Error(`invalid ${kind} date: ${s}`);
  return ms;
}

export function parseRole(raw: unknown): TranscriptRow["role"] | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw === "string" && ROLES.has(raw as TranscriptRow["role"])) return raw as TranscriptRow["role"];
  const label = typeof raw === "string" ? `"${raw}"` : JSON.stringify(raw);
  throw new Error(`invalid role ${label}: expected user, assistant, tool, or event`);
}

export function clampLimit(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return HITS;
  return Math.max(1, Math.min(MAX_HITS, Math.floor(raw)));
}

export function clampOffset(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0;
  return Math.max(0, Math.floor(raw));
}

function rowTimestamp(row: TranscriptRow): number | null {
  if (!row.at) return null;
  const ms = Date.parse(row.at);
  return Number.isNaN(ms) ? null : ms;
}

export function hasActiveFilters(opts: SearchOptions): boolean {
  return (
    (opts.role !== undefined && opts.role !== null) ||
    opts.hasImages !== undefined ||
    opts.hasFiles !== undefined ||
    (opts.afterMs !== undefined && opts.afterMs !== null) ||
    (opts.beforeMs !== undefined && opts.beforeMs !== null)
  );
}

interface SearchHitItem {
  row: number;
  speaker: string;
  at: string | null;
  excerpt: string;
  images?: RowImage[];
  files?: FileRef[];
  conversation_id?: string;
  chat_title?: string | null;
  archived?: boolean;
}

export interface MatchedRow {
  row: number;
  rowObj: TranscriptRow;
  excerpt: string;
  sortTime: number;
  images: RowImage[];
  files: FileRef[];
  conversationId?: string;
  chatTitle?: string | null;
  archived?: boolean;
}

export function matchRows(
  rows: readonly TranscriptRow[],
  terms: readonly string[],
  opts: SearchOptions,
  meta?: { conversationId: string; chatTitle: string | null; archived: boolean; fallbackTime: number },
): MatchedRow[] {
  const out: MatchedRow[] = [];
  for (let n = rows.length - 1; n >= 0; n--) {
    const row = rows[n];
    if (opts.role && row.role !== opts.role) continue;
    const images = rowImages(row, opts.chatImagesDir);
    if (opts.hasImages !== undefined && images.length > 0 !== opts.hasImages) continue;
    const files = row.files ?? [];
    if (opts.hasFiles !== undefined && files.length > 0 !== opts.hasFiles) continue;
    const rowMs = rowTimestamp(row);
    if (opts.afterMs !== undefined && opts.afterMs !== null && (rowMs === null || rowMs < opts.afterMs)) continue;
    if (opts.beforeMs !== undefined && opts.beforeMs !== null && (rowMs === null || rowMs > opts.beforeMs)) continue;
    const text = body(row, opts.chatImagesDir);
    const flat = (row.role === "tool" ? `${row.text} ${text}` : text).replace(/\s+/g, " ");
    let firstAt = 0;
    let firstLen = 0;
    if (terms.length > 0) {
      const lower = flat.toLowerCase();
      let matched = true;
      for (let i = 0; i < terms.length; i++) {
        const at = lower.indexOf(terms[i]);
        if (at < 0) {
          matched = false;
          break;
        }
        if (i === 0) {
          firstAt = at;
          firstLen = terms[i].length;
        }
      }
      if (!matched) continue;
    }
    out.push({
      row: n,
      rowObj: row,
      excerpt: excerpt(flat, firstAt, firstLen),
      sortTime: rowMs ?? meta?.fallbackTime ?? 0,
      images,
      files,
      ...(meta ? { conversationId: meta.conversationId, chatTitle: meta.chatTitle, archived: meta.archived } : {}),
    });
  }
  return out;
}

function hitToJson(h: SearchHitItem): Record<string, JsonValue> {
  return {
    row: h.row,
    speaker: h.speaker,
    at: h.at,
    excerpt: h.excerpt,
    ...(h.images?.length ? { images: h.images.map((i) => ({ ...(i.name ? { name: i.name } : {}), path: i.path })) } : {}),
    ...(h.files?.length
      ? {
          files: h.files.map((f) => ({
            path: f.path,
            name: f.name,
            ...(f.size !== undefined ? { size: f.size } : {}),
            ...(f.mime !== undefined ? { mime: f.mime } : {}),
          })),
        }
      : {}),
    ...(h.conversation_id !== undefined ? { conversation_id: h.conversation_id, chat_title: h.chat_title ?? null, archived: h.archived === true } : {}),
  };
}

function rowToJson(r: ReadRowItem): Record<string, JsonValue> {
  return {
    row: r.row,
    speaker: r.speaker,
    at: r.at,
    text: r.text,
    ...(r.images?.length ? { images: r.images.map((i) => ({ ...(i.name ? { name: i.name } : {}), path: i.path })) } : {}),
    ...(r.files?.length
      ? {
          files: r.files.map((f) => ({
            path: f.path,
            name: f.name,
            ...(f.size !== undefined ? { size: f.size } : {}),
            ...(f.mime !== undefined ? { mime: f.mime } : {}),
          })),
        }
      : {}),
  };
}

function toHitItem(m: MatchedRow): SearchHitItem {
  return {
    row: m.row,
    speaker: speaker(m.rowObj),
    at: m.rowObj.at ?? null,
    excerpt: m.excerpt,
    ...(m.images.length ? { images: m.images } : {}),
    ...(m.files.length ? { files: m.files } : {}),
    ...(m.conversationId !== undefined ? { conversation_id: m.conversationId, chat_title: m.chatTitle ?? null, archived: m.archived === true } : {}),
  };
}

export function formatSearchResult(
  matches: readonly MatchedRow[],
  label: string,
  opts: SearchOptions,
  allChats?: { searchedChats: number },
): { text: string; total: number; offset: number; hasMore: boolean; hits: SearchHitItem[] } {
  const limit = clampLimit(opts.limit);
  const offset = clampOffset(opts.offset);
  const total = matches.length;
  const page = matches.slice(offset, offset + limit);
  const hasMore = offset + page.length < total;
  const filtersActive = hasActiveFilters(opts);

  if (!total) {
    if (allChats) {
      return {
        text: label
          ? `No row across ${allChats.searchedChats} ${allChats.searchedChats === 1 ? "chat" : "chats"} matches "${label}". Try other words or filters.`
          : `No row across ${allChats.searchedChats} ${allChats.searchedChats === 1 ? "chat" : "chats"} matches these filters.`,
        total: 0,
        offset,
        hasMore: false,
        hits: [],
      };
    }
    if (label && !filtersActive) {
      return { text: `No row of this conversation contains "${label}". Try other words.`, total: 0, offset, hasMore: false, hits: [] };
    }
    return {
      text: label
        ? `No row of this conversation matches "${label}" with these filters. Try other words or filters.`
        : "No row of this conversation matches these filters.",
      total: 0,
      offset,
      hasMore: false,
      hits: [],
    };
  }

  let header: string;
  if (offset > 0) {
    const range = page.length ? `${offset + 1}–${offset + page.length}` : "none";
    header = `${total} matching ${total === 1 ? "row" : "rows"} (showing ${range}, offset ${offset}):`;
  } else if (label) {
    const more = hasMore ? ` (the newest ${page.length} shown: search for something narrower, or read around a row with history_read)` : "";
    const scope = allChats ? ` across ${allChats.searchedChats} ${allChats.searchedChats === 1 ? "chat" : "chats"}` : "";
    header = `${total} ${total === 1 ? "row contains" : "rows contain"} "${label}"${scope}${more}:`;
  } else {
    const more = hasMore ? ` (the newest ${page.length} shown: pass offset: ${page.length} for more)` : "";
    const scope = allChats ? ` across ${allChats.searchedChats} ${allChats.searchedChats === 1 ? "chat" : "chats"}` : "";
    header = `${total} matching ${total === 1 ? "row" : "rows"}${scope}${more}:`;
  }

  const lines = page.map((m) => {
    const line = rowLine(m.rowObj, m.row, m.excerpt, opts.chatImagesDir);
    if (!m.conversationId) return line;
    const title = m.chatTitle ? ` "${m.chatTitle}"` : "";
    const archived = m.archived ? " (archived)" : "";
    return `[${m.conversationId}${title}${archived}] ${line}`;
  });

  return { text: `${header}\n${lines.join("\n")}`, total, offset, hasMore, hits: page.map(toHitItem) };
}

function searchStructured(rows: readonly TranscriptRow[], opts: SearchOptions): ReturnType<typeof formatSearchResult> {
  const label = (opts.query ?? "").trim();
  const terms = parseQueryTerms(label);
  if (!terms.length && !hasActiveFilters(opts)) {
    throw new Error("history_search needs words to look for or a filter");
  }
  const matches = matchRows(rows, terms, opts);
  return formatSearchResult(matches, label, opts);
}

export function searchRows(rows: readonly TranscriptRow[], query: string, opts: Omit<SearchOptions, "query"> = {}): string {
  return searchStructured(rows, { ...opts, query }).text;
}

interface ReadRowItem {
  row: number;
  speaker: string;
  at: string | null;
  text: string;
  images?: RowImage[];
  files?: FileRef[];
}

function readStructured(
  rows: readonly TranscriptRow[],
  from: number,
  to?: number,
  opts: ReadOptions = {},
): { text: string; from: number; to: number | null; nextFrom: number | null; nextCharOffset: number | null; items: ReadRowItem[] } {
  const last = rows.length - 1;
  const start = Math.max(0, Math.floor(from));
  if (start > last) {
    return {
      text: last < 0 ? "This conversation has no rows yet." : `Nothing at #${start}: this conversation's rows are #0 to #${last}.`,
      from: start,
      to: null,
      nextFrom: null,
      nextCharOffset: null,
      items: [],
    };
  }
  const end = Math.min(last, to === undefined ? last : Math.floor(to));
  const budget = opts.full ? FULL_READ_CHARS : READ_CHARS;
  const charOffset = opts.charOffset !== undefined && Number.isFinite(opts.charOffset) ? Math.max(0, Math.floor(opts.charOffset)) : 0;
  const lines: string[] = [];
  const items: ReadRowItem[] = [];
  let used = 0;
  let nextFrom: number | null = null;
  let nextCharOffset: number | null = null;
  let actualEnd = start - 1;
  for (let n = start; n <= end; n++) {
    const row = rows[n];
    const rowBody = body(row, opts.chatImagesDir);
    const line = rowLine(row, n, rowBody, opts.chatImagesDir);
    const isFirst = lines.length === 0;
    if (!isFirst && used + line.length > budget) {
      lines.push(`[stopped before #${n}; read on with history_read from ${n}]`);
      nextFrom = n;
      break;
    }
    const imgs = rowImages(row, opts.chatImagesDir);
    const files = row.files ?? [];
    if (isFirst && (charOffset > 0 || line.length > budget)) {
      if (charOffset >= line.length) {
        lines.push(`[row #${n} has only ${line.length} characters]`);
        actualEnd = n;
        break;
      }
      const sliceEnd = Math.min(line.length, charOffset + budget);
      const slice = line.slice(charOffset, sliceEnd);
      if (sliceEnd < line.length) {
        nextCharOffset = sliceEnd;
        const fullArg = opts.full ? ", full: true" : "";
        lines.push(
          `${slice}\n[row #${n} cut at char ${sliceEnd} of ${line.length}; read on with history_read({ from: ${n}, to: ${n}${fullArg}, char_offset: ${sliceEnd} })]`,
        );
      } else {
        lines.push(slice);
      }
      items.push({
        row: n,
        speaker: speaker(row),
        at: row.at ?? null,
        text: slice,
        ...(imgs.length ? { images: imgs } : {}),
        ...(files.length ? { files } : {}),
      });
      actualEnd = n;
      used += slice.length + 1;
      if (nextCharOffset !== null) break;
      continue;
    }
    lines.push(line);
    items.push({
      row: n,
      speaker: speaker(row),
      at: row.at ?? null,
      text: rowBody,
      ...(imgs.length ? { images: imgs } : {}),
      ...(files.length ? { files } : {}),
    });
    actualEnd = n;
    used += line.length + 1;
  }
  if (nextFrom === null && nextCharOffset === null && actualEnd < last) nextFrom = actualEnd + 1;
  return { text: lines.join("\n"), from: start, to: actualEnd >= start ? actualEnd : null, nextFrom, nextCharOffset, items };
}

export function readRows(rows: readonly TranscriptRow[], from: number, to?: number, opts?: ReadOptions): string {
  return readStructured(rows, from, to, opts).text;
}

export function historyTools(history: ChatHistory, chatImagesDir?: string): ChatTool[] {
  const rowsOf = async (
    read: DocumentReader,
    conversationId: ConversationId,
    targetConversationId: unknown,
    context: Context,
    full = false,
  ): Promise<{ chatId: string; rows: readonly TranscriptRow[] }> => {
    const chat = await chatOf(read, conversationId, context);
    if (!chat) throw new Error("this chat belongs to no agent");
    const targetId = typeof targetConversationId === "string" && targetConversationId.trim() ? targetConversationId.trim() : chat.chatId;
    if (full && history.fullThread) {
      return { chatId: targetId, rows: await history.fullThread(targetId, chat.agentId) };
    }
    await history.ensureLoaded?.(targetId, chat.agentId);
    return { chatId: targetId, rows: history.thread(targetId, chat.agentId) };
  };
  return [
    {
      kind: "read",
      name: "history_search",
      callers: SCRIPTS_ONLY,
      outputSchema: { type: "object" },
      description:
        'Search this conversation\'s history (or another chat via `conversation_id`, or all non-hidden open/archived chats of this agent via `all_chats: true`), including compacted turns, pre-/clear turns, images, attached files, event details, and failed tool outputs. All words must match (any order, case-insensitive; quote "exact phrases"). `query` is optional when filters are passed. Newest first with pagination.',
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: 'Words to find (all must match, any order, case-insensitive; wrap "exact phrases" in double quotes). Optional with filters.',
          },
          conversation_id: {
            type: "string",
            description: "Optional conversation id belonging to this agent; omit for this chat. Cannot be combined with all_chats.",
          },
          all_chats: { type: "boolean", description: "Search across all non-hidden chats (open and archived) of this agent, newest first." },
          role: { type: "string", enum: ["user", "assistant", "tool", "event"], description: "Keep only rows of this role." },
          has_images: { type: "boolean", description: "Filter to rows with (true) or without (false) images." },
          has_files: { type: "boolean", description: "Filter to rows with (true) or without (false) attached files." },
          after: { type: "string", description: "Inclusive lower bound as ISO date (YYYY-MM-DD) or timestamp." },
          before: { type: "string", description: "Inclusive upper bound as ISO date (YYYY-MM-DD) or timestamp." },
          limit: { type: "integer", description: "Max hits to return (default 10, max 50)." },
          offset: { type: "integer", description: "Hits to skip for pagination (default 0)." },
        },
      },
      run: async (args, call, context): Promise<ChatToolResult> => {
        const query = typeof args.query === "string" ? args.query : "";
        const allChats = args.all_chats === true;
        const targetArg = typeof args.conversation_id === "string" && args.conversation_id.trim() ? args.conversation_id.trim() : undefined;
        if (allChats && targetArg) throw new Error("pass either all_chats or conversation_id, not both");
        const opts: SearchOptions = {
          query,
          role: parseRole(args.role),
          ...(typeof args.has_images === "boolean" ? { hasImages: args.has_images } : {}),
          ...(typeof args.has_files === "boolean" ? { hasFiles: args.has_files } : {}),
          afterMs: parseBound(args.after, "after"),
          beforeMs: parseBound(args.before, "before"),
          limit: clampLimit(args.limit),
          offset: clampOffset(args.offset),
          chatImagesDir,
        };
        const label = query.trim();
        const terms = parseQueryTerms(label);
        if (!terms.length && !hasActiveFilters(opts)) {
          throw new Error("history_search needs words to look for or a filter");
        }
        if (allChats) {
          const chat = await chatOf(call.read, call.conversationId, context);
          if (!chat) throw new Error("this chat belongs to no agent");
          const candidates = (history.list?.() ?? [])
            .filter((c) => c.agentId === chat.agentId && !c.hidden)
            .sort((a, b) => (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? ""));
          const eligible = candidates.flatMap((candidate) => {
            const chatLastMs = candidate.lastMessageAt ? Date.parse(candidate.lastMessageAt) : Number.NaN;
            const validLastMs = Number.isNaN(chatLastMs) ? null : chatLastMs;
            if (opts.afterMs !== null && opts.afterMs !== undefined && validLastMs !== null && validLastMs < opts.afterMs) return [];
            return [{ candidate, validLastMs }];
          });
          const queue = [...eligible];
          const loadNext = async (): Promise<void> => {
            const next = queue.shift();
            if (!next) return;
            await history.ensureLoaded?.(next.candidate.conversationId, chat.agentId);
            return loadNext();
          };
          await Promise.all(Array.from({ length: Math.min(LOAD_AT_ONCE, queue.length) }, () => loadNext()));
          const allMatches: MatchedRow[] = [];
          for (const { candidate, validLastMs } of eligible) {
            const rows = history.thread(candidate.conversationId, chat.agentId);
            const chatTitle = history.info?.(candidate.conversationId, chat.agentId)?.title ?? null;
            allMatches.push(
              ...matchRows(rows, terms, opts, {
                conversationId: candidate.conversationId,
                chatTitle,
                archived: candidate.archived,
                fallbackTime: validLastMs ?? 0,
              }),
            );
          }
          allMatches.sort((a, b) => b.sortTime - a.sortTime || b.row - a.row);
          const found = formatSearchResult(allMatches, label, opts, { searchedChats: eligible.length });
          return {
            output: [{ type: "text", text: found.text }],
            structuredOutput: {
              all_chats: true,
              query: label,
              total: found.total,
              offset: found.offset,
              has_more: found.hasMore,
              hits: found.hits.map(hitToJson),
            },
          };
        }
        const { chatId, rows } = await rowsOf(call.read, call.conversationId, targetArg, context);
        const found = searchStructured(rows, opts);
        return {
          output: [{ type: "text", text: found.text }],
          structuredOutput: {
            conversation_id: chatId,
            query: label,
            total: found.total,
            offset: found.offset,
            has_more: found.hasMore,
            hits: found.hits.map(hitToJson),
          },
        };
      },
    },
    {
      kind: "read",
      name: "history_read",
      callers: SCRIPTS_ONLY,
      outputSchema: { type: "object" },
      description:
        "Read rows of this conversation's (or another chat's belonging to this agent via `conversation_id`) history by number, including images, attached files, event details, and failed tool outputs. Pass `full: true` to read uncapped tool input/output from storage; long reads stop and say where to continue (via `from` or `char_offset`).",
      parameters: {
        type: "object",
        properties: {
          from: { type: "integer", description: "The first row" },
          to: { type: "integer", description: "The last row, included; the conversation's end when left out" },
          conversation_id: { type: "string", description: "Optional conversation id belonging to this agent; omit for this chat." },
          full: { type: "boolean", description: "Read uncapped tool inputs and outputs from storage (32,000 char budget)." },
          char_offset: { type: "integer", description: "Character offset into the first row when continuing a cut row." },
        },
        required: ["from"],
      },
      run: async (args, call, context): Promise<ChatToolResult> => {
        const full = args.full === true;
        const { chatId, rows } = await rowsOf(call.read, call.conversationId, args.conversation_id, context, full);
        const from = typeof args.from === "number" ? args.from : 0;
        const to = typeof args.to === "number" ? args.to : undefined;
        const charOffset = typeof args.char_offset === "number" ? args.char_offset : 0;
        const res = readStructured(rows, from, to, { full, charOffset, chatImagesDir });
        return {
          output: [{ type: "text", text: res.text }],
          structuredOutput: {
            conversation_id: chatId,
            from: res.from,
            to: res.to,
            next_from: res.nextFrom,
            next_char_offset: res.nextCharOffset,
            rows: res.items.map(rowToJson),
          },
        };
      },
    },
  ];
}

export function historyExtension(history: ChatHistory, chatImagesDir?: string): Extension {
  return defineExtension({
    name: "loki.history",
    sections: [
      section("history", async (input, context) => {
        const offered = (name: string) => input.agent.tools.some((t) => t.name === name);
        const tail = offered(SCRIPT_TOOL) ? FIND_IN_SCRIPT : offered("history_search") ? FIND_DIRECT : undefined;
        if (!tail) return undefined;
        const chat = await chatOf(input.read, input.conversationId, context);
        if (!chat) return undefined;
        const compacted = history.compactedSince(chat.chatId, chat.agentId, 0);
        const reset = !compacted && !chat.switched && history.hasReset?.(chat.chatId, chat.agentId) === true;
        if (!compacted && !chat.switched && !reset) return undefined;
        return `${compacted ? SUMMARIZED : SWITCHED} ${tail}`;
      }),
    ],
    tools: historyTools(history, chatImagesDir).map(piTool),
  });
}
