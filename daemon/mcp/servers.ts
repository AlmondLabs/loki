import { createHash } from "node:crypto";
import {
  Client,
  InsufficientScopeError,
  SdkHttpError,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  type CallToolResult,
  type Tool,
  type Transport,
} from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { sameServer, type ServerConfig } from "./config.ts";
import type { McpAuthProvider } from "./oauth.ts";
import { Listeners } from "../../core/listeners.ts";
import { messageOf } from "../../core/errors.ts";
import type { Report } from "../report.ts";
import { killTree } from "../tree-kill.ts";

export interface McpTool {
  key: string;
  server: string;
  name: string;
  title: string | null;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  destructive: boolean;
}

export type ServerState = "starting" | "connected" | "down" | "signin";
export interface ServerStatus {
  name: string;
  kind: ServerConfig["kind"];
  state: ServerState;
  error: string | null;
  tools: number;
  purpose: string | null;
}

export type Connector = (config: ServerConfig, client: Client, stderr: (text: string) => void, auth?: McpAuthProvider) => Promise<void>;

/** Provider tool names are at most 64 characters of letters, digits, `_` and `-`. */
export function toolKey(server: string, tool: string): string {
  const safe = tool.replace(/[^A-Za-z0-9_-]+/g, "_");
  const key = `mcp__${server}__${safe}`;
  if (key.length <= 64 && safe === tool) return key;
  const hash = createHash("sha256").update(`${server}\u0000${tool}`).digest("hex").slice(0, 6);
  return `${key.slice(0, 57)}_${hash}`;
}

export const backoffMs = (failures: number): number => Math.min(60_000, 1000 * 2 ** Math.max(0, failures - 1));

const STDERR_KEEP = 2000;

const isHttpStatus = (error: unknown, status: number): boolean => error instanceof SdkHttpError && error.status === status;

const isSessionExpired = (error: unknown, client: Client): boolean =>
  isHttpStatus(error, 404) && client.transport instanceof StreamableHTTPClientTransport && Boolean(client.transport.sessionId);

export const connectServer: Connector = async (config, client, stderr, auth) => {
  let transport: Transport;
  if (config.kind === "local") {
    // Outside (MCP): the SDK's stdio transport replaces the environment with the given env, and a server started with
    // only its token in its environment could not find its own runtime, so the env adds to the SDK's safe defaults.
    const stdio = new StdioClientTransport({
      command: config.command,
      args: config.args,
      env: { ...getDefaultEnvironment(), ...config.env },
      ...(config.cwd ? { cwd: config.cwd } : {}),
      stderr: "pipe",
    });
    stdio.stderr?.on("data", (chunk: Buffer) => stderr(chunk.toString("utf8")));
    transport = stdio;
  } else {
    const authProvider = auth?.transportAuth ? auth.transportAuth() : auth;
    const customFetch = auth?.trackedFetch ? auth.trackedFetch() : undefined;
    transport = new StreamableHTTPClientTransport(new URL(config.url), {
      requestInit: { headers: config.headers },
      ...(authProvider ? { authProvider } : {}),
      ...(customFetch ? { fetch: customFetch } : {}),
    });
  }
  await client.connect(transport);
};

interface Entry {
  config: ServerConfig;
  state: ServerState;
  error: string | null;
  tools: McpTool[];
  purpose: string | null;
  client: Client | null;
  stderr: string;
  failures: number;
  retry: ReturnType<typeof setTimeout> | null;
  starting: Promise<void> | null;
  generation: number;
}

export class McpServers {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Listeners();
  private readonly connect: Connector;
  private readonly resolve: (config: ServerConfig) => Promise<ServerConfig>;
  private readonly oauthFor: (config: ServerConfig) => McpAuthProvider | undefined;
  private readonly report: Report;
  private readonly version: string;
  private closed = false;
  private cachedTools: McpTool[] | null = null;
  private cachedToolsByKey: Map<string, McpTool> | null = null;
  private cachedAlwaysLoaded: Set<string> | null = null;
  private readonly reconnectingSession = new WeakMap<Client, Promise<void>>();

  private isClosed(): boolean {
    return this.closed;
  }

