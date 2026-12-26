import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractReferencedPaths, readChatFile, toolInputPaths } from "../daemon/chat-files.ts";
import { chatFrames, type ChatBackend } from "../mod/frames/chat.ts";
import type { FrameContext } from "../mod/frames/context.ts";
import { OutsideFiles } from "../mod/outside-files.ts";
import { client } from "./fixtures/frames.ts";

const root = mkdtempSync(join(tmpdir(), "loki-chat-files-"));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const home = join(root, "home");
const cwd = join(home, "project");
const docs = join(cwd, "docs");
const memory = join(root, "memfs", "agent-1", "memory");
const outside = join(root, "outside");

mkdirSync(docs, { recursive: true });
mkdirSync(memory, { recursive: true });
mkdirSync(outside, { recursive: true });

const planFile = join(docs, "plan.md");
writeFileSync(planFile, "# Plan\n\nShip v1.\n", "utf8");
const codeFile = join(cwd, "index.ts");
writeFileSync(codeFile, "export const x = 1;\n", "utf8");
const htmlFile = join(cwd, "page.html");
writeFileSync(htmlFile, "<h1>Raw HTML</h1>\n", "utf8");
const pdfFile = join(cwd, "spec.pdf");
writeFileSync(pdfFile, "%PDF-1.4\n", "utf8");
const nulFile = join(cwd, "blob.dat");
writeFileSync(nulFile, Buffer.from([0x68, 0x69, 0x00, 0x21]));
const bigFile = join(cwd, "big.txt");
writeFileSync(bigFile, "abcdefghij", "utf8");
const memFile = join(memory, "notes.md");
writeFileSync(memFile, "Memory note\n", "utf8");
const outsideAllowed = join(outside, "draft.md");
writeFileSync(outsideAllowed, "# Draft outside cwd\n", "utf8");
const outsideSecret = join(outside, "secret.txt");
writeFileSync(outsideSecret, "do not leak", "utf8");
const symlinkEscape = join(cwd, "escape.txt");
symlinkSync(outsideSecret, symlinkEscape);

