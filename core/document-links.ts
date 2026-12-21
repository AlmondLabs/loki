export interface ParsedDocumentLink {
  path: string;
  anchor: string | null;
}

export type DocumentAnchor = { kind: "lines"; start: number; end: number } | { kind: "heading"; slug: string };

export type DocumentKind = "markdown" | "text" | "binary";

const MARKDOWN_EXT = /\.(?:md|mdx|markdown|mdown|mkd)$/i;

const KNOWN_BINARY_EXT =
  /\.(?:pdf|png|jpe?g|gif|webp|svg|ico|bmp|avif|mp4|mov|webm|mp3|wav|ogg|zip|tar|gz|tgz|bz2|xz|7z|rar|dmg|pkg|exe|dll|so|dylib|wasm|sqlite3?|db|docx?|xlsx?|pptx?|ttf|otf|woff2?)$/i;

const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;
const URL_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const LINE_ANCHOR = /^L(\d+)(?:-L?(\d+))?$/i;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function stripLeadingSlashForDrive(path: string): string {
  return /^\/[A-Za-z]:[\\/]/.test(path) ? path.slice(1) : path;
}

export function parseDocumentHref(rawHref: string): ParsedDocumentLink | null {
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) return null;

  const hashIdx = trimmed.indexOf("#");
  const beforeHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const rawAnchor = hashIdx >= 0 ? trimmed.slice(hashIdx + 1).trim() : "";
  const anchor = rawAnchor ? safeDecode(rawAnchor) : null;
  if (!beforeHash) return null;

  const queryIdx = beforeHash.indexOf("?");
  const withoutQuery = queryIdx >= 0 ? beforeHash.slice(0, queryIdx) : beforeHash;
  if (!withoutQuery) return null;

  if (/^file:/i.test(withoutQuery)) {
    try {
      const url = new URL(withoutQuery);
      if (url.hostname && url.hostname.toLowerCase() !== "localhost") return null;
      const decoded = stripLeadingSlashForDrive(safeDecode(url.pathname));
      return decoded ? { path: decoded, anchor } : null;
    } catch {
      const match = /^file:\/\/(?:localhost)?(\/.*)$/i.exec(withoutQuery);
      if (!match) return null;
      const decoded = stripLeadingSlashForDrive(safeDecode(match[1]));
      return decoded ? { path: decoded, anchor } : null;
    }
  }

  if (URL_SCHEME.test(withoutQuery) && !WINDOWS_DRIVE.test(withoutQuery)) return null;

  const path = safeDecode(withoutQuery);
  return path ? { path, anchor } : null;
}

export function parseDocumentAnchor(anchor: string | null | undefined): DocumentAnchor | null {
  const trimmed = anchor?.trim();
  if (!trimmed) return null;
  const match = LINE_ANCHOR.exec(trimmed);
  if (match) {
    const a = Number(match[1]);
    const b = match[2] ? Number(match[2]) : a;
    if (Number.isInteger(a) && Number.isInteger(b) && a >= 1 && b >= 1) {
      return { kind: "lines", start: Math.min(a, b), end: Math.max(a, b) };
    }
  }
  return { kind: "heading", slug: trimmed };
}

function isAbsolutePathLike(path: string): boolean {
  return path.startsWith("/") || path === "~" || path.startsWith("~/") || path.startsWith("~\\") || WINDOWS_DRIVE.test(path);
}

function resolvePosixLike(baseDir: string, relPath: string): string {
  const normalizedBase = baseDir.replaceAll("\\", "/");
  const normalizedRel = relPath.replaceAll("\\", "/");
  let root = "";
  let restBase = normalizedBase;

  const driveMatch = /^([A-Za-z]:)(?:\/(.*))?$/.exec(normalizedBase);
  if (driveMatch) {
    root = `${driveMatch[1]}/`;
    restBase = driveMatch[2];
  } else if (normalizedBase.startsWith("~/")) {
    root = "~/";
    restBase = normalizedBase.slice(2);
  } else if (normalizedBase === "~") {
    root = "~/";
    restBase = "";
  } else if (normalizedBase.startsWith("/")) {
    root = "/";
    restBase = normalizedBase.slice(1);
  }

  const stack = restBase.split("/").filter((seg) => seg && seg !== ".");
  for (const seg of normalizedRel.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (stack.length > 0 && stack.at(-1) !== "..") stack.pop();
      else if (!root) stack.push("..");
    } else {
      stack.push(seg);
    }
  }
  return `${root}${stack.join("/")}` || root || ".";
}

export function resolveRelativeDocumentLink(currentFilePath: string, rawHref: string): ParsedDocumentLink | { kind: "anchor"; anchor: string } | null {
  const trimmed = rawHref.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("#")) {
    const anchor = safeDecode(trimmed.slice(1).trim());
    return anchor ? { kind: "anchor", anchor } : null;
  }
  const parsed = parseDocumentHref(trimmed);
  if (!parsed) return null;
  if (isAbsolutePathLike(parsed.path)) return parsed;

  const normalized = currentFilePath.replaceAll("\\", "/");
  const lastSlash = normalized.lastIndexOf("/");
  const baseDir = lastSlash >= 0 ? normalized.slice(0, lastSlash) || "/" : ".";
  return { path: resolvePosixLike(baseDir, parsed.path), anchor: parsed.anchor };
}

export function isMarkdownPath(filePath: string): boolean {
  return MARKDOWN_EXT.test(filePath);
}

export function isKnownBinaryPath(filePath: string): boolean {
  return KNOWN_BINARY_EXT.test(filePath);
}

const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".zip": "application/zip",
  ".tar": "application/x-tar",
  ".gz": "application/gzip",
  ".tgz": "application/gzip",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function mimeTypeForPath(filePath: string): string {
  const dot = filePath.lastIndexOf(".");
  if (dot < 0) return "application/octet-stream";
  const ext = filePath.slice(dot).toLowerCase();
  return Object.hasOwn(MIME_BY_EXT, ext) ? MIME_BY_EXT[ext] : "application/octet-stream";
}

export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-");
}