  constructor(
    opts: {
      connect?: Connector;
      resolve?: (config: ServerConfig) => Promise<ServerConfig>;
      oauthFor?: (config: ServerConfig) => McpAuthProvider | undefined;
      report?: Report;
      version?: string;
    } = {},
  ) {
    this.connect = opts.connect ?? connectServer;
    this.resolve = opts.resolve ?? ((c) => Promise.resolve(c));
    this.oauthFor = opts.oauthFor ?? (() => undefined);
    this.report = opts.report ?? (() => {});
    this.version = opts.version ?? "0";
  }

  onChange(listener: () => void): () => void {
    return this.listeners.add(listener);
  }

  private changed(): void {
    this.cachedTools = null;
    this.cachedToolsByKey = null;
    this.cachedAlwaysLoaded = null;
    this.listeners.emit();
  }

  configure(servers: readonly ServerConfig[]): void {
    const wanted = new Map(servers.map((s) => [s.name, s]));
    for (const [name, entry] of this.entries) {
      const next = wanted.get(name);
      if (!next) {
        void this.retire(entry).closed;
        this.entries.delete(name);
      } else {
        const reconnect = !sameServer(entry.config, next);
        entry.config = next;
        if (reconnect) void this.launch(entry);
      }
    }
    for (const config of servers) {
      if (this.entries.has(config.name)) continue;
      const entry: Entry = {
        config,
        state: "starting",
        error: null,
        tools: [],
        purpose: null,
        client: null,
        stderr: "",
        failures: 0,
        retry: null,
        starting: null,
        generation: 0,
      };
      this.entries.set(config.name, entry);
      void this.launch(entry);
    }
    this.changed();
  }

  private launch(entry: Entry): Promise<void> {
    const run = this.start(entry).finally(() => {
      if (entry.starting === run) entry.starting = null;
    });
    entry.starting = run;
    return run;
  }

  private async reconnectNow(entry: Entry, fromGeneration: number): Promise<void> {
    if (this.closed) return;
    if (entry.generation === fromGeneration) {
      await this.launch(entry);
    } else if (entry.starting) {
      await entry.starting;
    }
  }

  private retire(entry: Entry): { generation: number; closed: Promise<void> } {
    const generation = ++entry.generation;
    if (entry.retry) clearTimeout(entry.retry);
    entry.retry = null;
    const client = entry.client;
    entry.client = null;
    const transport = client?.transport;
    // Outside (Windows): closing the stdio transport ends the command it started, and an `npx` server's own Node lives on.
    if (process.platform === "win32" && transport instanceof StdioClientTransport && transport.pid !== null) killTree(transport.pid);
    return { generation, closed: client ? client.close().catch(() => {}) : Promise.resolve() };
  }

