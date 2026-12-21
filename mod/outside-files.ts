import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { pipeline } from "node:stream";
import type { PreparedOutsideFile } from "../core/frame-types.ts";
import { messageOf } from "../core/errors.ts";
import { OUTSIDE_FILE_MAX_BYTES } from "./http-download.ts";
import { num, readJson, rec, str, writeFileAtomic, writeJsonAtomic } from "./json-file.ts";
import { log } from "./log.ts";
import type { Authorize, Route } from "./server.ts";

export const OUTSIDE_CACHE_MAX_BYTES = 200 * 1024 * 1024;
export const OUTSIDE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const OUTSIDE_FILE_KEY = /^[a-f0-9]{32}$/;

const MAX_FILENAME_CHARS = 120;

const SCRIPTABLE_MIME_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "application/javascript",
  "text/javascript",
  "application/x-javascript",
  "text/xml",
  "application/xml",
]);

interface CachedMeta {
  key: string;
  name: string;
  file_name: string;
  mime_type: string;
  size: number;
  created_at: number;
}

function parseMeta(raw: unknown): CachedMeta | null {
  const r = rec(raw);
  const key = str(r.key);
  const name = str(r.name);
  const fileName = str(r.file_name);
  const mimeType = str(r.mime_type);
  const size = num(r.size);
  const createdAt = num(r.created_at);
  if (!OUTSIDE_FILE_KEY.test(key) || !name || !fileName || fileName.includes("/") || fileName.includes("\\") || fileName === "." || fileName === "..")
    return null;
  return { key, name, file_name: fileName, mime_type: mimeType || "application/octet-stream", size, created_at: createdAt };
}

export function safeFilename(name: string): string {
  const base = name.replaceAll("\\", "/").split("/").pop() ?? "";
  let cleaned = "";
  for (let i = 0; i < base.length; i++) {
    const code = base.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) continue;
    const ch = base[i];
    cleaned += ch === "/" || ch === "\\" || ch === ":" ? "_" : ch;
  }
  cleaned = cleaned
    .replace(/^\.+/, "")
    .replace(/\.{2,}/g, "_")
    .trim();
  if (!cleaned) return "attachment";
  if (cleaned.length <= MAX_FILENAME_CHARS) return cleaned;
  const ext = extname(cleaned);
  if (ext && ext.length < MAX_FILENAME_CHARS - 8) {
    const stem = cleaned.slice(0, MAX_FILENAME_CHARS - ext.length);
    return `${stem}${ext}`;
  }
  return cleaned.slice(0, MAX_FILENAME_CHARS);
}

export type OutsideFileFetch = () => Promise<{ data: Buffer; name: string; mimeType: string }>;

export interface OutsideFilesOptions {
  dir: string;
  now?: () => number;
  maxBytes?: number;
  maxCacheBytes?: number;
  ttlMs?: number;
}

export class OutsideFiles {
  private readonly dir: string;
  private readonly now: () => number;
  private readonly maxBytes: number;
  private readonly maxCacheBytes: number;
  private readonly ttlMs: number;
  private readonly pending = new Map<string, Promise<PreparedOutsideFile>>();

  constructor(opts: OutsideFilesOptions) {
    this.dir = opts.dir;
    this.now = opts.now ?? Date.now;
    this.maxBytes = opts.maxBytes ?? OUTSIDE_FILE_MAX_BYTES;
    this.maxCacheBytes = opts.maxCacheBytes ?? OUTSIDE_CACHE_MAX_BYTES;
    this.ttlMs = opts.ttlMs ?? OUTSIDE_CACHE_TTL_MS;
  }

  prepare(cacheId: string, fetchFile: OutsideFileFetch): Promise<PreparedOutsideFile> {
    const key = createHash("sha256").update(cacheId).digest("hex").slice(0, 32);
    const inFlight = this.pending.get(key);
    if (inFlight) return inFlight;

    const existing = this.readValid(key);
    if (existing) return Promise.resolve(existing);

    const task = this.fetchAndKeep(key, fetchFile).finally(() => {
      this.pending.delete(key);
    });
    this.pending.set(key, task);
    return task;
  }

