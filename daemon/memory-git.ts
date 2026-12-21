import { execFile } from "node:child_process";
import { readdirSync, statSync, type Dirent } from "node:fs";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Shared git config flags for memory repos: disable hooks (commits run nothing in the repo), disable CRLF conversion
 * (Windows' git otherwise turns LF into CRLF on checkout and breaks memory_edit matches), and keep maintenance/gc
 * inside the call (`autoDetach=false`) so no detached git process outlives the operation.
 */
export const MEMORY_GIT_FLAGS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.autocrlf=false",
  "-c",
  "maintenance.autoDetach=false",
  "-c",
  "gc.autoDetach=false",
] as const;

export function memoryRootOf(backendDir: string, agentId: string): string {
  return join(backendDir, "memfs", agentId, "memory");
}

export function memoryGit(
  root: string,
  args: readonly string[],
  opts: { timeoutMs?: number; maxBuffer?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync("git", ["-C", root, ...MEMORY_GIT_FLAGS, ...args], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    windowsHide: true,
    ...(opts.timeoutMs !== undefined ? { timeout: opts.timeoutMs } : {}),
    maxBuffer: opts.maxBuffer ?? 8 * 1024 * 1024,
  });
}

export function walkMemoryFiles(root: string, opts: { excludeSkills?: boolean } = {}): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      if (opts.excludeSkills && dir === root && entry.name === "skills") continue;
      const full = join(dir, entry.name);
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) {
        try {
          isDir = statSync(full).isDirectory();
        } catch {
          continue;
        }
      }
      if (isDir) walk(full);
      else out.push(relative(root, full).split(sep).join("/"));
    }
  };
  walk(root);
  return out;
}
