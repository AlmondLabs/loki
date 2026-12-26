import { createHash } from "node:crypto";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { BunInstalls, checksumOf, installBun, pickBunAsset, type BunInstallHost } from "../desktop/bun-install.ts";
import type { PageOs } from "../desktop/env.ts";

const ZIP = new TextEncoder().encode("the bun zip");
const sums = (bytes: Uint8Array, file = "bun-darwin-aarch64.zip") => `${createHash("sha256").update(bytes).digest("hex")}  ${file}\nabc  other\n`;

function fakeHost(os: PageOs, opts: { arch?: string; body?: Uint8Array; sums?: string; exit?: number | null; changeOnDisk?: boolean } = {}) {
  const ran: string[][] = [];
  const placed: Array<{ from: string; to: string }> = [];
  const written = new Map<string, Uint8Array>();
  const removed: string[] = [];
  const fetched: string[] = [];
  const body = opts.body ?? ZIP;
  const asset = pickBunAsset(os, opts.arch) ?? "bun-darwin-aarch64.zip";
  const host: BunInstallHost = {
    os,
    arch: opts.arch,
    home: os === "windows" ? "C:\\Users\\someone" : "/Users/someone",
    fetch: (url) => {
      fetched.push(url);
      if (url.endsWith("SHASUMS256.txt")) {
        const res = new Response(opts.sums ?? sums(body, asset));
        Object.defineProperty(res, "url", { value: "https://github.com/oven-sh/bun/releases/download/bun-v1.5.0/SHASUMS256.txt" });
        return Promise.resolve(res);
      }
      return Promise.resolve(new Response(new Blob([new Uint8Array(body)])));
    },
    folder: () => Promise.resolve("/private/loki-bun-1"),
    write: (file, bytes) => {
      written.set(file, opts.changeOnDisk ? new TextEncoder().encode("swapped") : bytes);
      return Promise.resolve();
    },
    read: (file) => Promise.resolve(written.get(file) ?? new Uint8Array()),
    remove: (folder) => {
      removed.push(folder);
      return Promise.resolve();
    },
    run: (command, args) => {
      ran.push([command, ...args]);
      return Promise.resolve(opts.exit === undefined ? 0 : opts.exit);
    },
    place: (extractedBin, binDir) => {
      placed.push({ from: extractedBin, to: binDir });
    },
    log: () => {},
  };
  return { host, ran, placed, removed, fetched };
}

describe("choosing Bun's release archive", () => {
  test("picks the matching OS and architecture, and returns null on Linux", () => {
    expect(pickBunAsset("macos", "arm64")).toBe("bun-darwin-aarch64.zip");
    expect(pickBunAsset("macos", "x64")).toBe("bun-darwin-x64.zip");
    expect(pickBunAsset("windows", "x64")).toBe("bun-windows-x64.zip");
    expect(pickBunAsset("windows", "arm64")).toBe("bun-windows-aarch64.zip");
    expect(pickBunAsset("linux", "x64")).toBeNull();
  });

  test("the checksum is the one listed for that file", () => {
    expect(checksumOf(sums(ZIP), "bun-darwin-aarch64.zip")).toBe(createHash("sha256").update(ZIP).digest("hex"));
    expect(checksumOf("abc  bun-darwin-aarch64.zip", "bun-darwin-aarch64.zip")).toBeNull();
  });
});

describe("installing Bun", () => {
  test("the Mac downloads from the redirected release tag, checks SHA-256, unpacks, places bun, and removes the temp folder", async () => {
    const { host, ran, placed, removed, fetched } = fakeHost("macos", { arch: "arm64" });
    expect(await installBun(host)).toEqual({ kind: "installed" });
    expect(fetched).toContain("https://github.com/oven-sh/bun/releases/download/bun-v1.5.0/bun-darwin-aarch64.zip");
    expect(ran).toEqual([["unzip", "-q", "-o", join("/private/loki-bun-1", "bun-darwin-aarch64.zip"), "-d", join("/private/loki-bun-1", "unpacked")]]);
    expect(placed).toEqual([{ from: join("/private/loki-bun-1", "unpacked", "bun-darwin-aarch64", "bun"), to: join("/Users/someone", ".bun", "bin") }]);
    expect(removed).toEqual(["/private/loki-bun-1"]);
  });

  test("Windows unpacks with PowerShell Expand-Archive and places bun.exe", async () => {
    const { host, ran, placed } = fakeHost("windows", { arch: "x64" });
    expect(await installBun(host)).toEqual({ kind: "installed" });
    expect(ran[0]?.[0]).toBe("powershell.exe");
    expect(placed).toEqual([{ from: join("/private/loki-bun-1", "unpacked", "bun-windows-x64", "bun.exe"), to: join("C:\\Users\\someone", ".bun", "bin") }]);
  });

  test("a download that does not match the checksum unpacks nothing", async () => {
    const { host, ran, placed } = fakeHost("macos", { arch: "arm64", sums: sums(new TextEncoder().encode("something else")) });
    expect(await installBun(host)).toEqual({ kind: "failed", message: "bun-darwin-aarch64.zip did not match Bun's checksum" });
    expect(ran).toEqual([]);
    expect(placed).toEqual([]);
  });

  test("a file that changes on disk before it unpacks is not unpacked", async () => {
    const { host, ran, placed, removed } = fakeHost("macos", { arch: "arm64", changeOnDisk: true });
    expect(await installBun(host)).toEqual({ kind: "failed", message: "bun-darwin-aarch64.zip changed before it was unpacked" });
    expect(ran).toEqual([]);
    expect(placed).toEqual([]);
    expect(removed).toEqual(["/private/loki-bun-1"]);
  });

  test("a failed download says so and unpacks nothing", async () => {
    const { host, ran } = fakeHost("macos", { arch: "arm64" });
    host.fetch = () => Promise.reject(new Error("offline"));
    expect(await installBun(host)).toEqual({ kind: "failed", message: "loki could not install Bun: Error: offline" });
    expect(ran).toEqual([]);
  });

  test("Linux returns failed because Bun installs from bun.sh", async () => {
    const { host, fetched } = fakeHost("linux", { arch: "x64" });
    expect(await installBun(host)).toEqual({ kind: "failed", message: "Bun is installed from bun.sh on Linux" });
    expect(fetched).toEqual([]);
  });

  test("a second Install Bun while one is running joins the first", async () => {
    const { host, fetched } = fakeHost("macos", { arch: "arm64" });
    const installs = new BunInstalls(host);
    const [a, b] = await Promise.all([installs.install(), installs.install()]);
    expect(a).toBe(b);
    expect(fetched.filter((u) => u.endsWith("bun-darwin-aarch64.zip"))).toHaveLength(1);
  });
});
