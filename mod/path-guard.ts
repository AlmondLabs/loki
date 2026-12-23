import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export function isPathInside(root: string, target: string, opts: { allowRoot?: boolean } = {}): boolean {
  const base = resolve(root);
  const full = resolve(target);
  const rel = process.platform === "win32" ? relative(base.toLowerCase(), full.toLowerCase()) : relative(base, full);
  if (rel === "" || rel === ".") return opts.allowRoot === true;
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function tryRealpathSync(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function existsLstatSync(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

export function confinePath(root: string, target: string, opts: { allowRoot?: boolean } = {}): string | null {
  const base = resolve(root);
  const full = resolve(base, target);
  if (!isPathInside(base, full, opts)) return null;
  const realRoot = tryRealpathSync(base);
  if (!realRoot) return full;
  let cur = full;
  while (!existsLstatSync(cur) && cur !== base && dirname(cur) !== cur) {
    cur = dirname(cur);
  }
  const realCur = tryRealpathSync(cur);
  if (!realCur) return null;
  if (!isPathInside(realRoot, realCur, { allowRoot: cur !== full || opts.allowRoot === true })) return null;
  return full;
}
