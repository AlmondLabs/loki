import type { JsonValue } from "@earendil-works/chord/json";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { messageOf } from "../../core/errors.ts";

export const SPILL_CHARS = 50_000;
export const START_CHARS = 4_000;
export const ERROR_KEEP = 5_000;

export type Part = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export interface Mapped {
  content: Part[];
  isError: boolean;
  spilled: string | null;
  chars: number;
}

export interface ScriptMapped {
  output: Array<{ type: "text"; text: string }>;
  structuredOutput?: JsonValue;
  isError: boolean;
  savedImages: string[];
}

const IMAGE_EXT: Readonly<Partial<Record<string, string>>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
};

function imageExtension(mimeType: string): string {
  return IMAGE_EXT[mimeType.split(";")[0].trim().toLowerCase()] ?? "bin";
}

const tokensOf = (chars: number) => Math.ceil(chars / 4);

const text = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

function parts(result: Partial<CallToolResult>): Part[] {
  const out: Part[] = [];
  for (const block of result.content ?? []) {
    const b = block as Record<string, unknown> & { type: string };
    if (b.type === "text" && typeof b.text === "string") out.push({ type: "text", text: b.text });
    else if (b.type === "image" && typeof b.data === "string")
      out.push({ type: "image", data: b.data, mimeType: typeof b.mimeType === "string" ? b.mimeType : "image/png" });
    else if (b.type === "resource_link") out.push({ type: "text", text: `[resource] ${text(b.name ?? b.title)} ${text(b.uri)}`.trim() });
    else if (b.type === "resource") {
      const r = (b.resource ?? {}) as { uri?: string; text?: string; blob?: string; mimeType?: string };
      if (typeof r.text === "string") out.push({ type: "text", text: r.text });
      else out.push({ type: "text", text: `[resource ${r.mimeType ?? "binary"}] ${r.uri ?? ""}`.trim() });
    } else if (b.type === "audio") out.push({ type: "text", text: `[audio ${text(b.mimeType)}, not shown]` });
  }
  if (!out.length && result.structuredContent !== undefined) out.push({ type: "text", text: JSON.stringify(result.structuredContent, null, 2) });
  return out;
}

export function trimError(text: string): string {
  if (text.length <= ERROR_KEEP * 2 + 1000) return text;
  return `${text.slice(0, ERROR_KEEP)}\n… [${text.length - ERROR_KEEP * 2} characters cut] …\n${text.slice(-ERROR_KEEP)}`;
}

let spills = 0;

export function mapResult(result: CallToolResult, opts: { spillDir: string; name: string }): Mapped {
  const content = parts(result);
  const isError = result.isError === true;
  let textCount = 0;
  let chars = 0;
  for (const p of content) {
    if (p.type === "text") {
      if (textCount > 0) chars += 1;
      chars += p.text.length;
      textCount++;
    }
  }
  if (isError) return { content: content.map((p) => (p.type === "text" ? { ...p, text: trimError(p.text) } : p)), isError, spilled: null, chars };
  if (chars <= SPILL_CHARS) return { content, isError, spilled: null, chars };
  const text = content
    .filter((p): p is Extract<Part, { type: "text" }> => p.type === "text")
    .map((p) => p.text)
    .join("\n");
  const images = content.filter((p) => p.type === "image");
  const start = text.slice(0, START_CHARS);
  try {
    mkdirSync(opts.spillDir, { recursive: true });
    const file = join(opts.spillDir, `${opts.name.replace(/[^A-Za-z0-9_.-]+/g, "_")}-${Date.now().toString(36)}-${++spills}.txt`);
    writeFileSync(file, text);
    const note = `The result was too large for the conversation (${chars.toLocaleString("en")} characters, about ${tokensOf(chars).toLocaleString("en")} tokens), so it was saved whole to\n${file}\nRead more of it with your file tools if you need to. Its start:\n\n${start}`;
    return { content: [{ type: "text", text: note }, ...images], isError, spilled: file, chars };
  } catch (error) {
    const note = `The result was too large for the conversation (${chars.toLocaleString("en")} characters) and could not be saved to a file (${messageOf(error)}); here is its first ${START_CHARS.toLocaleString("en")}:\n\n${start}`;
    return { content: [{ type: "text", text: note }, ...images], isError, spilled: null, chars };
  }
}

let savedImagesCount = 0;

/**
 * Maps an MCP tool result for execution inside a QuickJS script.
 * - Image blocks are written to `opts.spillDir` and returned as file paths so the model can inspect them with `read`.
 * - Text blocks are NOT spilled at `SPILL_CHARS`, allowing scripts to filter full payloads in memory (bounded by QuickJS and output limits).
 * - Error text is still trimmed with `trimError`.
 * - `structuredOutput` is populated only when `opts.hasOutputSchema` is true and `result.structuredContent` is present.
 */
export function mapScriptResult(result: CallToolResult, opts: { spillDir: string; name: string; hasOutputSchema?: boolean }): ScriptMapped {
  const isError = result.isError === true;
  const content = parts(result);
  const safeName = opts.name.replace(/[^A-Za-z0-9_.-]+/g, "_");
  const savedImages: string[] = [];
  const textParts: string[] = [];

  for (const p of content) {
    if (p.type === "text") {
      textParts.push(isError ? trimError(p.text) : p.text);
    } else {
      const ext = imageExtension(p.mimeType);
      try {
        mkdirSync(opts.spillDir, { recursive: true });
        const file = join(opts.spillDir, `${safeName}-${Date.now().toString(36)}-${++savedImagesCount}.${ext}`);
        writeFileSync(file, Buffer.from(p.data, "base64"));
        savedImages.push(file);
        textParts.push(`Saved image (${p.mimeType}) to ${file}. Inspect it with read.`);
      } catch (error) {
        textParts.push(`Could not save image (${p.mimeType}): ${messageOf(error)}`);
      }
    }
  }

  const output = textParts.length ? [{ type: "text" as const, text: textParts.join("\n") }] : [];
  const structuredOutput = opts.hasOutputSchema && result.structuredContent !== undefined ? (result.structuredContent as JsonValue) : undefined;
  return {
    output,
    ...(structuredOutput !== undefined ? { structuredOutput } : {}),
    isError,
    savedImages,
  };
}
