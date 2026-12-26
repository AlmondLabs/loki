import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fromJsonSchema, McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import type { ChatSummary, McpServerStatus } from "../core/frame-types.ts";
import type { TranscriptRow } from "../core/attention/transcript.ts";
import { messageOf } from "../core/errors.ts";
import { isAgentId } from "../core/frames.ts";
import type { SecretBackend } from "../daemon/credentials.ts";
import {
  clampLimit,
  clampOffset,
  formatSearchResult,
  hasActiveFilters,
  matchRows,
  parseBound,
  parseQueryTerms,
  parseRole,
  readRows,
  type MatchedRow,
  type SearchOptions,
} from "../daemon/history-tools.ts";
import { walkMemoryFiles } from "../daemon/memory-git.ts";
import { isBinaryFile, searchMemory, type SearchRoot } from "../daemon/memory-search.ts";
import { McpHttpRelay } from "../daemon/mcp/proxy.ts";
import { containedFile, memoryRoot } from "./agents.ts";
import type { ChatSource } from "./chat-source.ts";
import { clampInt, isHexToken, isObj, readJson, writeJsonAtomic } from "./json-file.ts";
import { MCP_SERVER_PATH } from "./paths.ts";
import { sameSecret, type Route } from "./server.ts";

export const MCP_TOKEN_SECRET_KEY = "loki-mcp-server-token";

const MAX_MEMORY_BYTES = 512 * 1024;
const MAX_MEMORY_HITS = 50;
const DEFAULT_MEMORY_HITS = 20;

export interface ExposedAgent {
  id: string;
  name: string;
  description: string | null;
  home_mac: string | null;
  reachable: boolean;
}

export interface McpServerDeps {
  stateFile: string;
  port: number;
  version: string;
  secrets: Pick<SecretBackend, "get" | "set">;
  chatSource: ChatSource;
  chatImagesDir?: string;
  backendDir: string;
  agents: () => ExposedAgent[] | Promise<ExposedAgent[]>;
  chats: () => ChatSummary[];
  onError?: (err: unknown) => void;
}

interface PersistedState {
  enabled: boolean;
}

interface MemoryEntry {
  path: string;
  bytes: number;
  modified_at: string;
}

const schema = (parameters: object) => fromJsonSchema<Record<string, unknown>>(parameters);

const textResult = (text: string): CallToolResult => ({ content: [{ type: "text", text }] });
const errorResult = (err: unknown): CallToolResult => ({ content: [{ type: "text", text: messageOf(err) }], isError: true });

function readState(file: string): PersistedState {
  const raw = readJson(file);
  return { enabled: isObj(raw) && raw.enabled === true };
}

function mintToken(): string {
  return randomBytes(32).toString("hex");
}

