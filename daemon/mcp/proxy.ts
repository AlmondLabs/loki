import { createMcpHandler, type McpServer } from "@modelcontextprotocol/server";
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";

const MAX_BODY_BYTES = 4 * 1024 * 1024;

const isClosed = (res: ServerResponse): boolean => res.destroyed || res.writableEnded;

const isAborted = (signal: AbortSignal): boolean => signal.aborted;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rpcId(value: unknown): string | undefined {
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
}

function inspectJsonRpc(raw: Buffer): { requestIds: string[]; cancelledIds: string[] } {
  const requestIds: string[] = [];
  const cancelledIds: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    return { requestIds, cancelledIds };
  }
  const entries = Array.isArray(parsed) ? parsed : [parsed];
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.method !== "string") continue;
    const id = rpcId(entry.id);
    if (id !== undefined) requestIds.push(id);
    if (entry.method === "notifications/cancelled" && isRecord(entry.params)) {
      const targetId = rpcId(entry.params.requestId);
      if (targetId !== undefined) cancelledIds.push(targetId);
    }
  }
  return { requestIds, cancelledIds };
}

export class McpHttpRelay {
  private readonly active = new Set<AbortController>();
  private readonly inflight = new Map<string, Set<AbortController>>();

  stop(): void {
    for (const controller of this.active) controller.abort();
    this.active.clear();
    this.inflight.clear();
  }

  async serve(req: IncomingMessage, res: ServerResponse, tokenKey: string, serverFactory: () => McpServer): Promise<void> {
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
    const bodyBuf = method === "GET" || method === "HEAD" ? undefined : Buffer.concat(chunks);
    const { requestIds, cancelledIds } = bodyBuf && bodyBuf.length > 0 ? inspectJsonRpc(bodyBuf) : { requestIds: [], cancelledIds: [] };
    for (const cancelledId of cancelledIds) {
      const controllers = this.inflight.get(`${tokenKey}\0${cancelledId}`);
      if (controllers) for (const controller of controllers) controller.abort();
    }
    const abort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) abort.abort();
    };
    res.once("close", onClose);
    this.active.add(abort);
    const keys: string[] = [];
    for (const requestId of requestIds) {
      const key = `${tokenKey}\0${requestId}`;
      keys.push(key);
      let controllers = this.inflight.get(key);
      if (!controllers) {
        controllers = new Set();
        this.inflight.set(key, controllers);
      }
      controllers.add(abort);
    }
    const request = new Request(`http://127.0.0.1${req.url ?? "/"}`, {
      method,
      headers,
      signal: abort.signal,
      ...(bodyBuf ? { body: bodyBuf } : {}),
    });
    const handler = createMcpHandler(serverFactory, { responseMode: "json" });
    try {
      const response = await handler.fetch(request);
      if (isClosed(res)) return;
      if (isAborted(abort.signal)) {
        res.writeHead(202).end();
        return;
      }
      if (response.body && response.headers.get("content-type")?.includes("text/event-stream")) {
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.flushHeaders();
        const reader = response.body.getReader();
        try {
          while (!isClosed(res)) {
            const { done, value } = await reader.read();
            if (done) break;
            res.write(value);
          }
        } catch (err) {
          if (!isAborted(abort.signal)) throw err;
        } finally {
          await reader.cancel().catch(() => {});
          if (!isClosed(res)) res.end();
        }
        return;
      }
      const out = Buffer.from(await response.arrayBuffer());
      if (isClosed(res)) return;
      if (isAborted(abort.signal)) {
        res.writeHead(202).end();
        return;
      }
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(out);
    } finally {
      res.off("close", onClose);
      this.active.delete(abort);
      for (const key of keys) {
        const controllers = this.inflight.get(key);
        if (!controllers) continue;
        controllers.delete(abort);
        if (controllers.size === 0) this.inflight.delete(key);
      }
      await handler.close();
    }
  }
}

export class LoopbackMcpHttp<T> {
  private readonly opts: { resolve: (token: string) => T | undefined; server: (target: T) => McpServer; noPortError: string };
  private http: HttpServer | null = null;
  private urlValue: string | null = null;
  private starting: Promise<string> | null = null;
  private readonly relay = new McpHttpRelay();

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
    this.relay.stop();
    if (http) {
      await new Promise<void>((resolve) => {
        http.close(() => resolve());
        http.closeAllConnections();
      });
    }
  }

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const target = token ? this.opts.resolve(token) : undefined;
    if (!target || !token) {
      res.writeHead(401).end();
      return;
    }
    await this.relay.serve(req, res, token, () => this.opts.server(target));
  }
}