describe("readChatFile", () => {
  test("reads relative markdown and code files inside cwd with relative display paths", async () => {
    const md = await readChatFile({ requestedPath: "docs/plan.md", cwd, allowedRoots: [cwd, memory], homedir: home });
    expect(md.kind).toBe("markdown");
    expect(md.name).toBe("plan.md");
    expect(md.display_path).toBe(join("docs", "plan.md"));
    expect(md.content).toBe("# Plan\n\nShip v1.\n");
    expect(md.truncated).toBe(false);

    const html = await readChatFile({ requestedPath: "page.html", cwd, allowedRoots: [cwd], homedir: home });
    expect(html.kind).toBe("text");
    expect(html.content).toBe("<h1>Raw HTML</h1>\n");
  });

  test("expands ~/ paths inside allowed roots", async () => {
    const res = await readChatFile({ requestedPath: "~/project/index.ts", cwd, allowedRoots: [cwd], homedir: home });
    expect(res.kind).toBe("text");
    expect(res.content).toBe("export const x = 1;\n");
  });

  test("allows files in other allowed roots such as agent memory", async () => {
    const res = await readChatFile({ requestedPath: memFile, cwd, allowedRoots: [cwd, memory], homedir: home });
    expect(res.kind).toBe("markdown");
    expect(res.content).toBe("Memory note\n");
  });

  test("blocks directory traversal and symlink escapes outside allowed roots", async () => {
    await expect(readChatFile({ requestedPath: "../../outside/secret.txt", cwd, allowedRoots: [cwd], homedir: home })).rejects.toThrow(
      /outside this chat's folder/,
    );
    await expect(readChatFile({ requestedPath: "escape.txt", cwd, allowedRoots: [cwd], homedir: home })).rejects.toThrow(/outside this chat's folder/);
  });

  test("allows files outside cwd when explicitly referenced in the chat", async () => {
    const res = await readChatFile({
      requestedPath: outsideAllowed,
      cwd,
      allowedRoots: [cwd],
      referencedPaths: [outsideAllowed],
      homedir: home,
    });
    expect(res.kind).toBe("markdown");
    expect(res.content).toBe("# Draft outside cwd\n");
  });

  test("flags known binary extensions and NUL-containing files without returning content", async () => {
    const pdf = await readChatFile({ requestedPath: "spec.pdf", cwd, allowedRoots: [cwd], homedir: home });
    expect(pdf.kind).toBe("binary");
    expect(pdf.content).toBeNull();
    expect(pdf.mime_type).toBe("application/pdf");

    const dat = await readChatFile({ requestedPath: "blob.dat", cwd, allowedRoots: [cwd], homedir: home });
    expect(dat.kind).toBe("binary");
    expect(dat.content).toBeNull();
    expect(dat.mime_type).toBe("application/octet-stream");
  });

  test("chat_file_read stages binary files for inline preview and strips staged_path on paired devices", async () => {
    const cacheDir = join(root, "outside-cache");
    const outsideFiles = new OutsideFiles({ dir: cacheDir, maxBytes: 16 });
    const fakeBackend = {
      readFile: () => readChatFile({ requestedPath: "spec.pdf", cwd, allowedRoots: [cwd], homedir: home }),
    } as unknown as ChatBackend;
    const handlers = chatFrames({ chat: fakeBackend, outsideFiles });
    const handler = handlers.chat_file_read;
    expect(handler).toBeDefined();

    const makeCtx = (opts?: { deviceId?: string; peerId?: string }): FrameContext => ({
      client: client("agent-1/conv-1", opts?.deviceId, opts?.peerId),
      push: () => {},
      broadcast: () => {},
    });
    const baseCtx = makeCtx();
    const desktop = await handler?.({ agent_id: "agent-1", conversation_id: "conv-1", path: "spec.pdf" }, baseCtx);
    expect(desktop?.ok).toBe(true);
    if (desktop?.ok) {
      expect(desktop.reply.file_key).toMatch(/^[a-f0-9]{32}$/);
      expect(desktop.reply.mime_type).toBe("application/pdf");
      expect(desktop.reply.staged_path).toContain(cacheDir);
      expect(desktop.reply.reason).toBeNull();
    }

    const phone = await handler?.({ agent_id: "agent-1", conversation_id: "conv-1", path: "spec.pdf" }, makeCtx({ deviceId: "phone-1" }));
    expect(phone?.ok).toBe(true);
    if (phone?.ok) {
      expect(phone.reply.file_key).toMatch(/^[a-f0-9]{32}$/);
      expect(phone.reply.staged_path).toBeUndefined();
    }

    const hugePdf = join(cwd, "huge.pdf");
    writeFileSync(hugePdf, Buffer.alloc(64));
    const hugeBackend = {
      readFile: () => readChatFile({ requestedPath: "huge.pdf", cwd, allowedRoots: [cwd], homedir: home }),
    } as unknown as ChatBackend;
    const hugeHandlers = chatFrames({ chat: hugeBackend, outsideFiles });
    const huge = await hugeHandlers.chat_file_read?.({ agent_id: "agent-1", conversation_id: "conv-1", path: "huge.pdf" }, baseCtx);
    expect(huge?.ok).toBe(true);
    if (huge?.ok) {
      expect(huge.reply.file_key).toBeUndefined();
      expect(huge.reply.reason).toContain("25 MB");
    }
  });

  test("truncates files larger than maxBytes", async () => {
    const res = await readChatFile({ requestedPath: "big.txt", cwd, allowedRoots: [cwd], homedir: home, maxBytes: 4 });
    expect(res.truncated).toBe(true);
    expect(res.content).toBe("abcd");
    expect(res.size).toBe(10);
  });

  test("rejects missing files, folders, and relative paths when cwd is null", async () => {
    await expect(readChatFile({ requestedPath: "missing.md", cwd, allowedRoots: [cwd], homedir: home })).rejects.toThrow("File not found");
    await expect(readChatFile({ requestedPath: "docs", cwd, allowedRoots: [cwd], homedir: home })).rejects.toThrow("folder");
    await expect(readChatFile({ requestedPath: "docs/plan.md", cwd: null, allowedRoots: [], homedir: home })).rejects.toThrow("working folder");
  });
});

describe("chat reference extraction", () => {
  test("extracts local markdown links, file:// URLs, attachment tags, and tool call path fields", () => {
    const refs = extractReferencedPaths(
      [
        "See [plan](docs/plan.md#L3) and [ext](https://example.com) and file:///tmp/out.txt#L1.",
        '<attachment kind="file" local_path="/tmp/uploads/report.md" name="report.md" mime_type="text/markdown" size_bytes="10" />',
      ].join("\n"),
    );
    expect(refs).toEqual(["docs/plan.md", "/tmp/uploads/report.md", "/tmp/out.txt"]);
    expect(toolInputPaths({ path: "/tmp/draft.md", content: "hi" })).toEqual(["/tmp/draft.md"]);
    expect(toolInputPaths({ file_path: "/tmp/edited.ts" })).toEqual(["/tmp/edited.ts"]);
  });
});
