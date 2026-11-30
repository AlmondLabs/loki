import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, sep } from "node:path";

export interface AtomicWriteOptions {
  mode?: number;
  pidTemp?: boolean;
}

export interface JsonWriteOptions extends AtomicWriteOptions {
  pretty?: boolean;
  newline?: boolean;
}

export const HEX_TOKEN = /^[a-f0-9]{64}$/;
export const SEEN_WRITE_INTERVAL_MS = 60_000;
export const isHexToken = (v: unknown): v is string => typeof v === "string" && HEX_TOKEN.test(v);
export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
export const rec = (v: unknown): Record<string, unknown> => (isObj(v) && !Array.isArray(v) ? v : {});
export const str = (v: unknown): string => (typeof v === "string" ? v : "");
export const strOrNull = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
export const num = (v: unknown): number => (typeof v === "number" ? v : 0);
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : []);
export const strArray = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
export const strMap = (v: unknown): Record<string, string> =>
  isObj(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string")) : {};

export function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch {
    return null;
  }
}

export function readJsonList<T>(file: string, field: string | null, parse: (v: unknown) => T | null): T[] {
  const raw = readJson(file);
  const items = field ? (isObj(raw) ? raw[field] : null) : raw;
  return Array.isArray(items) ? items.map(parse).filter((x): x is T => x !== null) : [];
}

export function writeFileAtomic(file: string, data: string | Uint8Array, opts: AtomicWriteOptions = {}): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = opts.pidTemp ? `${file}.${String(process.pid)}.tmp` : `${file}.tmp`;
  writeFileSync(temp, data, opts.mode === undefined ? undefined : { mode: opts.mode });
  renameSync(temp, file);
}

export function writeJsonAtomic(file: string, value: unknown, opts: JsonWriteOptions = {}): void {
  writeFileAtomic(file, JSON.stringify(value, null, opts.pretty ? 2 : undefined) + (opts.newline ? "\n" : ""), opts);
}

export interface CachedJsonOptions<T> {
  parse: (raw: unknown) => T;
  fallback: () => T;
  clone?: (value: T) => T;
  writeOpts?: JsonWriteOptions;
}

export class CachedJsonFile<T> {
  private readonly file: string;
  private readonly opts: CachedJsonOptions<T>;
  private cached: { mtimeMs: number; size: number; value: T } | null = null;

  constructor(file: string, opts: CachedJsonOptions<T>) {
    this.file = file;
    this.opts = opts;
  }

  read(): T {
    const clone = this.opts.clone ?? ((v: T) => v);
    try {
      const st = statSync(this.file);
      if (this.cached && this.cached.mtimeMs === st.mtimeMs && this.cached.size === st.size) return clone(this.cached.value);
      const value = this.opts.parse(JSON.parse(readFileSync(this.file, "utf8")) as unknown);
      this.cached = { mtimeMs: st.mtimeMs, size: st.size, value: clone(value) };
      return value;
    } catch {
      this.cached = null;
      return this.opts.fallback();
    }
  }

  write(value: T, stored: unknown = value): void {
    const clone = this.opts.clone ?? ((v: T) => v);
    writeJsonAtomic(this.file, stored, this.opts.writeOpts);
    try {
      const st = statSync(this.file);
      this.cached = { mtimeMs: st.mtimeMs, size: st.size, value: clone(value) };
    } catch {
      this.cached = null;
    }
  }
}

export class StatJsonCache {
  private readonly entries = new Map<string, { mtimeMs: number; size: number; value: unknown }>();

  read(file: string): unknown {
    try {
      const st = statSync(file);
      const cached = this.entries.get(file);
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.value;
      const value = JSON.parse(readFileSync(file, "utf8")) as unknown;
      if (value === null || typeof value !== "object") {
        this.entries.delete(file);
        return null;
      }
      this.entries.set(file, { mtimeMs: st.mtimeMs, size: st.size, value });
      return value;
    } catch {
      this.entries.delete(file);
      return null;
    }
  }

  write(file: string, value: unknown, opts: JsonWriteOptions = { pretty: true, newline: true }): void {
    writeJsonAtomic(file, value, opts);
    try {
      const st = statSync(file);
      this.entries.set(file, { mtimeMs: st.mtimeMs, size: st.size, value });
    } catch {
      this.entries.delete(file);
    }
  }

  remove(file: string): void {
    rmSync(file, { force: true });
    this.entries.delete(file);
  }

  prunePrefix(dir: string, keep?: ReadonlySet<string>): void {
    const prefix = `${dir}${sep}`;
    for (const k of [...this.entries.keys()]) if (k.startsWith(prefix) && !keep?.has(k)) this.entries.delete(k);
  }
}