  private async start(entry: Entry): Promise<void> {
    const { generation, closed } = this.retire(entry);
    await closed;
    if (this.closed || generation !== entry.generation) return;
    if (entry.state !== "down") entry.error = null;
    entry.state = "starting";
    this.changed();
    const client = new Client(
      { name: "loki", version: this.version },
      {
        listChanged: {
          tools: {
            onChanged: (error, tools) =>
              error ? this.report(`mcp ${entry.config.name}: tools did not refresh: ${String(error)}`) : this.setTools(entry, generation, tools ?? []),
          },
        },
      },
    );
    entry.stderr = "";
    const stderr = (text: string) => {
      if (generation === entry.generation) entry.stderr = (entry.stderr + text).slice(-STDERR_KEEP);
    };
    const auth = this.oauthFor(entry.config);
    try {
      await this.connect(await this.resolve(entry.config), client, stderr, auth);
      if (generation !== entry.generation) {
        await client.close().catch(() => {});
        return;
      }
      entry.client = client;
      const listed = await client.listTools();
      if (generation !== entry.generation) return;
      const info = client.getServerVersion() as { title?: string; description?: string } | undefined;
      const instructions = client.getInstructions();
      entry.purpose = firstLine(info?.description ?? info?.title ?? instructions ?? null);
      entry.failures = 0;
      entry.state = "connected";
      this.setTools(entry, generation, listed.tools);
      client.onclose = () => {
        if (generation !== entry.generation || this.closed) return;
        entry.client = null;
        this.down(entry, generation, `the server stopped${tailOf(entry.stderr)}`);
      };
      client.onerror = (error) => {
        if (generation !== entry.generation || this.closed) return;
        if (error instanceof UnauthorizedError || (auth && isHttpStatus(error, 401))) {
          void this.handleAuthFailure(entry, generation, auth, isHttpStatus(error, 401));
          return;
        }
        if (error instanceof InsufficientScopeError && auth?.stepUp) {
          void this.handleStepUp(entry, generation, auth, error);
          return;
        }
        if (isSessionExpired(error, client)) {
          if (!this.reconnectingSession.has(client)) this.reconnectingSession.set(client, this.reconnectNow(entry, generation));
          return;
        }
        this.report(`mcp ${entry.config.name}: ${messageOf(error)}`);
      };
    } catch (error) {
      if (generation !== entry.generation) return;
      await client.close().catch(() => {});
      entry.client = null;
      if (error instanceof UnauthorizedError) return this.needsSignIn(entry);
      if (error instanceof InsufficientScopeError && auth?.stepUp) {
        try {
          const res = await auth.stepUp(error);
          if (generation !== entry.generation || this.isClosed()) return;
          if (res === "AUTHORIZED") {
            void this.launch(entry);
            return;
          }
          return this.needsSignIn(entry);
        } catch (stepError) {
          if (generation !== entry.generation || this.isClosed()) return;
          if (stepError instanceof UnauthorizedError) return this.needsSignIn(entry);
          this.down(entry, generation, messageOf(stepError));
          return;
        }
      }
      if (auth && isHttpStatus(error, 401)) {
        try {
          const res = await auth.forceSignIn?.();
          if (generation !== entry.generation || this.isClosed()) return;
          if (res === "AUTHORIZED") {
            void this.launch(entry);
            return;
          }
          return this.needsSignIn(entry);
        } catch (authError) {
          if (generation !== entry.generation || this.isClosed()) return;
          if (authError instanceof UnauthorizedError) return this.needsSignIn(entry);
          this.down(entry, generation, messageOf(authError));
          return;
        }
      }
      this.down(entry, generation, `${messageOf(error)}${tailOf(entry.stderr)}`);
    }
  }

  private async handleAuthFailure(entry: Entry, fromGeneration: number, auth: McpAuthProvider | undefined, forceSignIn: boolean): Promise<void> {
    if (entry.generation !== fromGeneration || this.closed) return;
    const { generation, closed } = this.retire(entry);
    await closed;
    if (this.isClosed() || entry.generation !== generation) return;
    if (forceSignIn && auth?.forceSignIn) {
      try {
        const res = await auth.forceSignIn();
        if (this.isClosed() || entry.generation !== generation) return;
        if (res === "AUTHORIZED") {
          void this.launch(entry);
          return;
        }
      } catch (error) {
        if (this.isClosed() || entry.generation !== generation) return;
        if (!(error instanceof UnauthorizedError)) {
          this.down(entry, generation, messageOf(error));
          return;
        }
      }
    }
    this.needsSignIn(entry);
  }

  private async handleStepUp(entry: Entry, fromGeneration: number, auth: McpAuthProvider, error: InsufficientScopeError): Promise<void> {
    if (entry.generation !== fromGeneration || this.closed) return;
    const { generation, closed } = this.retire(entry);
    await closed;
    if (this.isClosed() || entry.generation !== generation) return;
    if (auth.stepUp) {
      try {
        const res = await auth.stepUp(error);
        if (this.isClosed() || entry.generation !== generation) return;
        if (res === "AUTHORIZED") {
          void this.launch(entry);
          return;
        }
      } catch (stepError) {
        if (this.isClosed() || entry.generation !== generation) return;
        if (!(stepError instanceof UnauthorizedError)) {
          this.down(entry, generation, messageOf(stepError));
          return;
        }
      }
    }
    this.needsSignIn(entry);
  }

  private needsSignIn(entry: Entry): void {
    if (entry.state !== "signin") this.report(`mcp ${entry.config.name}: needs a sign-in (Preferences › MCP servers)`, "warning");
    entry.state = "signin";
    entry.error = "needs a sign-in: Preferences › MCP servers";
    entry.tools = [];
    this.changed();
  }

  private down(entry: Entry, generation: number, error: string): void {
    if (error !== entry.error) this.report(`mcp ${entry.config.name}: ${error}`);
    entry.state = "down";
    entry.error = error;
    entry.tools = [];
    entry.failures++;
    this.changed();
    const wait = backoffMs(entry.failures);
    entry.retry = setTimeout(() => {
      if (generation === entry.generation && !this.closed) void this.launch(entry);
    }, wait);
    entry.retry.unref();
  }

