import { defineExtension, defineTool, type Extension, type Registry, type ToolRegistration } from "@earendil-works/pi-durable";
import { existsSync, mkdirSync, readFileSync, unwatchFile, watchFile, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { McpServerView, McpView } from "../../core/frame-types.ts";
import { AgentInfoDoc } from "../kernel/index.ts";
import { auth, type FetchLike } from "@modelcontextprotocol/client";
import type { ChatTool } from "../chat-tools.ts";
import { editServer, keychainRef, readConfig, withSecrets, type ServerConfig, type ServerEdit } from "./config.ts";
import { OauthStore, ServerOauth, callbackUrl, oauthKey } from "./oauth.ts";
import { toolResultsDir } from "../tool-results.ts";
import { mapScriptResult } from "./results.ts";
import { McpServers, type McpTool } from "./servers.ts";
import { coalesce } from "../../core/timers.ts";
import { messageOf } from "../../core/errors.ts";
import type { ScriptNamespace } from "../scripts.ts";

const PENDING_SIGN_IN_MS = 15 * 60_000;
const MAX_PENDING_PER_SERVER = 4;
const MCP_SCRIPT_MAX_BYTES = 16 * 1024 * 1024;
const MCP_SCRIPT_MAX_LINES = 500_000;
const MCP_CANONICAL_RE = /^mcp__(.+?)__(.+)$/;

export const mcpServerOfTool = (toolName: string): string | undefined => MCP_CANONICAL_RE.exec(toolName)?.[1];

export interface Secrets {
  get(account: string): Promise<string | null>;
  set(account: string, value: string): Promise<void>;
  delete?(account: string): Promise<void>;
}

export const usesOauth = (c: ServerConfig): boolean => c.kind === "remote" && !Object.keys(c.headers).some((h) => h.toLowerCase() === "authorization");

const tokenCache = new WeakMap<McpTool, number>();

export const toolTokens = (t: McpTool): number => {
  let tokens = tokenCache.get(t);
  if (tokens === undefined) {
    tokens = Math.ceil(JSON.stringify({ name: t.key, description: t.description, parameters: t.inputSchema }).length / 4);
    tokenCache.set(t, tokens);
  }
  return tokens;
};

export class McpTools {
  readonly servers: McpServers;
  private readonly registry: Registry;
  private readonly configPath: string;
  private readonly lokiDir: string;
  private readonly report: (message: string) => void;
  private problems: string[] = [];
  private readonly installing = coalesce(() => this.install(), 0, { unref: true });
  private watching = false;
  private readonly secrets: Secrets | null;
  private readonly offPath: string;
  private off: Record<string, string[]>;
  private readonly oauthStore: OauthStore;
  private readonly providers = new Map<string, ServerOauth>();
  private readonly signInUrls = new Map<string, string>();
  private readonly pendingStates = new Map<string, { server: string; verifier: string | null; startedAt: number }>();
  private readonly signedIn = new Set<string>();
  private readonly redirect: string;
  private readonly now: () => number;
  private readonly oauthFetch: FetchLike | undefined;

  constructor(opts: {
    registry: Registry;
    configPath: string;
    lokiDir: string;
    report?: (message: string) => void;
    servers?: McpServers;
    version?: string;
    secrets?: Secrets;
    redirect?: string;
    now?: () => number;
    fetch?: FetchLike;
  }) {
    this.registry = opts.registry;
    this.configPath = opts.configPath;
    this.lokiDir = opts.lokiDir;
    this.report = opts.report ?? (() => {});
    this.secrets = opts.secrets ?? null;
    this.offPath = join(opts.lokiDir, "state", "mcp-agents.json");
    this.off = readOff(this.offPath);
    this.oauthStore = new OauthStore(this.secrets);
    this.redirect = opts.redirect ?? callbackUrl();
    this.now = opts.now ?? (() => Date.now());
    this.oauthFetch = opts.fetch;
    const secrets = this.secrets;
    this.servers =
      opts.servers ??
      new McpServers({
        report: this.report,
        ...(opts.version ? { version: opts.version } : {}),
        resolve: (c) => withSecrets(c, (name) => (secrets ? secrets.get(`mcp.${name}`) : Promise.resolve(null))),
        oauthFor: (c) => this.oauthFor(c),
      });
    this.servers.onChange(() => {
      this.installing.schedule();
    });
    this.install();
  }

  start(): void {
    this.reload();
    if (this.watching) return;
    this.watching = true;
    watchFile(this.configPath, { interval: 2000, persistent: false }, () => this.reload());
  }

  reload(): void {
    const config = readConfig(this.configPath);
    this.problems = config.problems;
    for (const p of config.problems) this.report(`mcp: ${p}`);
    this.servers.configure(config.servers);
  }

  async close(): Promise<void> {
    if (this.watching) unwatchFile(this.configPath);
    this.watching = false;
    this.installing.cancel();
    await this.servers.close();
  }

  annotations(name: string): { readOnly?: boolean; destructive?: boolean } | undefined {
    if (!name.startsWith("mcp__")) return undefined;
    const tool = this.servers.tool(name);
    return tool ? { readOnly: tool.readOnly, destructive: tool.destructive } : undefined;
  }

  offFor(agentId: string | null | undefined): Set<string> {
    return new Set(agentId ? (this.off[agentId] ?? []) : []);
  }

  isEnabledFor(agentId: string | null | undefined, toolName: string): boolean {
    const server = mcpServerOfTool(toolName);
    if (!server) return true;
    return !this.offFor(agentId).has(server);
  }

  /**
   * Stable per-server namespaces derived from `mcp.json` configuration (not live connection state or tool lists),
   * so reconnecting or reloading a server never mutates the chat's prompt prefix.
   */
  scriptNamespaces(agentId?: string | null): ScriptNamespace[] {
    const off = this.offFor(agentId);
    return this.servers
      .configs()
      .filter((c) => !off.has(c.name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((c) => ({
        name: `mcp_${c.name}`,
        prefix: `mcp__${c.name}__`,
        description: `MCP server "${c.entry}". Discover its tools with searchTools("${c.entry}") or describeTool().`,
      }));
  }

  /** Dynamic note for `searchTools` or error output describing enabled servers that are not currently connected. */
  unavailableNote(agentId?: string | null): string | null {
    const off = this.offFor(agentId);
    const unavailable = this.servers
      .status()
      .filter((s) => !off.has(s.name) && s.state !== "connected")
      .map((s) =>
        s.state === "signin"
          ? `${s.name} (needs sign-in in Preferences › MCP servers)`
          : s.state === "down"
            ? `${s.name} (down: ${s.error ?? "not connected"})`
            : `${s.name} (starting)`,
      );
    return unavailable.length ? `Unavailable MCP servers: ${unavailable.join(", ")}.` : null;
  }

  chatTools(): ChatTool[] {
    return this.servers.tools().map((t) => ({
      name: t.key,
      description: `[${t.server}] ${t.title && !t.description.startsWith(t.title) ? `${t.title}: ` : ""}${t.description || t.name}`,
      parameters: t.inputSchema,
      kind: t.readOnly ? "read" : "command",
      destructive: t.destructive,
      callers: ["tools"],
      forAgent: (agentId) => !this.offFor(agentId).has(t.server),
      ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}),
      run: async (args, call, context) => {
        const agentId = (await call.read.snapshot(AgentInfoDoc, context))?.id;
        if (this.offFor(agentId).has(t.server)) throw new Error(`MCP server "${t.server}" is turned off for this agent.`);
        const [spillDir, result] = await Promise.all([
          toolResultsDir(this.lokiDir, call.read, call.conversationId, context),
          this.servers.call(t.key, args, call.signal),
        ]);
        const mapped = mapScriptResult(result, { spillDir, name: t.key, hasOutputSchema: t.outputSchema !== undefined });
        if (mapped.isError) {
          const text = mapped.output.map((p) => p.text).join("\n") || `${t.key} failed`;
          throw new Error(text);
        }
        return {
          ...(mapped.output.length ? { output: mapped.output } : {}),
          ...(mapped.structuredOutput !== undefined ? { structuredOutput: mapped.structuredOutput } : {}),
        };
      },
    }));
  }

  install(): void {
    this.registry.install(this.extension());
  }

  private extension(): Extension {
    return defineExtension({
      name: "loki.mcp",
      tools: this.servers.tools().map((t) => this.serverTool(t)),
    });
  }

  private serverTool(t: McpTool): ToolRegistration {
    return defineTool({
      name: t.key,
      callers: ["tools"],
      description: `[${t.server}] ${t.title && !t.description.startsWith(t.title) ? `${t.title}: ` : ""}${t.description || t.name}`,
      parameters: t.inputSchema as never,
      ...(t.outputSchema ? { structuredOutputSchema: t.outputSchema } : {}),
      outputLimits: { maxBytes: MCP_SCRIPT_MAX_BYTES, maxLines: MCP_SCRIPT_MAX_LINES },
      execute: async (args, api, context) => {
        const agentId = (await api.snapshot(AgentInfoDoc, context))?.id;
        if (this.offFor(agentId).has(t.server)) {
          return { output: [{ type: "text" as const, text: `MCP server "${t.server}" is turned off for this agent.` }], isError: true };
        }
        const input: unknown = args;
        const [spillDir, result] = await Promise.all([
          toolResultsDir(this.lokiDir, api, api.conversationId, context),
          this.servers.call(t.key, (input ?? {}) as Record<string, unknown>, context.abortSignal),
        ]);
        const mapped = mapScriptResult(result, { spillDir, name: t.key, hasOutputSchema: t.outputSchema !== undefined });
        return {
          output: mapped.output,
          ...(mapped.structuredOutput !== undefined ? { structuredOutput: mapped.structuredOutput } : {}),
          isError: mapped.isError,
        };
      },
    });
  }

  view(): McpView {
    const status = new Map(this.servers.status().map((s) => [s.name, s]));
    const tools = this.servers.tools();
    const servers: McpServerView[] = this.servers.configs().map((c) => {
      const s = status.get(c.name);
      const mine = tools
        .filter((t) => t.server === c.name)
        .map((t) => ({
          name: t.name,
          description: t.description,
          read_only: t.readOnly,
          destructive: t.destructive,
          tokens: toolTokens(t),
        }));
      return {
        name: c.name,
        entry: c.entry,
        kind: c.kind,
        state: s?.state ?? "starting",
        error: s?.error ?? null,
        purpose: s?.purpose ?? null,
        tools: mine,
        tokens: mine.reduce((n, t) => n + t.tokens, 0),
        config: c.kind === "local" ? { command: c.command, args: c.args, env: c.env, cwd: c.cwd } : { url: c.url, headers: c.headers },
        sign_in: usesOauth(c) ? { url: s?.state === "signin" ? (this.signInUrls.get(c.name) ?? null) : null, signed_in: this.signedIn.has(c.name) } : null,
        off_for: Object.entries(this.off)
          .filter(([, servers]) => servers.includes(c.name))
          .map(([agent]) => agent),
      };
    });
    return { servers, problems: this.problems, config_path: this.configPath };
  }

  setServer(entry: string, edit: ServerEdit | null, rename?: string): McpView {
    const before = this.servers.configs().filter((c) => c.kind === "remote" && usesOauth(c));
    editServer(this.configPath, entry, edit, rename ? { rename } : {});
    this.reload();
    const now = this.servers.configs();
    for (const old of before) {
      if (old.kind !== "remote" || now.some((c) => c.name === old.name && c.kind === "remote" && c.url === old.url)) continue;
      this.providers.delete(`${old.name}\u0000${old.url}`);
      this.signedIn.delete(old.name);
      this.signInUrls.delete(old.name);
      for (const [s, pending] of this.pendingStates) if (pending.server === old.name) this.pendingStates.delete(s);
      void this.oauthStore
        .delete(oauthKey(old.name, old.url))
        .catch((e: unknown) => this.report(`mcp: could not forget ${old.name}'s sign-in: ${messageOf(e)}`));
    }
    return this.view();
  }

  restart(name: string): McpView {
    this.servers.restart(name);
    return this.view();
  }

  async storeSecret(name: string, value: string): Promise<string> {
    if (!this.secrets) throw new Error("no keychain on this system; write the value into mcp.json instead");
    const safe = name.replace(/[^A-Za-z0-9_.-]+/g, "_").slice(0, 80) || "secret";
    await this.secrets.set(`mcp.${safe}`, value);
    return keychainRef(safe);
  }

  private prunePendingStates(server: string): void {
    const now = this.now();
    const sameServerStates: string[] = [];
    for (const [state, entry] of this.pendingStates) {
      if (now - entry.startedAt > PENDING_SIGN_IN_MS) {
        this.pendingStates.delete(state);
      } else if (entry.server === server) {
        sameServerStates.push(state);
      }
    }
    while (sameServerStates.length >= MAX_PENDING_PER_SERVER) {
      const oldest = sameServerStates.shift();
      if (oldest) this.pendingStates.delete(oldest);
    }
  }

  oauthFor(config: ServerConfig): ServerOauth | undefined {
    if (!usesOauth(config) || config.kind !== "remote") return undefined;
    const key = `${config.name}\u0000${config.url}`;
    let p = this.providers.get(key);
    if (!p) {
      const tracked = new ServerOauth(
        config.name,
        config.url,
        this.oauthStore,
        (server, url, state) => {
          this.signInUrls.set(server, url.href);
          this.prunePendingStates(server);
          if (state) this.pendingStates.set(state, { server, verifier: tracked.latestCodeVerifier(), startedAt: this.now() });
        },
        {
          redirect: this.redirect,
          now: this.now,
          ...(this.oauthFetch ? { fetch: this.oauthFetch } : {}),
          onTokensChanged: (signedIn) => {
            if (signedIn) this.signedIn.add(config.name);
            else this.signedIn.delete(config.name);
          },
        },
      );
      p = tracked;
      this.providers.set(key, p);
    }
    return p;
  }

  async finishAuth(params: Record<string, string>): Promise<{ ok: boolean; server: string | null; message: string }> {
    const pending = params.state ? this.pendingStates.get(params.state) : undefined;
    if (!pending)
      return {
        ok: false,
        server: null,
        message: "This sign-in is not one loki started, or it was already used. Start it again from Preferences › MCP servers.",
      };
    this.pendingStates.delete(params.state);
    const server = pending.server;
    if (this.now() - pending.startedAt > PENDING_SIGN_IN_MS)
      return { ok: false, server, message: "This sign-in took too long. Start it again from Preferences › MCP servers." };
    const config = this.servers.configs().find((c) => c.name === server);
    const named = config?.entry ?? server;
    if (params.error) return { ok: false, server, message: `${named} did not sign in: ${params.error_description || params.error}` };
    const provider = config && this.oauthFor(config);
    const code = params.code;
    if (config?.kind !== "remote" || !provider || !code) return { ok: false, server, message: `${named} sent no code to sign in with.` };
    try {
      const result = await provider.withCodeVerifier(pending.verifier, () =>
        auth(provider, {
          serverUrl: config.url,
          authorizationCode: code,
          ...(params.iss ? { iss: params.iss } : {}),
          ...(this.oauthFetch ? { fetchFn: this.oauthFetch } : {}),
        }),
      );
      if (result !== "AUTHORIZED") return { ok: false, server, message: `${named} asked to sign in again.` };
      for (const [s, entry] of this.pendingStates) if (entry.server === server) this.pendingStates.delete(s);
      this.signInUrls.delete(server);
      this.servers.restart(server);
      return { ok: true, server, message: `Signed in to ${named}. You can close this tab and go back to loki.` };
    } catch (error) {
      return { ok: false, server, message: `${named} did not sign in: ${messageOf(error)}` };
    }
  }

  async signOut(name: string): Promise<McpView> {
    const config = this.servers.configs().find((c) => c.name === name);
    await (config && this.oauthFor(config))?.signOut();
    this.signedIn.delete(name);
    this.servers.restart(name);
    return this.view();
  }

  setAgentServer(agentId: string, server: string, on: boolean): McpView {
    const next = new Set(this.off[agentId] ?? []);
    if (on) next.delete(server);
    else next.add(server);
    if (next.size) this.off[agentId] = [...next].sort();
    else {
      const { [agentId]: _was, ...others } = this.off;
      this.off = others;
    }
    mkdirSync(dirname(this.offPath), { recursive: true });
    writeFileSync(this.offPath, `${JSON.stringify({ off: this.off }, null, 2)}\n`);
    this.install();
    return this.view();
  }
}

function readOff(path: string): Record<string, string[]> {
  if (!existsSync(path)) return {};
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as { off?: unknown };
    const out: Record<string, string[]> = {};
    if (raw.off && typeof raw.off === "object")
      for (const [k, v] of Object.entries(raw.off)) if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === "string");
    return out;
  } catch {
    return {};
  }
}
