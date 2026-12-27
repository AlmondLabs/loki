import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { applySqliteMigrations, CURRENT_SQLITE_SCHEMA_VERSION, SQLITE_MIGRATIONS } from "@earendil-works/pi-durable/storage/sqlite";
import { openBunSqliteDatabase } from "../daemon/kernel/bun-sqlite.ts";
import { StoreManager } from "../daemon/kernel/stores.ts";
import { backupBeforeMigration } from "../daemon/store-backup.ts";
import { trialRegistry } from "./trial-registry.ts";

const ctx = BACKGROUND_CONTEXT;
const day = new Date("2026-10-26T12:00:00Z");

async function storeAtVersion1(file: string): Promise<void> {
  const db = await openBunSqliteDatabase(file);
  await applySqliteMigrations(db, SQLITE_MIGRATIONS.slice(0, 1));
  await db.close();
}
const versionOf = (file: string): number => {
  const db = new Database(file, { readonly: true });
  try {
    const stmt = db.prepare<{ version: number }>("SELECT version FROM durable_schema WHERE singleton = 1");
    try {
      const row = stmt.get();
      if (!row) throw new Error("expected schema row");
      return row.version;
    } finally {
      stmt.finalize();
    }
  } finally {
    db.close(true);
  }
};

test("a store on an older schema is copied before it migrates; the copy stays as it was, and is made once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loki-backup-"));
  try {
    const file = join(dir, "agent-local-a.sqlite");
    await storeAtVersion1(file);
    expect(CURRENT_SQLITE_SCHEMA_VERSION).toBeGreaterThan(1);
    const copy = backupBeforeMigration(file, CURRENT_SQLITE_SCHEMA_VERSION, day);
    expect(copy).toBe(join(dir, "backup-schema-1-2026-10-26", "agent-local-a.sqlite"));
    if (!copy) throw new Error("expected backup copy");
    expect(versionOf(copy)).toBe(1);
    expect(backupBeforeMigration(file, CURRENT_SQLITE_SCHEMA_VERSION, day)).toBe(copy);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a store already on the current schema, a missing file, and a file pi-durable never set up are not copied", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loki-backup-"));
  try {
    const file = join(dir, "s.sqlite");
    await storeAtVersion1(file);
    expect(backupBeforeMigration(file, 1, day)).toBeNull();
    expect(backupBeforeMigration(join(dir, "none.sqlite"), CURRENT_SQLITE_SCHEMA_VERSION, day)).toBeNull();
    const other = join(dir, "other.sqlite");
    new Database(other).close(true);
    expect(backupBeforeMigration(other, CURRENT_SQLITE_SCHEMA_VERSION, day)).toBeNull();
    expect(existsSync(join(dir, "backup-schema-1-2026-10-26"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the daemon's store manager copies a version-1 store, then pi-durable migrates it and it works", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loki-backup-"));
  const reports: string[] = [];
  const stores = new StoreManager(dir, { models: createModels(), registry: trialRegistry() }, ctx, (m) => reports.push(m));
  try {
    const file = stores.file("agent-local-a");
    await storeAtVersion1(file);
    const store = await stores.get("agent-local-a");
    await store.createChat("c1", { title: "kept" }, ctx);
    expect(versionOf(file)).toBe(CURRENT_SQLITE_SCHEMA_VERSION);
    expect(reports.length).toBe(1);
    expect(reports[0]).toMatch(/copied to .*backup-schema-1-.*agent-local-a\.sqlite before pi-durable migrates it/);
    const copy = /copied to (.*) before/.exec(reports[0])?.[1] ?? "";
    expect(versionOf(copy)).toBe(1);
    expect(existsSync(join(dir, "migrations.json"))).toBe(false);
  } finally {
    await stores.closeAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a WAL-mode store without -wal or -shm sidecars still opens for backup check and migration copy", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loki-backup-"));
  try {
    const file = join(dir, "agent-local-a.sqlite");
    await storeAtVersion1(file);
    rmSync(`${file}-wal`, { force: true });
    rmSync(`${file}-shm`, { force: true });
    expect(backupBeforeMigration(file, 1, day)).toBeNull();
    rmSync(`${file}-wal`, { force: true });
    rmSync(`${file}-shm`, { force: true });
    const copy = backupBeforeMigration(file, CURRENT_SQLITE_SCHEMA_VERSION, day);
    expect(copy).toBe(join(dir, "backup-schema-1-2026-10-26", "agent-local-a.sqlite"));
    if (!copy) throw new Error("expected backup copy");
    expect(versionOf(copy)).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
