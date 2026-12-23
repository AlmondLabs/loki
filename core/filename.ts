export const DEFAULT_MAX_FILENAME_CHARS = 180;

export function sanitizeFilename(raw: string, opts?: { fallback?: string; maxLength?: number }): string {
  const fallback = opts?.fallback ?? "file";
  const maxLength = opts?.maxLength ?? DEFAULT_MAX_FILENAME_CHARS;
  const base = raw.replaceAll("\\", "/").split("/").pop() ?? "";
  let cleaned = "";
  for (let i = 0; i < base.length; i++) {
    const code = base.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) continue;
    const ch = base[i];
    if (ch === "/" || ch === "\\" || ch === "<" || ch === ">" || ch === ":" || ch === '"' || ch === "|" || ch === "?" || ch === "*") continue;
    cleaned += ch;
  }
  cleaned = cleaned
    .replace(/^\.+/, "")
    .replace(/\.{2,}/g, "_")
    .trim();
  if (!cleaned) return fallback;
  if (cleaned.length <= maxLength) return cleaned;
  const dot = cleaned.lastIndexOf(".");
  const ext = dot > 0 ? cleaned.slice(dot) : "";
  if (ext && ext.length < maxLength - 8) {
    return `${cleaned.slice(0, maxLength - ext.length)}${ext}`;
  }
  return cleaned.slice(0, maxLength);
}