function argStr(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function argOptInt(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : undefined;
}

function visibleChats(rows: readonly ChatSummary[], includeArchived: boolean): ChatSummary[] {
  return rows.filter((c) => (c.status === "live" || (includeArchived && c.status === "archived")) && Boolean(c.conversation_id) && Boolean(c.agent_id));
}

function isRemoteChat(chat: ChatSummary, source: ChatSource): boolean {
  if (chat.home) return true;
  if (!chat.conversation_id) return false;
  return source.info(chat.conversation_id, chat.agent_id ?? null) === null;
}

function remoteLabel(chat: ChatSummary): string {
  return chat.home_name ?? chat.home ?? "another Mac";
}

function listFilesUnder(root: string, prefix: string): MemoryEntry[] {
  if (!existsSync(root)) return [];
  const out: MemoryEntry[] = [];
  for (const rel of walkMemoryFiles(root)) {
    if (rel.split("/").some((part) => part.startsWith("."))) continue;
    const full = join(root, rel);
    if (isBinaryFile(full)) continue;
    try {
      const st = statSync(full);
      if (!st.isFile()) continue;
      out.push({ path: `${prefix}${rel}`, bytes: st.size, modified_at: st.mtime.toISOString() });
    } catch {
      continue;
    }
  }
  return out;
}

function sharedMemoryDir(backendDir: string): string {
  return join(backendDir, "shared-memory");
}

function resolveMemoryTarget(backendDir: string, rawPath: string, rawAgentId: string): { root: string; rel: string; displayPath: string } {
  const path = rawPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!path) throw new Error("memory_read needs path");

  if (path.startsWith("shared/")) {
    const rel = path.slice("shared/".length);
    if (!rel) throw new Error("memory_read needs a file path under shared/");
    return { root: sharedMemoryDir(backendDir), rel, displayPath: `shared/${rel}` };
  }

  if (rawAgentId) {
    if (!isAgentId(rawAgentId)) throw new Error("invalid agent_id");
    const rel = path.startsWith(`${rawAgentId}/`) ? path.slice(rawAgentId.length + 1) : path;
    if (!rel) throw new Error("memory_read needs a file path");
    return { root: memoryRoot(rawAgentId, backendDir), rel, displayPath: `${rawAgentId}/${rel}` };
  }

  const slash = path.indexOf("/");
  if (slash <= 0) {
    throw new Error('path must start with "shared/" or "<agent_id>/" (or pass agent_id)');
  }
  const agentId = path.slice(0, slash);
  const rel = path.slice(slash + 1);
  if (!isAgentId(agentId) || !rel) throw new Error("invalid agent id in path");
  return { root: memoryRoot(agentId, backendDir), rel, displayPath: `${agentId}/${rel}` };
}

function sliceLines(content: string, displayPath: string, offset?: number, limit?: number): string {
  if (offset === undefined && limit === undefined) return content;
  const trimmed = content.endsWith("\n") ? content.slice(0, -1) : content;
  const lines = trimmed.split("\n");
  const total = lines.length;
  const startLine = offset !== undefined ? Math.max(1, offset) : 1;
  if (startLine > total) {
    return `${displayPath} has ${total} ${total === 1 ? "line" : "lines"}; offset ${startLine} is past the end.`;
  }
  const count = limit !== undefined ? Math.max(1, limit) : total - startLine + 1;
  const endLine = Math.min(total, startLine + count - 1);
  const body = lines.slice(startLine - 1, endLine).join("\n");
  const more = endLine < total ? ` (read on with offset: ${endLine + 1})` : "";
  return `[${displayPath}, lines ${startLine}–${endLine} of ${total}${more}]\n${body}`;
}

export class LokiMcpServer {
  private readonly deps: McpServerDeps;
  private readonly relay = new McpHttpRelay();
  private enabledFlag: boolean;
  private token: string | null = null;
  private loadingToken: Promise<string | null> | null = null;

  constructor(deps: McpServerDeps) {
    this.deps = deps;
    this.enabledFlag = readState(deps.stateFile).enabled;
  }

  url(): string {
    return `http://127.0.0.1:${this.deps.port}${MCP_SERVER_PATH}`;
  }

  async init(): Promise<void> {
    const existing = await this.loadToken();
    if (this.enabledFlag && !existing) {
      await this.ensureToken();
    }
  }

  async status(): Promise<McpServerStatus> {
    if (this.enabledFlag) {
      const token = await this.ensureToken();
      return { enabled: true, url: this.url(), token };
    }
    return { enabled: false, url: this.url(), token: null };
  }

  async setEnabled(enabled: boolean): Promise<McpServerStatus> {
    this.enabledFlag = enabled;
    writeJsonAtomic(this.deps.stateFile, { enabled } satisfies PersistedState);
    if (!enabled) {
      this.relay.stop();
    }
    return this.status();
  }

  async rotate(): Promise<McpServerStatus> {
    const next = mintToken();
    await this.deps.secrets.set(MCP_TOKEN_SECRET_KEY, next);
    this.token = next;
    return { enabled: this.enabledFlag, url: this.url(), token: this.enabledFlag ? next : null };
  }

  stop(): void {
    this.relay.stop();
  }

