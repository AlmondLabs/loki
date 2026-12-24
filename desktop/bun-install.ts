import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, createReadStream, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { PageOs } from "./env.ts";

const RELEASE_BASE = "https://github.com/oven-sh/bun/releases/latest/download";

export function pickBunAsset(os: PageOs, arch: string = process.arch): string | null {
  if (os === "linux") return null;
  if (os === "macos") return arch === "x64" ? "bun-darwin-x64.zip" : "bun-darwin-aarch64.zip";
  return arch === "arm64" ? "bun-windows-aarch64.zip" : "bun-windows-x64.zip";
}

export function checksumOf(sums: string, file: string): string | null {
  for (const line of sums.split("\n")) {
    const [hash, name] = line.trim().split(/\s+/);
    if (name === file && hash && /^[0-9a-f]{64}$/.test(hash)) return hash;
  }
  return null;
}

export type InstallOutcome = { kind: "installed" } | { kind: "opened" } | { kind: "cancelled" } | { kind: "failed"; message: string };

export interface BunInstallHost {
  os: PageOs;
  arch?: string;
  home: string;
  fetch: (url: string) => Promise<Response>;
  folder: () => Promise<string>;
  write: (file: string, bytes: Uint8Array) => Promise<void>;
  read: (file: string) => Promise<Uint8Array>;
  writeStream?: (file: string, response: Response) => Promise<string>;
  sha256File?: (file: string) => Promise<string>;
  remove: (folder: string) => Promise<void>;
  run: (command: string, args: string[]) => Promise<number | null>;
  place: (extractedBin: string, binDir: string) => void;
  log: (line: string) => void;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function releaseDirFrom(responseUrl: string | undefined): string {
  if (!responseUrl) return RELEASE_BASE;
  const slash = responseUrl.lastIndexOf("/");
  return slash > "https://".length ? responseUrl.slice(0, slash) : RELEASE_BASE;
}

async function downloadAndVerify(h: BunInstallHost, asset: string): Promise<{ folder: string; zip: string; releaseDir: string } | InstallOutcome> {
  const sumsRes = await h.fetch(`${RELEASE_BASE}/SHASUMS256.txt`);
  if (!sumsRes.ok) return { kind: "failed", message: `GitHub answered ${sumsRes.status} for Bun's SHASUMS256.txt` };
  const releaseDir = releaseDirFrom(sumsRes.url);
  const expected = checksumOf(await sumsRes.text(), asset);
  if (!expected) return { kind: "failed", message: `Bun's SHASUMS256.txt lists no checksum for ${asset}` };
  const response = await h.fetch(`${releaseDir}/${asset}`);
  if (!response.ok) return { kind: "failed", message: `GitHub answered ${response.status} for ${asset}` };
  const folder = await h.folder();
  try {
    const zip = join(folder, asset);
    if (h.writeStream && response.body) {
      const actual = await h.writeStream(zip, response);
      if (actual !== expected) {
        await h.remove(folder).catch(() => {});
        return { kind: "failed", message: `${asset} did not match Bun's checksum` };
      }
    } else {
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (sha256(bytes) !== expected) {
        await h.remove(folder).catch(() => {});
        return { kind: "failed", message: `${asset} did not match Bun's checksum` };
      }
      await h.write(zip, bytes);
    }
    const verifyRes = await h.fetch(`${releaseDir}/SHASUMS256.txt`);
    const verifyExpected = checksumOf(await verifyRes.text(), asset);
    const actual = h.sha256File ? await h.sha256File(zip) : sha256(await h.read(zip));
    if (!verifyExpected || actual !== verifyExpected) {
      await h.remove(folder).catch(() => {});
      return { kind: "failed", message: `${asset} changed before it was unpacked` };
    }
    return { folder, zip, releaseDir };
  } catch (error) {
    await h.remove(folder).catch(() => {});
    throw error;
  }
}

/**
 * Download the latest official Bun release archive for this system, verify its SHA-256 against the release's
 * SHASUMS256.txt before unpacking, and place `bun` and `bunx` in `~/.bun/bin`.
 */
export async function installBun(h: BunInstallHost): Promise<InstallOutcome> {
  const asset = pickBunAsset(h.os, h.arch);
  if (!asset) return { kind: "failed", message: "Bun is installed from bun.sh on Linux" };
  let folder: string | null = null;
  try {
    const got = await downloadAndVerify(h, asset);
    if ("kind" in got) return got;
    folder = got.folder;
    const stage = join(folder, "unpacked");
    h.log(`unpacking ${asset}`);
    const code =
      h.os === "macos"
        ? await h.run("unzip", ["-q", "-o", got.zip, "-d", stage])
        : await h.run("powershell.exe", [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `Expand-Archive -LiteralPath '${got.zip.replaceAll("'", "''")}' -DestinationPath '${stage.replaceAll("'", "''")}' -Force`,
          ]);
    if (code !== 0) return { kind: "failed", message: `could not unpack ${asset} (${code ?? "no exit code"})` };
    const stem = basename(asset, ".zip");
    const exe = h.os === "windows" ? "bun.exe" : "bun";
    const binDir = join(h.home, ".bun", "bin");
    h.place(join(stage, stem, exe), binDir);
    return { kind: "installed" };
  } catch (error) {
    return { kind: "failed", message: `loki could not install Bun: ${String(error)}` };
  } finally {
    if (folder) await h.remove(folder).catch(() => {});
  }
}

export function machineBunInstallHost(os: PageOs, home: string, log: (line: string) => void): BunInstallHost {
  return {
    os,
    home,
    fetch: (url) => fetch(url, { signal: AbortSignal.timeout(10 * 60_000) }),
    folder: () => mkdtemp(join(tmpdir(), "loki-bun-")),
    write: (file, bytes) => writeFile(file, bytes, { mode: 0o600 }),
    read: (file) => readFile(file),
    writeStream: async (file, response) => {
      const handle = await open(file, "w", 0o600);
      const hash = createHash("sha256");
      try {
        for await (const chunk of response.body ?? []) {
          hash.update(chunk);
          await handle.write(chunk);
        }
        return hash.digest("hex");
      } finally {
        await handle.close();
      }
    },
    sha256File: (file) =>
      new Promise((resolve, reject) => {
        const hash = createHash("sha256");
        const stream = createReadStream(file);
        stream.on("data", (chunk) => hash.update(chunk));
        stream.on("error", reject);
        stream.on("end", () => resolve(hash.digest("hex")));
      }),
    remove: (folder) => rm(folder, { recursive: true, force: true }),
    run: (command, args) =>
      new Promise((resolve) => {
        const child = spawn(command, args, { stdio: "ignore", windowsHide: true });
        child.once("error", () => resolve(null));
        child.once("exit", (code) => resolve(code));
      }),
    place: (extractedBin, binDir) => {
      mkdirSync(binDir, { recursive: true });
      const exe = os === "windows" ? "bun.exe" : "bun";
      const bunx = os === "windows" ? "bunx.exe" : "bunx";
      const dest = join(binDir, exe);
      const link = join(binDir, bunx);
      copyFileSync(extractedBin, dest);
      if (os !== "windows") chmodSync(dest, 0o755);
      rmSync(link, { force: true });
      if (os === "windows") copyFileSync(dest, link);
      else symlinkSync("bun", link);
    },
    log,
  };
}

export class BunInstalls {
  private running: Promise<InstallOutcome> | null = null;
  private readonly host: BunInstallHost;

  constructor(host: BunInstallHost) {
    this.host = host;
  }

  install(): Promise<InstallOutcome> {
    this.running ??= installBun(this.host).finally(() => {
      this.running = null;
    });
    return this.running;
  }
}
