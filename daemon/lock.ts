import { execFileSync } from "node:child_process";
import { closeSync, linkSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";

export const START_SKEW_MS = 2_000;

export interface HolderProc {
  started: number | null;
  command: string;
}

export type InspectResult = { kind: "alive"; proc: HolderProc } | { kind: "gone" } | { kind: "unknown" };

export interface LockOptions {
  isHolder?: (holderPid: number, lockMtimeMs: number | null) => boolean;
}

export interface HolderCheckOptions {
  dir: string;
  tokenFile?: string;
  windows?: boolean;
  ownAlive?: (pid: number) => boolean;
  inspect?: (pid: number) => InspectResult;
}

export function splitWindows(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  let any = false;
  let i = 0;
  while (i < line.length) {
    const c = line.charAt(i);
    if (c === "\\") {
      let n = 0;
      while (line.charAt(i + n) === "\\") n++;
      if (line.charAt(i + n) === '"') {
        current += "\\".repeat(Math.floor(n / 2));
        if (n % 2 === 1) {
          current += '"';
          i += n + 1;
        } else {
          i += n;
        }
      } else {
        current += "\\".repeat(n);
        i += n;
      }
      any = true;
      continue;
    }
    if (c === '"') {
      quoted = !quoted;
      any = true;
    } else if (/\s/.test(c) && !quoted) {
      if (any) out.push(current);
      current = "";
      any = false;
    } else {
      current += c;
      any = true;
    }
    i++;
  }
  if (any) out.push(current);
  return out;
}

const unquote = (word: string) => (word.length >= 2 && word.startsWith('"') && word.endsWith('"') ? word.slice(1, -1) : word);

export function commandWords(line: string): string[] {
  return splitWindows(line)
    .map(unquote)
    .filter((w) => w !== "");
}

export const samePath = (a: string, b: string, windows: boolean): boolean => {
  if (!windows) return a === b;
  const norm = (p: string) => p.replaceAll("/", "\\").toLowerCase();
  return norm(a) === norm(b);
};

function trimSep(p: string): string {
  return p.replace(/[\\/]+$/, "") || p;
}

/**
 * Signal 0 succeeds only for a live process this user may signal; EPERM belongs to another OS user, which cannot
 * hold this user's 0o600 lock file.
 */
function ownAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const PS_PROC_LINE = /^\s*(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{1,2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/;

export function parsePsProc(out: string): HolderProc | null {
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    const m = PS_PROC_LINE.exec(line);
    if (!m?.[1]) return null;
    const started = Date.parse(m[1]);
    return { started: Number.isNaN(started) ? null : started, command: m[2] };
  }
  return null;
}

export function parseWindowsProc(json: string): HolderProc | null {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  const row: unknown = Array.isArray(data) ? data[0] : data;
  if (typeof row !== "object" || row === null) return null;
  const o = row as Record<string, unknown>;
  const started = typeof o.Started === "number" && Number.isFinite(o.Started) ? o.Started : null;
  const command = typeof o.CommandLine === "string" ? o.CommandLine : "";
  return { started, command };
}

function outputText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Buffer.isBuffer(value)) return value.toString("utf8").trim();
  return "";
}

export function inspectPid(pid: number, platform: NodeJS.Platform = process.platform): InspectResult {
  if (!Number.isInteger(pid) || pid <= 0) return { kind: "gone" };
  if (platform === "win32") {
    const script = [
      `Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"`,
      "Select-Object CommandLine,@{n='Started';e={if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }}}",
      "ConvertTo-Json -Compress",
    ].join(" | ");
    try {
      const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 5_000,
      }).trim();
      if (!out) return { kind: "gone" };
      const proc = parseWindowsProc(out);
      return proc ? { kind: "alive", proc } : { kind: "unknown" };
    } catch {
      return { kind: "unknown" };
    }
  }
  try {
    const out = execFileSync("ps", ["-p", String(pid), "-o", "lstart=,command="], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
      timeout: 2_000,
    }).trim();
    if (!out) return { kind: "gone" };
    const proc = parsePsProc(out);
    return proc ? { kind: "alive", proc } : { kind: "unknown" };
  } catch (error) {
    const err = error as { status?: unknown; stdout?: unknown; stderr?: unknown };
    if (err.status === 1 && !outputText(err.stdout) && !outputText(err.stderr)) return { kind: "gone" };
    return { kind: "unknown" };
  }
}

function readWindowsFlag(words: readonly string[], flag: string): string | undefined {
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === flag) return words[i + 1];
    if (w.startsWith(`${flag}=`)) return w.slice(flag.length + 1);
  }
  return undefined;
}

const hasWindowsFlag = (words: readonly string[], flag: string): boolean => words.some((w) => w === flag || w.startsWith(`${flag}=`));

const WINDOWS_LOCK_ENTRY = /(?:^|[\\/])(?:daemon[\\/]main\.ts|daemon\.mjs|shrink-images(?:\.ts)?)$/i;
const UNIX_LOCK_ENTRY = /(?:^|[\s/])(?:daemon\/main\.ts|daemon\.mjs|shrink-images(?:\.ts)?)(?:\s|$)/;

