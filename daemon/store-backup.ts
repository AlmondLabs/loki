import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export function copyStore(db: Database, file: string, dir: string): string {
  const copy = join(dir, basename(file));
  if (existsSync(copy)) return copy;
  mkdirSync(dir, { recursive: true });
  const stmt = db.prepare("VACUUM INTO ?");
  try {
    stmt.run(copy);
  } finally {
    stmt.finalize();
  }
  return copy;
}

export function backupBeforeMigration(file: string, current: number, now = new Date()): string | null {
  if (!existsSync(file)) return null;
  // Outside (SQLite): opening a WAL-mode store with `{ readonly: true }` fails with SQLITE_CANTOPEN (14) when `-shm`
  // is absent (such as after a clean close that unlinked sidecars); open existing read-write so SQLite can map `-shm`
  // and run `VACUUM INTO ?` without modifying the store.
  const db = new Database(file, { create: false });
  try {
    const tableStmt = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'durable_schema'");
    const table = tableStmt.get();
    tableStmt.finalize();
    if (!table) return null;
    const versionStmt = db.prepare("SELECT version FROM durable_schema WHERE singleton = 1");
    const row = versionStmt.get() as { version: number } | null;
    versionStmt.finalize();
    const version = row?.version ?? 0;
    if (version >= current) return null;
    return copyStore(db, file, join(dirname(file), `backup-schema-${version}-${now.toISOString().slice(0, 10)}`));
  } finally {
    // Pass true so bun:sqlite closes synchronously instead of deferring handle release on Windows.
    db.close(true);
  }
}