  private setTools(entry: Entry, generation: number, tools: readonly Tool[]): void {
    if (generation !== entry.generation) return;
    entry.tools = tools.map((t) => ({
      key: toolKey(entry.config.name, t.name),
      server: entry.config.name,
      name: t.name,
      title: t.title ?? t.annotations?.title ?? null,
      description: (t.description ?? "").trim(),
      inputSchema: t.inputSchema,
      readOnly: t.annotations?.readOnlyHint === true,
      destructive: t.annotations?.destructiveHint === true,
    }));
    this.changed();
  }

  restart(name: string): boolean {
    const entry = this.entries.get(name);
    if (!entry) return false;
    entry.failures = 0;
    void this.launch(entry);
    return true;
  }

  configs(): ServerConfig[] {
    return [...this.entries.values()].map((e) => e.config);
  }

  tools(): McpTool[] {
    if (!this.cachedTools) {
      const list: McpTool[] = [];
      for (const e of this.entries.values()) if (e.state === "connected") list.push(...e.tools);
      this.cachedTools = list;
    }
    return this.cachedTools;
  }

  tool(key: string): McpTool | undefined {
    if (!this.cachedToolsByKey) {
      const map = new Map<string, McpTool>();
      for (const t of this.tools()) map.set(t.key, t);
      this.cachedToolsByKey = map;
    }
    return this.cachedToolsByKey.get(key);
  }

  alwaysLoaded(): Set<string> {
    if (!this.cachedAlwaysLoaded) {
      const out = new Set<string>();
      for (const e of this.entries.values()) {
        const always = new Set(e.config.alwaysLoad);
        for (const t of e.tools) if (always.has(t.name)) out.add(t.key);
      }
      this.cachedAlwaysLoaded = out;
    }
    return this.cachedAlwaysLoaded;
  }

  status(): ServerStatus[] {
    return [...this.entries.values()].map((e) => ({
      name: e.config.name,
      kind: e.config.kind,
      state: e.state,
      error: e.error,
      tools: e.tools.length,
      purpose: e.purpose,
    }));
  }

  async call(key: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult> {
    const tool = this.tool(key);
    if (!tool) throw new Error(`${key} is not available: its server is down or no longer has it`);
    const entry = this.entries.get(tool.server);
    const client = entry?.client;
    if (!entry || !client) throw new Error(`the ${tool.server} MCP server is not connected`);
    const generation = entry.generation;
    const callOptions = { ...(signal ? { signal } : {}), timeout: 10 * 60_000, resetTimeoutOnProgress: true };
    try {
      // Outside (MCP): the SDK cuts a call off after a minute by default, too soon for a long tool (a build, a crawl).
      return await client.callTool({ name: tool.name, arguments: args }, callOptions);
    } catch (error) {
      const pendingReconnect = this.reconnectingSession.get(client);
      if (entry.config.kind === "remote" && !this.closed) {
        if (isSessionExpired(error, client) || pendingReconnect) {
          await (pendingReconnect ?? this.reconnectNow(entry, generation));
          if (!this.isClosed() && entry.client && entry.state === "connected") {
            return await entry.client.callTool({ name: tool.name, arguments: args }, callOptions);
          }
        } else if (generation === entry.generation) {
          const auth = this.oauthFor(entry.config);
          if (error instanceof InsufficientScopeError && auth?.stepUp) {
            await this.handleStepUp(entry, generation, auth, error);
          } else if (error instanceof UnauthorizedError || (auth && isHttpStatus(error, 401))) {
            await this.handleAuthFailure(entry, generation, auth, isHttpStatus(error, 401));
          }
        }
      }
      throw error;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.entries.values()].map((e) => this.retire(e).closed));
  }
}

const firstLine = (text: string | null): string | null => {
  const line = text?.trim().split("\n")[0]?.trim();
  return line ? (line.length > 100 ? `${line.slice(0, 97)}…` : line) : null;
};
const tailOf = (stderr: string): string => {
  const tail = stderr.trim();
  return tail ? `: ${tail.split("\n").slice(-3).join(" ").slice(-300)}` : "";
};
