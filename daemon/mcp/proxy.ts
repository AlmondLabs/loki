import type * as acp from "@agentclientprotocol/sdk";
import { createMcpHandler, fromJsonSchema, McpServer, type CallToolResult as ServedResult } from "@modelcontextprotocol/server";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { messageOf } from "../../core/errors.ts";
import type { McpServers } from "./servers.ts";

const MAX_BODY_BYTES = 4 * 1024 * 1024;

export class LoopbackMcpHttp<T> {
  private readonly opts: { resolve: (token: string) => T | undefined; server: (target: T) => McpServer; noPortError: string };
  private http: HttpServer | null = null;
  private urlValue: string | null = null;
  private starting: Promise<string> | null = null;

  constructor(opts: { resolve: (token: string) => T | undefined; server: (target: T) => McpServer; noPortError: string }) {
    this.opts = opts;
  }

  url(): string | null {
    return this.urlValue;
  }

  start(): Promise<string> {
    if (this.urlValue) return Promise.resolve(this.urlValue);
    if (this.starting) return this.starting;
    this.starting = (async () => {
      // Outside (Node): an unhandled rejection ends the daemon, so a request that fails fails alone.
      const http = createServer((req, res) => {
        this.serve(req, res).catch(() => {
          if (res.headersSent) res.destroy();
          else res.writeHead(500).end();
        });
      });
      await new Promise<void>((resolve, reject) => {
        http.once("error", reject);
        http.listen(0, "127.0.0.1", () => resolve());
      });
      this.http = http;
      const address = http.address();
      if (!address || typeof address === "string") throw new Error(this.opts.noPortError);
      this.urlValue = `http://127.0.0.1:${address.port}/mcp`;
      return this.urlValue;
    })().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  async stop(): Promise<void> {
    const http = this.http;
    this.http = null;
    this.urlValue = null;
    this.starting = null;
    if (http) await new Promise<void>((resolve) => http.close(() => resolve()));
  }

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const target = token ? this.opts.resolve(token) : undefined;
    if (!target) {
      res.writeHead(401).end();
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      total += buf.byteLength;
      if (total > MAX_BODY_BYTES) {
        res.writeHead(413, { connection: "close" }).end();
        return;
      }
      chunks.push(buf);
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) if (typeof value === "string") headers.set(name, value);
    const method = req.method ?? "GET";
    const request = new Request(`http://127.0.0.1${req.url ?? "/"}`, {
      method,
      headers,
      ...(method === "GET" || method === "HEAD" ? {} : { body: Buffer.concat(chunks) }),
    });
    const handler = createMcpHandler(() => this.opts.server(target), { responseMode: "json" });
    try {
      const response = await handler.fetch(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } finally {
      await handler.close();
    }
  }
}

export class McpProxy {
  private readonly servers: McpServers;
  private readonly version: string;
  private readonly tokensByServer = new Map<string, string>();
  private readonly serversByToken = new Map<string, string>();
  private readonly http: LoopbackMcpHttp<string>;

  constructor(opts: { servers: McpServers; version: string }) {
    this.servers = opts.servers;
    this.version = opts.version;
    this.http = new LoopbackMcpHttp({
      resolve: (token) => this.serversByToken.get(token),
      server: (name) => this.server(name),
      noPortError: "MCP proxy endpoint has no port",
    });
  }

  async serverFor(name: string): Promise<acp.McpServer> {
    const url = await this.http.start();
    let token = this.tokensByServer.get(name);
    if (!token) {
      token = randomUUID();
      this.tokensByServer.set(name, token);
      this.serversByToken.set(token, name);
    }
    return { type: "http", name, url, headers: [{ name: "authorization", value: `Bearer ${token}` }] };
  }

  forget(name: string): void {
    const token = this.tokensByServer.get(name);
    this.tokensByServer.delete(name);
    if (token) this.serversByToken.delete(token);
  }

  async stop(): Promise<void> {
    this.tokensByServer.clear();
    this.serversByToken.clear();
    await this.http.stop();
  }

  private server(name: string): McpServer {
    const server = new McpServer({ name, version: this.version });
    for (const tool of this.servers.tools().filter((t) => t.server === name)) {
      server.registerTool(
        tool.name,
        {
          ...(tool.title ? { title: tool.title } : {}),
          description: tool.description || tool.name,
          inputSchema: fromJsonSchema<Record<string, unknown>>(tool.inputSchema),
          annotations: { readOnlyHint: tool.readOnly, destructiveHint: tool.destructive },
        },
        async (args, ctx): Promise<ServedResult> => {
          try {
            return await this.servers.call(tool.key, args, ctx.mcpReq.signal);
          } catch (e) {
            return { content: [{ type: "text", text: messageOf(e) }], isError: true };
          }
        },
      );
    }
    return server;
  }
}
