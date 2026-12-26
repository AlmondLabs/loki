import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterAll, describe, expect, test } from "bun:test";
import { OutsideFiles, outsideFileRoute, safeFilename } from "../mod/outside-files.ts";

const dirs: string[] = [];
const makeDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "loki-outside-files-"));
  dirs.push(dir);
  return dir;
};

afterAll(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function runRoute(
  route: ReturnType<typeof outsideFileRoute>,
  path: string,
  opts: { method?: string; headers?: Record<string, string> } = {},
): Promise<{ handled: boolean; status: number; headers: Record<string, string>; body: Buffer }> {
  return new Promise((resolve) => {
    const req = Object.assign(new EventEmitter(), {
      method: opts.method ?? "GET",
      url: path,
      headers: opts.headers ?? {},
    }) as unknown as IncomingMessage;
    const chunks: Buffer[] = [];
    let status = 200;
    const headers: Record<string, string> = {};
    const writable = new Writable({
      write(chunk: Uint8Array | string, _enc, cb) {
        chunks.push(Buffer.from(chunk));
        cb();
      },
    });
    const res = Object.assign(writable, {
      writeHead(code: number, hdrs?: Record<string, string>) {
        status = code;
        if (hdrs) for (const [k, v] of Object.entries(hdrs)) headers[k.toLowerCase()] = v;
        return res;
      },
    });
    res.on("finish", () => resolve({ handled: true, status, headers, body: Buffer.concat(chunks) }));
    const handled = route(req, res as unknown as ServerResponse, new URL(path, "http://127.0.0.1"));
    if (!handled) resolve({ handled: false, status: 404, headers, body: Buffer.alloc(0) });
  });
}

describe("safeFilename", () => {
  test("strips directories, traversal, control characters, and leading dots while keeping extension", () => {
    expect(safeFilename("../../etc/passwd")).toBe("passwd");
    expect(safeFilename("C:\\Users\\bob\\..secret\x00.pdf")).toBe("secret.pdf");
    expect(safeFilename("foo..bar\x00.pdf")).toBe("foo_bar.pdf");
    expect(safeFilename("...hidden")).toBe("hidden");
    expect(safeFilename("")).toBe("attachment");
    const long = `${"a".repeat(150)}.tar.gz`;
    const safe = safeFilename(long);
    expect(safe.length).toBeLessThanOrEqual(120);
    expect(safe.endsWith(".gz")).toBe(true);
  });
});

describe("OutsideFiles cache", () => {
  test("deduplicates concurrent prepares, caches on disk, and enforces file size cap", async () => {
    const dir = makeDir();
    let clock = 1_000_000;
    const store = new OutsideFiles({ dir, now: () => clock, maxBytes: 1024 });
    let fetches = 0;
    const loader = async () => {
      fetches += 1;
      await Promise.resolve();
      return { data: Buffer.from("hello pdf"), name: "../report.pdf", mimeType: "application/pdf; charset=utf-8" };
    };
    const [a, b] = await Promise.all([store.prepare("k1", loader), store.prepare("k1", loader)]);
    expect(fetches).toBe(1);
    expect(a).toEqual(b);
    expect(a.name).toBe("../report.pdf");
    expect(a.mime_type).toBe("application/pdf");
    expect(a.size).toBe(9);
    expect(existsSync(a.local_path ?? "")).toBe(true);
    expect(readFileSync(a.local_path ?? "", "utf8")).toBe("hello pdf");

    const c = await store.prepare("k1", loader);
    expect(fetches).toBe(1);
    expect(c.key).toBe(a.key);

    await expect(
      store.prepare("k2", () => Promise.resolve({ data: Buffer.alloc(2048), name: "huge.bin", mimeType: "application/octet-stream" })),
    ).rejects.toThrow("larger than");

    clock += 1;
  });

  test("prunes expired and oldest entries when exceeding maxCacheBytes", async () => {
    const dir = makeDir();
    let clock = 10_000;
    const store = new OutsideFiles({ dir, now: () => clock, maxCacheBytes: 15, ttlMs: 1_000 });
    const f1 = await store.prepare("a", () => Promise.resolve({ data: Buffer.from("12345678"), name: "a.txt", mimeType: "text/plain" }));
    clock += 100;
    const f2 = await store.prepare("b", () => Promise.resolve({ data: Buffer.from("12345678"), name: "b.txt", mimeType: "text/plain" }));
    clock += 100;
    const f3 = await store.prepare("c", () => Promise.resolve({ data: Buffer.from("12345678"), name: "c.txt", mimeType: "text/plain" }));
    store.prune(f3.key);
    expect(existsSync(join(dir, f1.key))).toBe(false);
    expect(existsSync(join(dir, f2.key))).toBe(true);
    expect(existsSync(join(dir, f3.key))).toBe(true);

    clock += 2_000;
    store.prune();
    expect(existsSync(join(dir, f2.key))).toBe(false);
    expect(existsSync(join(dir, f3.key))).toBe(false);
  });

  test("stageLocal caches local files up to maxBytes and returns null when oversized", async () => {
    const dir = makeDir();
    const srcDir = makeDir();
    const pdf = join(srcDir, "resume.pdf");
    writeFileSync(pdf, "%PDF-1.4\nhello", "utf8");
    const big = join(srcDir, "huge.pdf");
    writeFileSync(big, Buffer.alloc(64));

    const store = new OutsideFiles({ dir, maxBytes: 32 });
    const first = await store.stageLocal(pdf, { name: "resume.pdf", mimeType: "application/pdf", size: 14, mtimeMs: 1234 });
    expect(first).not.toBeNull();
    expect(first?.mime_type).toBe("application/pdf");
    expect(readFileSync(first?.local_path ?? "", "utf8")).toBe("%PDF-1.4\nhello");

    const second = await store.stageLocal(pdf, { name: "resume.pdf", mimeType: "application/pdf", size: 14, mtimeMs: 1234 });
    expect(second?.key).toBe(first?.key);

    const tooBig = await store.stageLocal(big, { name: "huge.pdf", mimeType: "application/pdf", size: 64, mtimeMs: 1234 });
    expect(tooBig).toBeNull();
  });
});

describe("outsideFileRoute", () => {
  test("enforces auth, validates keys, sets security headers, and neutralizes scriptable files", async () => {
    const dir = makeDir();
    const store = new OutsideFiles({ dir });
    const route = outsideFileRoute({
      prefix: "/outside-files/",
      dir,
      authorize: (_req, url) => ({ ok: url.searchParams.get("t") === "ok" }),
      denied: 403,
    });

    const img = await store.prepare("img", () => Promise.resolve({ data: Buffer.from("pngdata"), name: "shot.png", mimeType: "image/png" }));
    const svg = await store.prepare("svg", () =>
      Promise.resolve({ data: Buffer.from("<svg onload=alert(1)></svg>"), name: "bad.svg", mimeType: "image/svg+xml" }),
    );
    const html = await store.prepare("html", () =>
      Promise.resolve({ data: Buffer.from("<script>alert(1)</script>"), name: "page.html", mimeType: "text/html" }),
    );
    const pdf = await store.prepare("pdf", () => Promise.resolve({ data: Buffer.from("%PDF-1.4"), name: "doc.pdf", mimeType: "application/pdf" }));

    expect((await runRoute(route, `/outside-files/${img.key}`)).status).toBe(403);
    expect((await runRoute(route, "/outside-files/not-a-key?t=ok")).status).toBe(404);
    expect((await runRoute(route, `/outside-files/${"f".repeat(32)}?t=ok`)).status).toBe(404);
    expect((await runRoute(route, "/other-route")).handled).toBe(false);

    const imgRes = await runRoute(route, `/outside-files/${img.key}?t=ok`);
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers["content-type"]).toBe("image/png");
    expect(imgRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(imgRes.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
    expect(imgRes.headers["content-disposition"]).toBeUndefined();
    expect(imgRes.body.toString("utf8")).toBe("pngdata");

    const dlRes = await runRoute(route, `/outside-files/${img.key}?t=ok&download=1`);
    expect(dlRes.headers["content-disposition"]).toContain("attachment;");

    const pdfRes = await runRoute(route, `/outside-files/${pdf.key}?t=ok`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers["content-type"]).toBe("application/pdf");
    expect(pdfRes.headers["content-security-policy"]).toBe("default-src 'none'");
    expect(pdfRes.headers["content-disposition"]).toBeUndefined();

    for (const active of [svg, html]) {
      const res = await runRoute(route, `/outside-files/${active.key}?t=ok`);
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toBe("application/octet-stream");
      expect(res.headers["content-disposition"]).toContain("attachment;");
      expect(res.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
    }
  });

  test("supports byte ranges for media streaming and rejects invalid ranges", async () => {
    const dir = makeDir();
    const store = new OutsideFiles({ dir });
    const route = outsideFileRoute({
      prefix: "/outside-files/",
      dir,
      authorize: (_req, url) => ({ ok: url.searchParams.get("t") === "ok" }),
      denied: 403,
    });
    const media = await store.prepare("audio", () => Promise.resolve({ data: Buffer.from("0123456789"), name: "clip.mp3", mimeType: "audio/mpeg" }));

    const part = await runRoute(route, `/outside-files/${media.key}?t=ok`, { headers: { range: "bytes=2-5" } });
    expect(part.status).toBe(206);
    expect(part.headers["content-range"]).toBe("bytes 2-5/10");
    expect(part.headers["content-length"]).toBe("4");
    expect(part.body.toString("utf8")).toBe("2345");

    const bad = await runRoute(route, `/outside-files/${media.key}?t=ok`, { headers: { range: "bytes=99-100" } });
    expect(bad.status).toBe(416);
  });
});