export function isLockCommand(command: string, opts: { dir: string; tokenFile?: string; windows?: boolean }): boolean {
  const dir = trimSep(opts.dir);
  if (opts.windows) {
    const words = commandWords(command);
    if (words.includes("--loki-daemon")) {
      if (hasWindowsFlag(words, "--dir")) {
        const value = readWindowsFlag(words, "--dir");
        return value !== undefined && samePath(trimSep(value), dir, true);
      }
      if (opts.tokenFile && hasWindowsFlag(words, "--token-file")) {
        const value = readWindowsFlag(words, "--token-file");
        return value !== undefined && samePath(value, opts.tokenFile, true);
      }
      return false;
    }
    if (!words.some((w) => WINDOWS_LOCK_ENTRY.test(w) || w.toLowerCase() === "shrink-images")) return false;
    if (hasWindowsFlag(words, "--dir")) {
      const value = readWindowsFlag(words, "--dir");
      return value !== undefined && samePath(trimSep(value), dir, true);
    }
    return true;
  }
  const padded = ` ${command} `;
  const hasFlag = (flag: string): boolean => padded.includes(` ${flag} `) || padded.includes(` ${flag}=`);
  const hasFlagValue = (flag: string, expected: string): boolean => {
    const trimmed = trimSep(expected);
    const candidates = trimmed === expected ? [expected, `${trimmed}/`] : [expected, trimmed, `${trimmed}/`];
    return candidates.some((c) => padded.includes(` ${flag} ${c} `) || padded.includes(` ${flag}=${c} `));
  };
  if (padded.includes(" --loki-daemon ")) {
    if (hasFlag("--dir")) return hasFlagValue("--dir", dir);
    if (opts.tokenFile && hasFlag("--token-file")) return hasFlagValue("--token-file", opts.tokenFile);
    return false;
  }
  if (!UNIX_LOCK_ENTRY.test(command)) return false;
  if (hasFlag("--dir")) return hasFlagValue("--dir", dir);
  return true;
}

export function isHolderProc(proc: HolderProc, lockMtimeMs: number | null, opts: { dir: string; tokenFile?: string; windows?: boolean }): boolean {
  if (proc.started !== null && lockMtimeMs !== null && proc.started > lockMtimeMs + START_SKEW_MS) return false;
  if (proc.command !== "" && !isLockCommand(proc.command, opts)) return false;
  return true;
}

export function daemonLockHolder(opts: HolderCheckOptions): (holderPid: number, lockMtimeMs: number | null) => boolean {
  const checkAlive = opts.ownAlive ?? ownAlive;
  const windows = opts.windows ?? process.platform === "win32";
  const inspect = opts.inspect ?? ((p: number) => inspectPid(p, windows ? "win32" : process.platform));
  return (holderPid, lockMtimeMs) => {
    if (!checkAlive(holderPid)) return false;
    const inspected = inspect(holderPid);
    if (inspected.kind === "gone") return false;
    if (inspected.kind === "unknown") return true;
    return isHolderProc(inspected.proc, lockMtimeMs, { dir: opts.dir, tokenFile: opts.tokenFile, windows });
  };
}

const TAKEOVER_STALE_MS = 10_000;
const ATTEMPTS = 50;

export interface Lock {
  release(): void;
}

interface LockMeta {
  pid: number;
  mtimeMs: number | null;
}

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;
const readPid = (file: string): number => {
  try {
    return Number.parseInt(readFileSync(file, "utf8"), 10);
  } catch {
    return Number.NaN;
  }
};
const readMeta = (file: string): LockMeta => {
  let mtimeMs: number | null = null;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {}
  return { pid: readPid(file), mtimeMs };
};
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function create(file: string, pid: number): boolean {
  const temp = `${file}.${pid}.${process.hrtime.bigint()}`;
  writeFileSync(temp, String(pid), { mode: 0o600 });
  try {
    linkSync(temp, file);
    return true;
  } catch (error) {
    if (code(error) === "EEXIST") return false;
    throw error;
  } finally {
    try {
      unlinkSync(temp);
    } catch {}
  }
}

function held(file: string, pid: number): Lock {
  return {
    release() {
      if (readPid(file) !== pid) return;
      try {
        unlinkSync(file);
      } catch {}
    },
  };
}

export function clearStale(file: string, expectedPid: number): boolean {
  if (readPid(file) !== expectedPid) return false;
  const takeover = `${file}.takeover`;
  let fd: number;
  try {
    fd = openSync(takeover, "wx", 0o600);
  } catch (error) {
    if (code(error) !== "EEXIST") return false;
    try {
      if (Date.now() - statSync(takeover).mtimeMs > TAKEOVER_STALE_MS) unlinkSync(takeover);
    } catch {}
    return false;
  }
  try {
    closeSync(fd);
    if (readPid(file) !== expectedPid) return false;
    unlinkSync(file);
    return true;
  } catch {
    return false;
  } finally {
    try {
      unlinkSync(takeover);
    } catch {}
  }
}

export function acquire(file: string, pid = process.pid, options: LockOptions = {}): Lock | { heldBy: number } {
  const checkHolder = options.isHolder ?? ((holderPid: number) => ownAlive(holderPid));
  const isHeld = (meta: LockMeta) => Number.isFinite(meta.pid) && meta.pid !== pid && checkHolder(meta.pid, meta.mtimeMs);
  const takeover = `${file}.takeover`;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (create(file, pid)) return held(file, pid);
    const holder = readMeta(file);
    if (isHeld(holder)) return { heldBy: holder.pid };

    let fd: number;
    try {
      fd = openSync(takeover, "wx", 0o600);
    } catch (error) {
      if (code(error) !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(takeover).mtimeMs > TAKEOVER_STALE_MS) unlinkSync(takeover);
      } catch {}
      pause(20);
      continue;
    }
    try {
      closeSync(fd);
      const now = readMeta(file);
      const same = now.pid === holder.pid && now.mtimeMs === holder.mtimeMs;
      if (!same && isHeld(now)) return { heldBy: now.pid };
      try {
        unlinkSync(file);
      } catch {}
      if (create(file, pid)) return held(file, pid);
    } finally {
      try {
        unlinkSync(takeover);
      } catch {}
    }
  }
  return { heldBy: readPid(file) };
}
