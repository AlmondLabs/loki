import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";
import { sanitizeFilename } from "../core/filename.ts";
import { imageExtForMime, mimeTypeForPath } from "../core/mime.ts";
import { inChatFolder } from "../mod/google-tools/core.ts";
import { confinePath, isPathInside } from "../mod/path-guard.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe("core/mime", () => {
  test("resolves MIME types by extension across separators and falls back to octet-stream", () => {
    expect(mimeTypeForPath("/a/b/report.PDF")).toBe("application/pdf");
    expect(mimeTypeForPath("C:\\dir\\photo.heic")).toBe("image/heic");
    expect(mimeTypeForPath("/a.b/noext")).toBe("application/octet-stream");
    expect(mimeTypeForPath("notes.md")).toBe("text/markdown");
    expect(mimeTypeForPath("data.csv")).toBe("text/csv");
    expect(mimeTypeForPath("toString")).toBe("application/octet-stream");
  });

  test("normalizes image MIME types with parameters and honors allowSvg", () => {
    expect(imageExtForMime("image/jpeg; charset=utf-8")).toBe("jpg");
    expect(imageExtForMime("image/pjpeg")).toBe("jpg");
    expect(imageExtForMime("image/svg+xml")).toBeNull();
    expect(imageExtForMime("image/svg+xml", { allowSvg: true })).toBe("svg");
    expect(imageExtForMime("application/pdf")).toBeNull();
  });
});

describe("core/filename", () => {
  test("strips Windows-forbidden and control chars, leading dots, and preserves extensions when truncating", () => {
    expect(sanitizeFilename('a\u0000b<c>:d|e?f*"g.txt')).toBe("abcdefg.txt");
    expect(sanitizeFilename("...hidden")).toBe("hidden");
    expect(sanitizeFilename("foo..bar.pdf")).toBe("foo_bar.pdf");
    expect(sanitizeFilename("", { fallback: "attachment" })).toBe("attachment");
    const long = `${"a".repeat(200)}.pdf`;
    const out = sanitizeFilename(long, { maxLength: 64 });
    expect(out.length).toBe(64);
    expect(out.endsWith(".pdf")).toBe(true);
  });
});

describe("mod/path-guard", () => {
  test("isPathInside blocks traversal while allowing ..foo filenames inside root", () => {
    const root = makeTempDir("loki-guard-");
    expect(isPathInside(root, root, { allowRoot: false })).toBe(false);
    expect(isPathInside(root, root, { allowRoot: true })).toBe(true);
    expect(isPathInside(root, join(root, "..foo"))).toBe(true);
    expect(isPathInside(root, join(root, "..", "other"))).toBe(false);
  });

  test("confinePath blocks escaping symlinks and dangling symlinks while allowing nested new directories", () => {
    const root = makeTempDir("loki-confine-root-");
    const outside = makeTempDir("loki-confine-out-");
    const secretFile = join(outside, "secret.txt");
    writeFileSync(secretFile, "secret");

    const fileLink = join(root, "escape.txt");
    symlinkSync(secretFile, fileLink);
    expect(confinePath(root, "escape.txt")).toBeNull();
    expect(() => inChatFolder({ cwd: root }, "escape.txt")).toThrow(/outside this chat's folder/);

    const dirLink = join(root, "out-dir");
    symlinkSync(outside, dirLink);
    expect(confinePath(root, join("out-dir", "new-file.txt"))).toBeNull();

    const danglingLink = join(root, "dangling.txt");
    symlinkSync(join(outside, "missing.txt"), danglingLink);
    expect(confinePath(root, "dangling.txt")).toBeNull();

    const sub = join("nested", "deep", "note.md");
    expect(confinePath(root, sub)).toBe(join(root, sub));

    mkdirSync(join(root, "real"));
    const safeFile = join(root, "real", "ok.txt");
    writeFileSync(safeFile, "ok");
    expect(confinePath(root, join("real", "ok.txt"))).toBe(safeFile);

    const nonexistentRoot = join(outside, "not-created-yet");
    expect(confinePath(nonexistentRoot, "a.txt")).toBe(join(nonexistentRoot, "a.txt"));
  });
});
