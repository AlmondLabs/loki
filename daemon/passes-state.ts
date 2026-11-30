import { existsSync } from "node:fs";
import { join } from "node:path";
import type { PassSettings } from "../core/attention/protocol.ts";
import { CachedJsonFile, readJson, writeJsonAtomic } from "../mod/json-file.ts";

export type { PassSettings };

export type JobName = "reflection" | "learn";
export const JOBS: readonly JobName[] = ["reflection", "learn"];

export const DEFAULT_DAILY_CAP = 5;

export const DEFAULT_SETTINGS: PassSettings = {
  reflection: { enabled: true },
  learn: { enabled: false, daily_cap: DEFAULT_DAILY_CAP },
  acp: { enabled: true },
};

interface Cursors {
  cursors: Record<JobName, Record<string, number>>;
  learn_written: { day: string; count: number };
  learn_last?: { at: string; note: string };
  signals_at?: Record<string, string>;
}

const key = (agentId: string, chatId: string) => `${agentId}/${chatId}`;

export function normalSettings(
  s: Partial<{ reflection: Partial<PassSettings["reflection"]>; learn: Partial<PassSettings["learn"]>; acp: Partial<PassSettings["acp"]> }> | null,
): PassSettings {
  const cap = s?.learn?.daily_cap;
  return {
    reflection: { enabled: s?.reflection?.enabled ?? DEFAULT_SETTINGS.reflection.enabled },
    learn: {
      enabled: s?.learn?.enabled ?? DEFAULT_SETTINGS.learn.enabled,
      daily_cap: typeof cap === "number" && Number.isFinite(cap) && cap >= 0 ? Math.round(cap) : DEFAULT_DAILY_CAP,
    },
    acp: { enabled: s?.acp?.enabled ?? DEFAULT_SETTINGS.acp.enabled },
  };
}

export class PassState {
  readonly settingsFile: string;
  readonly cursorsFile: string;
  private data: Cursors;
  private readonly cachedSettings: CachedJsonFile<PassSettings>;

  constructor(stateDir: string) {
    this.settingsFile = join(stateDir, "passes.json");
    this.cursorsFile = join(stateDir, "pass-cursors.json");
    this.cachedSettings = new CachedJsonFile(this.settingsFile, {
      parse: (raw) => normalSettings(raw as Parameters<typeof normalSettings>[0]),
      fallback: () => normalSettings(null),
      writeOpts: { pretty: true },
    });
    const read = readJson(this.cursorsFile) as Partial<Cursors> | null;
    this.data = {
      cursors: { reflection: { ...read?.cursors?.reflection }, learn: { ...read?.cursors?.learn } },
      learn_written: read?.learn_written ?? { day: "", count: 0 },
      ...(read?.learn_last ? { learn_last: read.learn_last } : {}),
      signals_at: { ...read?.signals_at },
    };
  }

  started(): boolean {
    return existsSync(this.cursorsFile);
  }

  settings(): PassSettings {
    return this.cachedSettings.read();
  }

  setSettings(s: Parameters<typeof normalSettings>[0]): PassSettings {
    const now = this.settings();
    const next = normalSettings({ reflection: { ...now.reflection, ...s?.reflection }, learn: { ...now.learn, ...s?.learn }, acp: { ...now.acp, ...s?.acp } });
    this.cachedSettings.write(next);
    return next;
  }

  cursor(job: JobName, agentId: string, chatId: string): number | undefined {
    return this.data.cursors[job][key(agentId, chatId)];
  }

  setCursor(job: JobName, agentId: string, chatId: string, at: number): void {
    this.data.cursors[job][key(agentId, chatId)] = at;
    this.save();
  }

  setCursors(job: JobName, agentId: string, updates: ReadonlyArray<{ chatId: string; at: number }>): void {
    if (!updates.length) return;
    for (const u of updates) this.data.cursors[job][key(agentId, u.chatId)] = u.at;
    this.save();
  }

  writtenOn(day: string): number {
    return this.data.learn_written.day === day ? this.data.learn_written.count : 0;
  }

  noteWritten(day: string, count: number): void {
    this.data.learn_written = { day, count: this.writtenOn(day) + count };
    this.save();
  }

  learnLast(): { at: string; note: string } | null {
    return this.data.learn_last ?? null;
  }

  noteLearnRun(at: string, note: string): void {
    this.data.learn_last = { at, note };
    this.save();
  }

  signalsAt(agentId: string): string | null {
    return this.data.signals_at?.[agentId] ?? null;
  }

  setSignalsAt(agentId: string, at: string): void {
    this.data.signals_at ??= {};
    this.data.signals_at[agentId] = at;
    this.save();
  }

  private save(): void {
    writeJsonAtomic(this.cursorsFile, this.data, { pretty: true });
  }

  startCursors(chats: ReadonlyArray<{ agentId: string; chatId: string; entries: number }>): void {
    for (const c of chats) for (const job of JOBS) this.data.cursors[job][key(c.agentId, c.chatId)] ??= c.entries;
    this.save();
  }
}