  stageLocal(sourcePath: string, opts: { name: string; mimeType?: string; size: number; mtimeMs: number }): Promise<PreparedOutsideFile | null> {
    if (opts.size > this.maxBytes) return Promise.resolve(null);
    const cacheId = `local:${sourcePath}:${String(opts.mtimeMs)}:${String(opts.size)}`;
    return this.prepare(cacheId, async () => ({
      data: await readFile(sourcePath),
      name: opts.name,
      mimeType: opts.mimeType || "application/octet-stream",
    }));
  }

  private readValid(key: string): PreparedOutsideFile | null {
    const entryDir = join(this.dir, key);
    const meta = parseMeta(readJson(join(entryDir, "meta.json")));
    if (!meta || meta.key !== key) return null;
    if (this.now() - meta.created_at > this.ttlMs) return null;
    const filePath = join(entryDir, meta.file_name);
    if (!existsSync(filePath)) return null;
    try {
      const t = new Date(this.now());
      utimesSync(filePath, t, t);
    } catch {}
    return {
      key: meta.key,
      name: meta.name,
      mime_type: meta.mime_type,
      size: meta.size,
      local_path: filePath,
    };
  }

  private async fetchAndKeep(key: string, fetchFile: OutsideFileFetch): Promise<PreparedOutsideFile> {
    const got = await fetchFile();
    if (got.data.byteLength > this.maxBytes) {
      throw new Error(`file is larger than ${String(Math.round(this.maxBytes / (1024 * 1024)))} MB`);
    }
    const displayName = got.name.trim() || "attachment";
    const fileName = safeFilename(displayName);
    const mimeType = got.mimeType.split(";")[0].trim().toLowerCase() || "application/octet-stream";
    const entryDir = join(this.dir, key);
    const filePath = join(entryDir, fileName);
    const nowMs = this.now();
    mkdirSync(entryDir, { recursive: true });
    writeFileAtomic(filePath, got.data, { pidTemp: true });
    try {
      const t = new Date(nowMs);
      utimesSync(filePath, t, t);
    } catch {}
    const meta: CachedMeta = {
      key,
      name: displayName,
      file_name: fileName,
      mime_type: mimeType,
      size: got.data.byteLength,
      created_at: nowMs,
    };
    writeJsonAtomic(join(entryDir, "meta.json"), meta, { pidTemp: true });
    queueMicrotask(() => this.prune(key));
    return {
      key: meta.key,
      name: meta.name,
      mime_type: meta.mime_type,
      size: meta.size,
      local_path: filePath,
    };
  }

  prune(keepKey?: string): void {
    try {
      if (!existsSync(this.dir)) return;
      const now = this.now();
      const entries: Array<{ key: string; path: string; size: number; atimeMs: number; createdAt: number }> = [];
      for (const name of readdirSync(this.dir)) {
        if (!OUTSIDE_FILE_KEY.test(name)) continue;
        if (name === keepKey || this.pending.has(name)) continue;
        const entryDir = join(this.dir, name);
        const meta = parseMeta(readJson(join(entryDir, "meta.json")));
        if (!meta || now - meta.created_at > this.ttlMs) {
          rmSync(entryDir, { recursive: true, force: true });
          continue;
        }
        const filePath = join(entryDir, meta.file_name);
        try {
          const st = statSync(filePath);
          entries.push({ key: name, path: entryDir, size: st.size, atimeMs: st.mtimeMs, createdAt: meta.created_at });
        } catch {
          rmSync(entryDir, { recursive: true, force: true });
        }
      }
      let total = entries.reduce((sum, e) => sum + e.size, 0);
      if (total <= this.maxCacheBytes) return;
      entries.sort((a, b) => a.atimeMs - b.atimeMs || a.createdAt - b.createdAt || a.key.localeCompare(b.key));
      for (const e of entries) {
        if (total <= this.maxCacheBytes) break;
        rmSync(e.path, { recursive: true, force: true });
        total -= e.size;
      }
    } catch (err) {
      log.error("outside-files:prune-failed", { error: messageOf(err) });
    }
  }
}

