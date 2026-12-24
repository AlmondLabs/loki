import { execFile } from "node:child_process";
import { readdirSync, realpathSync, statSync } from "node:fs";
import { posix, win32 } from "node:path";
import type { PageOs } from "./env.ts";

export type Version = readonly [number, number, number];

export const BUN_MIN: Version = [1, 5, 0];

export function parseVersion(text: string): Version | null {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(text.trim().replace(/^v/, ""));
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match.at(3) ?? 0)];
}

export function compareVersions(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export const versionText = (v: Version): string => v.join(".");

export interface BunHost {
  os: PageOs;
  home: string;
  root: string;
  path: string | undefined;
  env: Record<string, string | undefined>;
  version: (bin: string) => Promise<Version | null>;
  isFile: (path: string) => boolean;
  isDir?: (dir: string) => boolean;
  list: (dir: string) => string[];
  realpath?: (path: string) => string;
}

export type BunSearch = { found: true; bun: string; dir: string; version: Version } | { found: false; old: { version: Version; at: string } | null };

const pathFor = (os: PageOs) => (os === "windows" ? win32 : posix);
const programNames = (os: PageOs, program: string): string[] => (os === "windows" ? [`${program}.exe`] : [program]);

function newestVersioned(h: BunHost, dir: string, binOf: (versionDir: string) => string): string | null {
  const p = pathFor(h.os);
  let best: { v: Version; dir: string } | null = null;
  for (const name of h.list(dir)) {
    const v = parseVersion(name);
    if (!v) continue;
    const bin = binOf(p.join(dir, name));
    if (!programNames(h.os, "node").some((n) => h.isFile(p.join(bin, n)))) continue;
    if (!best || compareVersions(v, best.v) > 0) best = { v, dir: bin };
  }
  return best?.dir ?? null;
}

const isInsideRuntime = (file: string, home: string, os: PageOs): boolean => {
  const p = pathFor(os);
  const runtimeDir = p.join(home, ".loki", "runtime");
  const norm = (s: string) => (os === "windows" ? s.replaceAll("/", "\\").toLowerCase() : s);
  const target = norm(file);
  const prefix = norm(runtimeDir) + p.sep;
  return target.startsWith(prefix);
};

/**
 * Where installers put Bun (and Node / CLI tools for user MCP servers and ACP agents), beyond PATH: a GUI app's PATH
 * is `/usr/bin:/bin:/usr/sbin:/sbin`, so without this list `~/.bun/bin` or Homebrew's `bun` would never be found.
 */
export function binDirs(h: BunHost): string[] {
  const p = pathFor(h.os);
  const env = (key: string) => h.env[key] || null;
  const dirs: string[] = (h.path ?? "").split(h.os === "windows" ? ";" : ":");
  if (h.os === "windows") {
    const roaming = env("APPDATA") ?? p.join(h.home, "AppData", "Roaming");
    const local = env("LOCALAPPDATA") ?? p.join(h.home, "AppData", "Local");
    const bunInstall = env("BUN_INSTALL") ?? p.join(h.home, ".bun");
    dirs.push(p.join(bunInstall, "bin"));
    const scoop = env("SCOOP") ?? p.join(h.home, "scoop");
    dirs.push(p.join(scoop, "shims"));
    dirs.push(p.join(scoop, "apps", "bun", "current"));
    dirs.push(p.join(roaming, "npm"));
    const programFiles = env("ProgramFiles");
    if (programFiles) dirs.push(p.join(programFiles, "nodejs"));
    dirs.push(p.join(local, "Volta", "bin"));
    const symlink = env("NVM_SYMLINK");
    if (symlink) dirs.push(symlink);
    const nvm = newestVersioned(h, env("NVM_HOME") ?? p.join(roaming, "nvm"), (d) => d);
    if (nvm) dirs.push(nvm);
    for (const f of [env("FNM_DIR"), p.join(roaming, "fnm"), p.join(local, "fnm")]) if (f) dirs.push(p.join(f, "aliases", "default"));
    for (const app of ["nodejs", "nodejs-lts"]) dirs.push(p.join(scoop, "apps", app, "current"), p.join(scoop, "persist", app, "bin"));
  } else {
    const bunInstall = env("BUN_INSTALL") ?? p.join(h.home, ".bun");
    dirs.push(p.join(bunInstall, "bin"));
    const system = h.os === "macos" ? ["opt/homebrew/bin", "usr/local/bin"] : ["usr/local/bin", "usr/bin", "home/linuxbrew/.linuxbrew/bin"];
    dirs.push(...system.map((d) => p.join(h.root, d)));
    for (const d of [".volta/bin", ".npm-global/bin", ".local/bin"]) dirs.push(p.join(h.home, d));
    const nvm = newestVersioned(h, p.join(h.home, ".nvm", "versions", "node"), (d) => p.join(d, "bin"));
    if (nvm) dirs.push(nvm);
    const fnm = [p.join(h.home, ".local", "share", "fnm"), p.join(h.home, ".fnm")];
    if (h.os === "macos") fnm.unshift(p.join(h.home, "Library", "Application Support", "fnm"));
    for (const f of fnm) dirs.push(p.join(f, "aliases", "default", "bin"));
  }
  return [...new Set(dirs.filter((d) => d !== ""))];
}

/** Standard user and Homebrew CLI directories (plus `~/.opencode/bin`) that exist on this machine, for a GUI app's short PATH. */
export function cliBinDirs(h: BunHost): string[] {
  const p = pathFor(h.os);
  const extra = h.os === "windows" ? [p.join(h.home, ".local", "bin"), p.join(h.home, ".opencode", "bin")] : [p.join(h.home, ".opencode", "bin")];
  const all = [...new Set([...binDirs(h), ...extra].filter((d) => d !== ""))];
  return h.isDir ? all.filter((d) => h.isDir?.(d)) : all;
}

/**
 * The machine's Bun for the daemon and its agents: `LOKI_BUN_BIN` when it is new enough, else the newest Bun at or
 * above `BUN_MIN` (preferring one with `bunx` beside it). A miss names the newest Bun that was too old, if any.
 */
export async function findBun(h: BunHost): Promise<BunSearch> {
  const p = pathFor(h.os);
  const chosen = h.env.LOKI_BUN_BIN;
  if (chosen && h.isFile(chosen)) {
    const v = await h.version(chosen);
    if (v && compareVersions(v, BUN_MIN) >= 0) return { found: true, bun: chosen, dir: p.dirname(chosen), version: v };
  }
  const rawCandidates = binDirs(h)
    .flatMap((d) => programNames(h.os, "bun").map((n) => p.join(d, n)))
    .filter((file) => h.isFile(file) && !isInsideRuntime(file, h.home, h.os));
  const seenReal = new Set<string>();
  const candidates: string[] = [];
  for (const file of rawCandidates) {
    let resolved = file;
    if (h.realpath) {
      try {
        resolved = h.realpath(file);
      } catch {
        continue;
      }
    }
    if (isInsideRuntime(resolved, h.home, h.os) || seenReal.has(resolved)) continue;
    seenReal.add(resolved);
    candidates.push(file);
  }
  const hasBunx = (file: string) => programNames(h.os, "bunx").some((n) => h.isFile(p.join(p.dirname(file), n)));
  const withBunx = candidates.filter(hasBunx);
  const withoutBunx = candidates.filter((file) => !hasBunx(file));
  const pick = async (list: readonly string[], priorOld: { version: Version; at: string } | null) => {
    let best: { file: string; v: Version } | null = null;
    let old = priorOld;
    const versions = await Promise.all(list.map(async (file) => ({ file, v: await h.version(file) })));
    for (const { file, v } of versions) {
      if (!v) continue;
      if (compareVersions(v, BUN_MIN) < 0) {
        if (!old || compareVersions(v, old.version) > 0) old = { version: v, at: file };
        continue;
      }
      if (!best || compareVersions(v, best.v) > 0) best = { file, v };
    }
    return { best, old };
  };
  const first = await pick(withBunx, null);
  if (first.best) return { found: true, bun: first.best.file, dir: p.dirname(first.best.file), version: first.best.v };
  const second = await pick(withoutBunx, first.old);
  if (second.best) return { found: true, bun: second.best.file, dir: p.dirname(second.best.file), version: second.best.v };
  return { found: false, old: second.old };
}

export function bunVersion(bin: string): Promise<Version | null> {
  return new Promise((resolve) => {
    execFile(bin, ["--version"], { timeout: 10_000, windowsHide: true }, (error, stdout) => resolve(error ? null : parseVersion(stdout)));
  });
}

export function machineBunHost(os: PageOs, home: string, env: NodeJS.ProcessEnv): BunHost {
  return {
    os,
    home,
    root: os === "windows" ? "" : "/",
    path: env.PATH ?? env.Path,
    env,
    version: bunVersion,
    isFile: (file) => {
      try {
        return statSync(file).isFile();
      } catch {
        return false;
      }
    },
    isDir: (dir) => {
      try {
        return statSync(dir).isDirectory();
      } catch {
        return false;
      }
    },
    list: (dir) => {
      try {
        return readdirSync(dir);
      } catch {
        return [];
      }
    },
    realpath: (file) => realpathSync(file),
  };
}
