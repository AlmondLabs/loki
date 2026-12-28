import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Run } from "../daemon/image-shrink.ts";
import { shrinkStoreImages } from "../daemon/store-images.ts";

const big = Buffer.alloc(400 * 1024, 7).toString("base64");
const small = Buffer.alloc(10 * 1024, 7).toString("base64");
const shrunkBytes = Buffer.from("tiny jpeg");

const sips: Run = (_file, args) => {
  if (args[0] === "-g") return Promise.resolve("pixelWidth: 3000\npixelHeight: 2000\n");
  writeFileSync(args[args.length - 1], shrunkBytes);
  return Promise.resolve("");
};

const toolResult = (images: Array<{ data: string; mimeType: string }>) =>
  JSON.stringify({
    kind: "pi.tool-result",
    model: [{ role: "toolResult", toolName: "view_image", content: [{ type: "text", text: "[Image]" }, ...images.map((i) => ({ type: "image", ...i }))] }],
  });
const pasted = JSON.stringify({ kind: "pi.user", model: [{ role: "user", content: [{ type: "image", data: big, mimeType: "image/png" }] }] });

function store(): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), "loki-shrink-test-"));
  const file = join(dir, "agent.sqlite");
  const db = new Database(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("CREATE TABLE entries (id INTEGER PRIMARY KEY, record TEXT NOT NULL)");
  const insert = db.prepare("INSERT INTO entries (id, record) VALUES (?, ?)");
  try {
    insert.run(1, toolResult([{ data: big, mimeType: "image/png" }]));
    insert.run(2, toolResult([{ data: small, mimeType: "image/png" }]));
    insert.run(3, toolResult([{ data: big, mimeType: "image/gif" }]));
    insert.run(4, pasted);
  } finally {
    insert.finalize();
  }
  db.close(true);
  return { dir, file };
}

const records = (file: string): string[] => {
  const db = new Database(file, { readonly: true });
  try {
    const stmt = db.prepare("SELECT record FROM entries ORDER BY id");
    try {
      return (stmt.all() as Array<{ record: string }>).map((r) => r.record);
    } finally {
      stmt.finalize();
    }
  } finally {
    db.close(true);
  }
};

test("the report counts only a large tool-result picture, and without apply the store is not changed", async () => {
  const { dir, file } = store();
  try {
    const before = records(file);
    const report = await shrinkStoreImages(file, { apply: false, backupDir: join(dir, "backup"), run: sips, platform: "darwin" });
    expect(report.pictures).toBe(1);
    expect(report.before).toBe(big.length);
    expect(report.after).toBe(shrunkBytes.toString("base64").length);
    expect(report.backup).toBeNull();
    expect(records(file)).toEqual(before);
    expect(existsSync(join(dir, "backup"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dry run reads a WAL-mode store even when -wal and -shm sidecars are absent", async () => {
  const { dir, file } = store();
  try {
    rmSync(`${file}-wal`, { force: true });
    rmSync(`${file}-shm`, { force: true });
    const report = await shrinkStoreImages(file, { apply: false, backupDir: join(dir, "backup"), run: sips, platform: "darwin" });
    expect(report.pictures).toBe(1);
    expect(report.backup).toBeNull();
    expect(existsSync(join(dir, "backup"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("apply copies the store first, then shrinks the large picture and leaves the rest byte for byte", async () => {
  const { dir, file } = store();
  try {
    const before = records(file);
    const report = await shrinkStoreImages(file, { apply: true, backupDir: join(dir, "backup"), run: sips, platform: "darwin" });
    expect(report.backup).toBe(join(dir, "backup", "agent.sqlite"));
    if (!report.backup) throw new Error("expected backup path");
    expect(records(report.backup)).toEqual(before);
    const after = records(file);
    const image = (JSON.parse(after[0]) as { model: Array<{ content: Array<{ type: string; data?: string; mimeType?: string }> }> }).model[0].content[1];
    expect(image.data).toBe(shrunkBytes.toString("base64"));
    expect(image.mimeType).toBe("image/jpeg");
    expect(after.slice(1)).toEqual(before.slice(1));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("off macOS, or when the shrink fails, nothing changes", async () => {
  const { dir, file } = store();
  try {
    const before = records(file);
    const elsewhere = await shrinkStoreImages(file, { apply: true, backupDir: join(dir, "backup"), run: sips, platform: "linux" });
    expect(elsewhere.pictures).toBe(0);
    const failing: Run = () => Promise.reject(new Error("sips failed"));
    const failed = await shrinkStoreImages(file, { apply: true, backupDir: join(dir, "backup"), run: failing, platform: "darwin" });
    expect(failed.pictures).toBe(0);
    expect(records(file)).toEqual(before);
    expect(existsSync(join(dir, "backup"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("while loki holds the lock the command stops, reading and writing nothing", async () => {
  const { dir, file } = store();
  const holder = spawn(process.execPath, ["-e", 'console.log("up"); setInterval(() => {}, 60_000);', "--", "--loki-daemon", "--dir", dir], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  try {
    await new Promise<void>((resolve, reject) => {
      let out = "";
      holder.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString();
        if (out.includes("up")) resolve();
      });
      holder.once("error", reject);
      holder.once("exit", (code) => reject(new Error(`lock holder exited early (${code ?? "signal"})`)));
    });
    if (holder.pid === undefined) throw new Error("expected a pid for the lock holder");
    mkdirSync(join(dir, "stores"));
    writeFileSync(join(dir, "stores", "agent.sqlite"), "");
    writeFileSync(join(dir, "daemon.lock"), String(holder.pid));
    const script = join(import.meta.dirname, "..", "scripts", "shrink-images.ts");
    const r = spawnSync(process.execPath, [script, "--apply", "--dir", dir], { encoding: "utf8" });
    if (process.platform !== "darwin") {
      expect(r.status).toBe(0);
      return;
    }
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/loki is running/);
    expect(existsSync(join(dir, "stores", `backup-${new Date().toISOString().slice(0, 10)}`))).toBe(false);
    expect(existsSync(file)).toBe(true);
  } finally {
    holder.kill();
    if (holder.exitCode === null && holder.signalCode === null) await new Promise<void>((resolve) => holder.once("exit", () => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});
