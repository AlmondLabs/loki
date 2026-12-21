import { open, realpath, stat } from "node:fs/promises";
import { homedir as osHomedir } from "node:os";
import { basename, isAbsolute, relative, resolve } from "node:path";
import { isKnownBinaryPath, isMarkdownPath, mimeTypeForPath, parseDocumentHref } from "../core/document-links.ts";
import type { Replies } from "../core/frames.ts";

export const CHAT_FILE_MAX_BYTES = 1024 * 1024;
const BINARY_SNIFF_BYTES = 8192;

const MARKDOWN_LINK = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const ATTACHMENT_LOCAL_PATH = /<attachment\b[^>]*\slocal_path="([^"]+)"/g;
const FILE_URL_RE = /file:\/\/[^\s<>)"']+/gi;
const TOOL_PATH_KEYS = ["path", "file_path", "filePath", "target_path", "destination", "file"] as const;

export interface ReadChatFileOptions {
  requestedPath: string;
  cwd: string | null;
  allowedRoots: readonly string[];
  referencedPaths?: readonly string[];
  homedir?: string;
  maxBytes?: number;
}

function expandHome(rawPath: string, home: string): string {
  if (rawPath === "~") return home;
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) return resolve(home, rawPath.slice(2));
  return rawPath;
}

export function isInsideRoot(target: string, root: string): boolean {
  const rel = process.platform === "win32" ? relative(root.toLowerCase(), target.toLowerCase()) : relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function decodeXmlAttr(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

export function extractReferencedPaths(text: string): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const match of text.matchAll(MARKDOWN_LINK)) {
    const parsed = parseDocumentHref(match[1]);
    if (parsed) out.push(parsed.path);
  }
  for (const match of text.matchAll(ATTACHMENT_LOCAL_PATH)) {
    const decoded = decodeXmlAttr(match[1]).trim();
    if (decoded) out.push(decoded);
  }
  for (const match of text.matchAll(FILE_URL_RE)) {
    const parsed = parseDocumentHref(match[0]);
    if (parsed) out.push(parsed.path);
  }
  return out;
}

export function toolInputPaths(input: unknown): string[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) return [];
  const record = input as Record<string, unknown>;
  const out: string[] = [];
  for (const key of TOOL_PATH_KEYS) {
    const val = record[key];
    if (typeof val === "string" && val.trim()) out.push(val.trim());
  }
  return out;
}

async function safeRealpath(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

function resolveCandidate(rawPath: string, cwd: string | null, home: string): string | null {
  const expanded = expandHome(rawPath.trim(), home);
  if (!expanded || expanded.includes("\0")) return null;
  if (isAbsolute(expanded)) return expanded;
  if (!cwd) return null;
  return resolve(expandHome(cwd, home), expanded);
}

export async function readChatFile(opts: ReadChatFileOptions): Promise<Replies["chat_file"]> {
  const home = opts.homedir ?? osHomedir();
  const maxBytes = opts.maxBytes ?? CHAT_FILE_MAX_BYTES;
  const trimmed = opts.requestedPath.trim();
  if (!trimmed || trimmed.includes("\0")) throw new Error("Invalid file path");

  const expanded = expandHome(trimmed, home);
  let candidate: string;
  if (isAbsolute(expanded)) {
    candidate = expanded;
  } else {
    if (!opts.cwd) throw new Error("This chat has no working folder to resolve relative paths");
    candidate = resolve(expandHome(opts.cwd, home), expanded);
  }

  let canonical: string;
  try {
    canonical = await realpath(candidate);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") throw new Error("File not found");
    throw err;
  }

  const st = await stat(canonical);
  if (st.isDirectory()) throw new Error("That path is a folder, not a file");
  if (!st.isFile()) throw new Error("Only regular files can be opened");

  const canonicalRoots = (await Promise.all(opts.allowedRoots.map((root) => safeRealpath(expandHome(root, home))))).filter(
    (root): root is string => root !== null,
  );

  let allowed = canonicalRoots.some((root) => isInsideRoot(canonical, root));
  if (!allowed && opts.referencedPaths?.length) {
    const candidates = [...new Set(opts.referencedPaths)].map((p) => resolveCandidate(p, opts.cwd, home)).filter((p): p is string => p !== null);
    for (const ref of candidates) {
      const refReal = await safeRealpath(ref);
      if (refReal === canonical) {
        allowed = true;
        break;
      }
    }
  }
  if (!allowed) throw new Error("Cannot open files outside this chat's folder unless they were referenced in the chat");

  const canonicalCwd = opts.cwd ? await safeRealpath(expandHome(opts.cwd, home)) : null;
  const canonicalHome = await safeRealpath(home);
  let displayPath = canonical;
  if (canonicalCwd && isInsideRoot(canonical, canonicalCwd)) {
    displayPath = relative(canonicalCwd, canonical) || basename(canonical);
  } else if (canonicalHome && isInsideRoot(canonical, canonicalHome)) {
    displayPath = `~/${relative(canonicalHome, canonical)}`;
  }

  const name = basename(canonical);
  const mtimeMs = Math.round(st.mtimeMs);
  if (isKnownBinaryPath(canonical)) {
    return {
      resolved_path: canonical,
      display_path: displayPath,
      name,
      kind: "binary",
      content: null,
      size: st.size,
      mtime_ms: mtimeMs,
      truncated: false,
      reason: "Preview for this file type isn't supported yet",
      mime_type: mimeTypeForPath(canonical),
    };
  }

  const readLen = maxBytes + 1;
  const buf = Buffer.alloc(readLen);
  let bytesRead = 0;
  const fh = await open(canonical, "r");
  try {
    let offset = 0;
    while (offset < readLen) {
      const res = await fh.read(buf, offset, readLen - offset, offset);
      if (res.bytesRead === 0) break;
      offset += res.bytesRead;
    }
    bytesRead = offset;
  } finally {
    await fh.close();
  }

  const sniffLen = Math.min(bytesRead, BINARY_SNIFF_BYTES);
  if (buf.subarray(0, sniffLen).includes(0)) {
    return {
      resolved_path: canonical,
      display_path: displayPath,
      name,
      kind: "binary",
      content: null,
      size: st.size,
      mtime_ms: mtimeMs,
      truncated: false,
      reason: "Binary file preview isn't supported yet",
      mime_type: mimeTypeForPath(canonical),
    };
  }

  const truncated = st.size > maxBytes || bytesRead > maxBytes;
  const sliceLen = Math.min(bytesRead, maxBytes);
  const content = buf.subarray(0, sliceLen).toString("utf8");
  return {
    resolved_path: canonical,
    display_path: displayPath,
    name,
    kind: isMarkdownPath(canonical) ? "markdown" : "text",
    content,
    size: st.size,
    mtime_ms: mtimeMs,
    truncated,
    reason: null,
  };
}