  route(): Route {
    return (req, res, url) => {
      if (url.pathname !== MCP_SERVER_PATH) return false;
      if (!this.enabledFlag) {
        res.writeHead(404, { "content-type": "text/plain" }).end("loki: not found");
        return true;
      }
      const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
      if (!this.token || !sameSecret(given, this.token)) {
        res.writeHead(401, { "content-type": "text/plain", "www-authenticate": "Bearer" }).end("loki: unauthorized");
        return true;
      }
      // Outside (Node): an unhandled rejection ends the daemon, so a request that fails fails alone.
      this.relay
        .serve(req, res, this.token, () => this.buildServer())
        .catch((err: unknown) => {
          this.deps.onError?.(err);
          if (res.headersSent) res.destroy();
          else res.writeHead(500).end();
        });
      return true;
    };
  }

  private loadToken(): Promise<string | null> {
    if (this.token) return Promise.resolve(this.token);
    if (this.loadingToken) return this.loadingToken;
    this.loadingToken = this.deps.secrets
      .get(MCP_TOKEN_SECRET_KEY)
      .then((value) => {
        if (isHexToken(value)) {
          this.token = value;
          return value;
        }
        return null;
      })
      .finally(() => {
        this.loadingToken = null;
      });
    return this.loadingToken;
  }

  private async ensureToken(): Promise<string> {
    const existing = await this.loadToken();
    if (existing) return existing;
    const next = mintToken();
    await this.deps.secrets.set(MCP_TOKEN_SECRET_KEY, next);
    this.token = next;
    return next;
  }

  private async rowsOf(conversationId: string, agentId: string, full: boolean): Promise<readonly TranscriptRow[]> {
    const source = this.deps.chatSource;
    if (full && source.fullThread) {
      return source.fullThread(conversationId, agentId);
    }
    await source.ensureLoaded?.(conversationId, agentId);
    if (source.thread) return source.thread(conversationId, agentId);
    return source.since(conversationId, agentId, 0).rows;
  }

  private resolveVisibleChat(conversationId: string, agentIdArg: string, includeArchived: boolean): ChatSummary {
    const matches = visibleChats(this.deps.chats(), includeArchived).filter(
      (c) => c.conversation_id === conversationId && (!agentIdArg || c.agent_id === agentIdArg),
    );
    if (matches.length === 0) {
      throw new Error(`chat "${conversationId}" was not found or is not visible`);
    }
    if (matches.length > 1) {
      const agents = matches.map((c) => c.agent_id).join(", ");
      throw new Error(`multiple agents have chat "${conversationId}" (${agents}): pass agent_id`);
    }
    return matches[0];
  }

