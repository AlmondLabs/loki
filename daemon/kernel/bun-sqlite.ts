import { Database, type Statement } from "bun:sqlite";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { validateSqliteSchemaPrefix, type SqliteDatabase, type SqliteExecutor, type SqliteValue } from "@earendil-works/chord/sqlite";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";

const DEFAULT_WAL_AUTO_CHECKPOINT_PAGES = 1_000;
const DEFAULT_BUSY_TIMEOUT_MS = 5_000;
const STATEMENT_CACHE_LIMIT = 256;

const ignore = () => {};

class SerialOperationQueue {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;

  run<T>(operation: () => T): Promise<T> {
    if (this.pending > 0) return this.enqueue(operation);
    try {
      return Promise.resolve(operation());
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  runAsync<T>(operation: () => Promise<T>): Promise<T> {
    if (this.pending > 0) return this.enqueue(operation);
    this.pending++;
    let releaseBarrier: () => void = () => {};
    this.tail = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    let started: Promise<T>;
    try {
      started = operation();
    } catch (error) {
      started = Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    return started.finally(() => {
      this.pending--;
      releaseBarrier();
    });
  }

  private enqueue<T>(operation: () => T | Promise<T>): Promise<T> {
    this.pending++;
    const settled = this.tail.then(operation).finally(() => {
      this.pending--;
    });
    this.tail = settled.then(ignore, ignore);
    return settled;
  }
}

type CachedStatement = Statement;

abstract class BunSqliteExecutor implements SqliteExecutor {
  protected readonly database: Database;
  protected readonly statements: Map<string, CachedStatement>;

  constructor(database: Database, statements: Map<string, CachedStatement>) {
    this.database = database;
    this.statements = statements;
  }

  exec(sql: string): Promise<void> {
    return this.runOperation(() => {
      this.database.exec(sql);
    });
  }

  run(sql: string, ...params: SqliteValue[]): Promise<void> {
    return this.runOperation(() => {
      this.statement(sql).run(...params);
    });
  }

  runCounted(sql: string, ...params: SqliteValue[]): Promise<number> {
    return this.runOperation(() => this.statement(sql).run(...params).changes);
  }

  get<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T | undefined> {
    return this.runOperation(() => (this.statement(sql).get(...params) as T | null) ?? undefined);
  }

  all<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T[]> {
    return this.runOperation(() => this.statement(sql).all(...params) as T[]);
  }

  protected statement(sql: string): CachedStatement {
    const existing = this.statements.get(sql);
    if (existing !== undefined) {
      if (this.statements.size > STATEMENT_CACHE_LIMIT / 2) {
        this.statements.delete(sql);
        this.statements.set(sql, existing);
      }
      return existing;
    }
    const created = this.database.prepare(sql);
    this.statements.set(sql, created);
    if (this.statements.size > STATEMENT_CACHE_LIMIT) {
      const oldest = this.statements.keys().next().value;
      if (oldest !== undefined) {
        this.statements.get(oldest)?.finalize();
        this.statements.delete(oldest);
      }
    }
    return created;
  }

  protected abstract runOperation<T>(operation: () => T): Promise<T>;
}

class BunSqliteTransaction extends BunSqliteExecutor {
  private readonly scope: { active: boolean };

  constructor(database: Database, statements: Map<string, CachedStatement>, scope: { active: boolean }) {
    super(database, statements);
    this.scope = scope;
  }

  protected runOperation<T>(operation: () => T): Promise<T> {
    if (!this.scope.active) return Promise.reject(new Error("SQLite transaction handle is no longer active"));
    try {
      return Promise.resolve(operation());
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }
}

export class BunSqliteDatabase extends BunSqliteExecutor implements SqliteDatabase {
  private readonly access = new SerialOperationQueue();
  private readonly mode: "read-write" | "read-only";
  private closed = false;

  constructor(database: Database, mode: "read-write" | "read-only" = "read-write") {
    super(database, new Map());
    this.mode = mode;
  }

  transaction<T>(callback: (transaction: SqliteExecutor) => Promise<T>): Promise<T> {
    return this.access.runAsync(async () => {
      this.database.exec(this.mode === "read-only" ? "BEGIN" : "BEGIN IMMEDIATE");
      const scope = { active: true };
      try {
        const result = await callback(new BunSqliteTransaction(this.database, this.statements, scope));
        scope.active = false;
        this.database.exec("COMMIT");
        return result;
      } catch (error) {
        scope.active = false;
        try {
          this.database.exec("ROLLBACK");
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], "SQLite transaction failed and rollback failed");
        }
        throw error;
      }
    });
  }

  close(): Promise<void> {
    return this.access.run(() => {
      if (this.closed) return;
      this.closed = true;
      for (const stmt of this.statements.values()) stmt.finalize();
      this.statements.clear();
      try {
        if (this.mode === "read-write") this.database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      } finally {
        this.database.close(true);
      }
    });
  }

  protected runOperation<T>(operation: () => T): Promise<T> {
    return this.access.run(operation);
  }
}

export interface OpenBunSqliteDatabaseOptions {
  mode?: "read-write" | "read-only";
  busyTimeoutMs?: number;
  walAutoCheckpointPages?: number;
}

export async function openBunSqliteDatabase(path: string, options: OpenBunSqliteDatabaseOptions = {}): Promise<BunSqliteDatabase> {
  const checkpointPages = options.walAutoCheckpointPages ?? DEFAULT_WAL_AUTO_CHECKPOINT_PAGES;
  const timeout = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;
  if (options.mode === "read-only") {
    const database = new Database(path, { readonly: true });
    database.exec(`PRAGMA busy_timeout = ${timeout}`);
    return new BunSqliteDatabase(database, "read-only");
  }
  if (path !== ":memory:") await mkdir(dirname(path), { recursive: true });
  const database = new Database(path);
  const adapter = new BunSqliteDatabase(database);
  try {
    await adapter.exec(`PRAGMA busy_timeout = ${timeout}`);
    await adapter.exec("PRAGMA journal_mode = WAL");
    await adapter.exec("PRAGMA synchronous = NORMAL");
    await adapter.exec(`PRAGMA wal_autocheckpoint = ${checkpointPages}`);
    return adapter;
  } catch (error) {
    try {
      await adapter.close();
    } catch {}
    throw error;
  }
}

export interface OpenBunSqliteStorageOptions extends OpenBunSqliteDatabaseOptions {
  prefix?: string;
}

export async function openBunSqliteStorage(path: string, options: OpenBunSqliteStorageOptions = {}): Promise<SqliteStorage> {
  const { prefix, ...databaseOptions } = options;
  if (prefix !== undefined) validateSqliteSchemaPrefix(prefix);
  return SqliteStorage.open(await openBunSqliteDatabase(path, databaseOptions), { prefix });
}