function dispositionHeader(name: string): string {
  const ascii = safeFilename(name).replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function parseRange(header: string, total: number): { start: number; end: number } | "invalid" {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return "invalid";
  const [, rawStart, rawEnd] = m;
  if (!rawStart && !rawEnd) return "invalid";
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
    return { start: Math.max(0, total - suffix), end: total - 1 };
  }
  const start = Number(rawStart);
  const end = rawEnd ? Math.min(total - 1, Number(rawEnd)) : total - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= total) return "invalid";
  return { start, end };
}

export function outsideFileRoute(opts: { prefix: string; dir: string; authorize: Authorize; denied: 401 | 403 }): Route {
  return (req: IncomingMessage, res: ServerResponse, url: URL) => {
    if (!url.pathname.startsWith(opts.prefix)) return false;
    const key = url.pathname.slice(opts.prefix.length);
    const end = (status: number, headers: Record<string, string> = {}): true => {
      res.writeHead(status, headers).end();
      return true;
    };
    if (req.method !== "GET") return end(405);
    if (!opts.authorize(req, url).ok) return end(opts.denied);
    if (!OUTSIDE_FILE_KEY.test(key)) return end(404);
    const entryDir = join(opts.dir, key);
    const meta = parseMeta(readJson(join(entryDir, "meta.json")));
    if (!meta) return end(404);
    const file = join(entryDir, meta.file_name);
    let size: number;
    try {
      size = statSync(file).size;
    } catch {
      return end(404);
    }
    const baseMime = meta.mime_type.split(";")[0].trim().toLowerCase();
    const scriptable = SCRIPTABLE_MIME_TYPES.has(baseMime);
    const download = url.searchParams.get("download") === "1";
    const contentType = scriptable ? "application/octet-stream" : baseMime || "application/octet-stream";
    // PDFs opened directly in a standalone browser tab fail to render in Chromium/Safari when sandboxed.
    const csp = baseMime === "application/pdf" && !download ? "default-src 'none'" : "default-src 'none'; sandbox";
    const commonHeaders: Record<string, string> = {
      "content-type": contentType,
      "x-content-type-options": "nosniff",
      "content-security-policy": csp,
      "cache-control": "private, max-age=3600",
      "access-control-allow-origin": "*",
      "accept-ranges": "bytes",
      ...(scriptable || download ? { "content-disposition": dispositionHeader(meta.name) } : {}),
    };
    const rangeHeader = typeof req.headers.range === "string" ? req.headers.range : null;
    if (rangeHeader && size > 0) {
      const parsed = parseRange(rangeHeader, size);
      if (parsed === "invalid") return end(416, { "content-range": `bytes */${String(size)}` });
      res.writeHead(206, {
        ...commonHeaders,
        "content-range": `bytes ${String(parsed.start)}-${String(parsed.end)}/${String(size)}`,
        "content-length": String(parsed.end - parsed.start + 1),
      });
      pipeline(createReadStream(file, { start: parsed.start, end: parsed.end }), res, (err) => {
        if (err && err.code !== "ERR_STREAM_PREMATURE_CLOSE") log.error("outside-files:read-failed", { error: err.message });
      });
      return true;
    }
    res.writeHead(200, { ...commonHeaders, "content-length": String(size) });
    pipeline(createReadStream(file), res, (err) => {
      if (err && err.code !== "ERR_STREAM_PREMATURE_CLOSE") log.error("outside-files:read-failed", { error: err.message });
    });
    return true;
  };
}