  private buildServer(): McpServer {
    const server = new McpServer({ name: "loki", version: this.deps.version });
    const readOnly = { readOnlyHint: true };

    server.registerTool(
      "agent_list",
      {
        description: "List loki's agents (id, name, description, home_mac, reachable) across this Mac and reachable paired Macs.",
        inputSchema: schema({
          type: "object",
          properties: {
            filter: { type: "string", description: "Optional case-insensitive text filter across id, name, or description." },
          },
          additionalProperties: false,
        }),
        annotations: readOnly,
      },
      async (args) => {
        try {
          const filter = argStr(args.filter).toLowerCase();
          const all = await this.deps.agents();
          const agents = filter ? all.filter((a) => `${a.id} ${a.name} ${a.description ?? ""}`.toLowerCase().includes(filter)) : all;
          return textResult(JSON.stringify({ agents }, null, 2));
        } catch (err) {
          return errorResult(err);
        }
      },
    );

    server.registerTool(
      "chat_list",
      {
        description:
          "List visible chats across this Mac and reachable paired Macs (excluding hidden, background pass, advisor, and helper chats). Pass include_archived: true to include archived chats.",
        inputSchema: schema({
          type: "object",
          properties: {
            agent_id: { type: "string", description: "Optional agent id to filter by." },
            filter: { type: "string", description: "Optional case-insensitive text filter across title, purpose, folder, or agent name." },
            label: { type: "string", description: "Optional label to filter by (case-insensitive)." },
            include_archived: { type: "boolean", description: "Include archived chats alongside open chats (default false)." },
          },
          additionalProperties: false,
        }),
        annotations: readOnly,
      },
      (args) => {
        try {
          const agentFilter = argStr(args.agent_id);
          const textFilter = argStr(args.filter).toLowerCase();
          const labelFilter = argStr(args.label).toLowerCase();
          const includeArchived = args.include_archived === true;
          const chats = visibleChats(this.deps.chats(), includeArchived)
            .filter((c) => !agentFilter || c.agent_id === agentFilter)
            .filter((c) => !labelFilter || (c.labels ?? []).some((l) => l.toLowerCase() === labelFilter))
            .filter((c) => {
              if (!textFilter) return true;
              const hay = [c.conversation_id, c.agent_id, c.agent_name, c.title, c.purpose, c.cwd, ...(c.labels ?? [])].filter(Boolean).join(" ").toLowerCase();
              return hay.includes(textFilter);
            })
            .map((c) => ({
              conversation_id: c.conversation_id,
              agent_id: c.agent_id,
              agent_name: c.agent_name,
              title: c.title,
              cwd: c.cwd,
              labels: c.labels,
              pinned: c.pinned,
              archived: c.status === "archived",
              last_active: c.last_active,
              purpose: c.purpose,
              home: c.home ?? null,
              home_name: c.home_name ?? null,
              reachable: c.reachable ?? true,
            }));
          return textResult(JSON.stringify({ chats }, null, 2));
        } catch (err) {
          return errorResult(err);
        }
      },
    );

    server.registerTool(
      "chat_read",
      {
        description: "Read rows from a visible local chat transcript by row number. Pass full: true for uncapped tool input/output from storage.",
        inputSchema: schema({
          type: "object",
          properties: {
            conversation_id: { type: "string", description: "The chat's conversation_id." },
            agent_id: { type: "string", description: "Optional agent_id (required when multiple agents share a conversation_id such as 'default')." },
            from: { type: "integer", description: "First row number to read (default 0)." },
            to: { type: "integer", description: "Last row number to read, inclusive." },
            full: { type: "boolean", description: "Read uncapped tool input/output from SQLite storage." },
            char_offset: { type: "integer", description: "Character offset when continuing a truncated row." },
          },
          required: ["conversation_id"],
          additionalProperties: false,
        }),
        annotations: readOnly,
      },
      async (args) => {
        try {
          const conversationId = argStr(args.conversation_id);
          if (!conversationId) throw new Error("chat_read needs conversation_id");
          const agentIdArg = argStr(args.agent_id);
          const chat = this.resolveVisibleChat(conversationId, agentIdArg, true);
          if (isRemoteChat(chat, this.deps.chatSource)) {
            throw new Error(`chat "${conversationId}" lives on ${remoteLabel(chat)} and is not stored locally on this Mac`);
          }
          const agentId = chat.agent_id;
          if (!agentId) throw new Error(`chat "${conversationId}" belongs to no agent`);
          const from = argOptInt(args.from) ?? 0;
          const to = argOptInt(args.to);
          const full = args.full === true;
          const charOffset = argOptInt(args.char_offset);
          const rows = await this.rowsOf(conversationId, agentId, full);
          const text = readRows(rows, from, to, {
            full,
            ...(charOffset !== undefined ? { charOffset } : {}),
            ...(this.deps.chatImagesDir ? { chatImagesDir: this.deps.chatImagesDir } : {}),
          });
          return textResult(text);
        } catch (err) {
          return errorResult(err);
        }
      },
    );

    server.registerTool(
      "chat_search",
      {
        description:
          "Search visible local chat transcripts by words/quoted phrases and/or filters (role, has_images, has_files, after, before). Searches one chat when conversation_id is given, or all visible local chats newest-first.",
        inputSchema: schema({
          type: "object",
          properties: {
            query: { type: "string", description: 'Search words or "quoted phrases" (all terms must match).' },
            conversation_id: { type: "string", description: "Optional chat conversation_id to search within." },
            agent_id: { type: "string", description: "Optional agent_id to scope the search." },
            role: { type: "string", enum: ["user", "assistant", "tool", "event"], description: "Filter by row role." },
            has_images: { type: "boolean", description: "Filter rows with or without images." },
            has_files: { type: "boolean", description: "Filter rows with or without attached files." },
            after: { type: "string", description: "ISO date or timestamp lower bound." },
            before: { type: "string", description: "ISO date or timestamp upper bound." },
            include_archived: { type: "boolean", description: "Include archived chats when searching across chats (default true)." },
            limit: { type: "integer", description: "Max hits to return (1–50, default 10)." },
            offset: { type: "integer", description: "Pagination offset (default 0)." },
          },
          additionalProperties: false,
        }),
        annotations: readOnly,
      },
      async (args) => {
        try {
          const query = typeof args.query === "string" ? args.query : "";
          const conversationId = argStr(args.conversation_id);
          const agentIdArg = argStr(args.agent_id);
          const includeArchived = args.include_archived !== false;
          const opts: SearchOptions = {
            query,
            role: parseRole(args.role),
            ...(typeof args.has_images === "boolean" ? { hasImages: args.has_images } : {}),
            ...(typeof args.has_files === "boolean" ? { hasFiles: args.has_files } : {}),
            afterMs: parseBound(args.after, "after"),
            beforeMs: parseBound(args.before, "before"),
            limit: clampLimit(args.limit),
            offset: clampOffset(args.offset),
            ...(this.deps.chatImagesDir ? { chatImagesDir: this.deps.chatImagesDir } : {}),
          };
          const label = query.trim();
          const terms = parseQueryTerms(label);
          if (!terms.length && !hasActiveFilters(opts)) {
            throw new Error("chat_search needs query words or a filter");
          }

          if (conversationId) {
            const chat = this.resolveVisibleChat(conversationId, agentIdArg, true);
            if (isRemoteChat(chat, this.deps.chatSource)) {
              throw new Error(`chat "${conversationId}" lives on ${remoteLabel(chat)} and is not stored locally on this Mac`);
            }
            const agentId = chat.agent_id;
            if (!agentId) throw new Error(`chat "${conversationId}" belongs to no agent`);
            const rows = await this.rowsOf(conversationId, agentId, false);
            const found = formatSearchResult(matchRows(rows, terms, opts), label, opts);
            return textResult(found.text);
          }

          const candidates = visibleChats(this.deps.chats(), includeArchived)
            .filter((c) => !agentIdArg || c.agent_id === agentIdArg)
            .filter((c) => !isRemoteChat(c, this.deps.chatSource))
            .sort((a, b) => (b.last_active ?? "").localeCompare(a.last_active ?? ""));
          const allMatches: MatchedRow[] = [];
          let searchedChats = 0;
          for (const candidate of candidates) {
            const cId = candidate.conversation_id;
            const aId = candidate.agent_id;
            if (!cId || !aId) continue;
            const chatLastMs = candidate.last_active ? Date.parse(candidate.last_active) : Number.NaN;
            const validLastMs = Number.isNaN(chatLastMs) ? null : chatLastMs;
            if (opts.afterMs !== null && opts.afterMs !== undefined && validLastMs !== null && validLastMs < opts.afterMs) continue;
            searchedChats++;
            const rows = await this.rowsOf(cId, aId, false);
            allMatches.push(
              ...matchRows(rows, terms, opts, {
                conversationId: cId,
                chatTitle: candidate.title ?? null,
                archived: candidate.status === "archived",
                fallbackTime: validLastMs ?? 0,
              }),
            );
          }
          allMatches.sort((a, b) => b.sortTime - a.sortTime || b.row - a.row);
          const found = formatSearchResult(allMatches, label, opts, { searchedChats });
          return textResult(found.text);
        } catch (err) {
          return errorResult(err);
        }
      },
    );

    server.registerTool(
      "memory_list",
      {
        description: "List non-binary files in shared/ memory and optionally a local agent's memory repository.",
        inputSchema: schema({
          type: "object",
          properties: {
            agent_id: { type: "string", description: "Optional local agent_id whose memory files to include." },
            include_shared: { type: "boolean", description: "Include shared/ memory files (default true)." },
          },
          additionalProperties: false,
        }),
        annotations: readOnly,
      },
      (args) => {
        try {
          const agentId = argStr(args.agent_id);
          const includeShared = args.include_shared !== false;
          const files: MemoryEntry[] = [];
          if (includeShared) {
            files.push(...listFilesUnder(sharedMemoryDir(this.deps.backendDir), "shared/"));
          }
          if (agentId) {
            if (!isAgentId(agentId)) throw new Error("invalid agent_id");
            files.push(...listFilesUnder(memoryRoot(agentId, this.deps.backendDir), `${agentId}/`));
          }
          return textResult(JSON.stringify({ files }, null, 2));
        } catch (err) {
          return errorResult(err);
        }
      },
    );

    server.registerTool(
      "memory_read",
      {
        description: "Read a text file from shared/ memory or a local agent's memory repository, with optional 1-based line offset and limit pagination.",
        inputSchema: schema({
          type: "object",
          properties: {
            path: {
              type: "string",
              description: 'Path such as "shared/preferences.md" or "<agent_id>/system/notes.md" (or relative when agent_id is passed).',
            },
            agent_id: { type: "string", description: "Optional local agent_id when reading an agent memory file." },
            offset: { type: "integer", description: "1-based starting line number." },
            limit: { type: "integer", description: "Maximum number of lines to return." },
          },
          required: ["path"],
          additionalProperties: false,
        }),
        annotations: readOnly,
      },
      (args) => {
        try {
          const target = resolveMemoryTarget(this.deps.backendDir, argStr(args.path), argStr(args.agent_id));
          const file = containedFile(target.root, target.rel);
          if (!file) throw new Error(`memory file not found: ${target.displayPath}`);
          if (file.bytes > MAX_MEMORY_BYTES) throw new Error(`memory file is too large (${file.bytes} bytes; limit is ${MAX_MEMORY_BYTES})`);
          if (isBinaryFile(file.path)) throw new Error(`memory file is binary and cannot be read as text: ${target.displayPath}`);
          const content = readFileSync(file.path, "utf8");
          const offset = argOptInt(args.offset);
          const limit = argOptInt(args.limit);
          return textResult(sliceLines(content, target.displayPath, offset, limit));
        } catch (err) {
          return errorResult(err);
        }
      },
    );

    server.registerTool(
      "memory_search",
      {
        description: "Search shared/ memory and one or all local agents' memory repositories using keyword and exact-phrase ranking.",
        inputSchema: schema({
          type: "object",
          properties: {
            query: { type: "string", description: "Search query text." },
            agent_id: { type: "string", description: "Optional local agent_id to limit agent memory search." },
            path_prefix: { type: "string", description: "Optional path prefix filter (e.g. 'shared/' or '<agent_id>/system')." },
            max_hits: { type: "integer", description: "Maximum number of files to return (1–50, default 20)." },
          },
          required: ["query"],
          additionalProperties: false,
        }),
        annotations: readOnly,
      },
      async (args) => {
        try {
          const query = argStr(args.query);
          if (!query) throw new Error("memory_search needs query");
          const agentId = argStr(args.agent_id);
          const pathPrefix = argStr(args.path_prefix).replace(/\/+$/, "") || null;
          const maxHits = clampInt(args.max_hits, 1, MAX_MEMORY_HITS, DEFAULT_MEMORY_HITS);
          const roots: SearchRoot[] = [{ root: sharedMemoryDir(this.deps.backendDir), prefix: "shared/" }];
          if (agentId) {
            if (!isAgentId(agentId)) throw new Error("invalid agent_id");
            roots.push({ root: memoryRoot(agentId, this.deps.backendDir), prefix: `${agentId}/` });
          } else {
            const agents = await this.deps.agents();
            for (const a of agents) {
              if (!isAgentId(a.id)) continue;
              const root = memoryRoot(a.id, this.deps.backendDir);
              if (existsSync(root)) roots.push({ root, prefix: `${a.id}/` });
            }
          }
          return textResult(searchMemory(roots, query, pathPrefix, maxHits));
        } catch (err) {
          return errorResult(err);
        }
      },
    );

    return server;
  }
}
