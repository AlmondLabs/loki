import { readdirSync, statSync, type Dirent } from "node:fs";
import { join, relative, sep } from "node:path";
import type { GoalsStore } from "./goals-store.ts";
import type { ChatHistory } from "./history-tools.ts";
import { isDoctorChat, isReflectionChat, memoryRoot, sharedMemoryRoot, SHARED_PREFIX } from "./memory.ts";
import { recentContextFromThread, type PolicyTracker } from "./policies.ts";
import type { PoliciesStore, PolicyRecord } from "./policies-store.ts";
import { PROJECT_FILES, skillsOf } from "./skills.ts";

export type FrozenSectionKey = "memory" | "goals" | "skills" | "project" | "policies";

const ALL_FROZEN_SECTIONS: readonly FrozenSectionKey[] = ["memory", "goals", "skills", "project", "policies"];
const SHOWN_LIST_LIMIT = 5;

export function hasBaselinePrompt(shown: Readonly<Record<string, string>>): boolean {
  return Object.keys(shown).length > 0;
}

export function frozenSectionBody(key: string, shown: Readonly<Record<string, string>>): string | undefined {
  if (!Object.hasOwn(shown, key)) return undefined;
  const wrapped = shown[key];
  const open = `<${key}>\n`;
  const close = `\n</${key}>`;
  if (wrapped.startsWith(open) && wrapped.endsWith(close) && wrapped.length >= open.length + close.length) {
    return wrapped.slice(open.length, wrapped.length - close.length);
  }
  return wrapped;
}

function walkStats(root: string, prefix: string, skipSkills: boolean, out: Map<string, string>, dir = root): void {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    if (skipSkills && dir === root && entry.name === "skills") continue;
    const full = join(dir, entry.name);
    let stats: ReturnType<typeof statSync>;
    try {
      stats = statSync(full);
    } catch {
      continue;
    }
    if (stats.isDirectory()) {
      walkStats(root, prefix, false, out, full);
    } else {
      const rel = relative(root, full).split(sep).join("/");
      out.set(`${prefix}${rel}`, `${stats.mtimeMs}:${stats.size}`);
    }
  }
}

export function memoryFilesFingerprint(root: string, sharedRoot?: string): Map<string, string> {
  const out = new Map<string, string>();
  if (sharedRoot) walkStats(sharedRoot, SHARED_PREFIX, false, out);
  walkStats(root, "", true, out);
  return out;
}

export function goalsFingerprint(store: GoalsStore): string {
  const all = store.list();
  const active = all
    .filter((g) => g.status === "active")
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((g) => ({
      id: g.id,
      title: g.title,
      horizon: g.horizon,
      status: g.status,
      parent_id: g.parent_id ?? null,
      agent_id: g.agent_id ?? null,
      why: g.why ?? null,
      progress: g.progress ?? null,
      next_step: g.next_step ?? null,
      obstacle: g.obstacle ?? null,
      fallback_plan: g.fallback_plan ?? null,
      target_date: g.target_date ?? null,
      lead_habit: g.lead_habit ? { label: g.lead_habit.label, per_week: g.lead_habit.per_week } : null,
    }));
  const suggested = all.filter((g) => g.status === "suggested").length;
  return JSON.stringify({ active, suggested });
}

export function skillsFingerprint(backendDir: string, agentId: string | undefined, globalDir?: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const skill of skillsOf(backendDir, agentId, globalDir)) {
    try {
      const stats = statSync(skill.file);
      out.set(skill.name, `${skill.own ? "own" : "global"}:${stats.mtimeMs}:${stats.size}`);
    } catch {
      continue;
    }
  }
  return out;
}

export function projectFingerprint(cwd: string | undefined): { path: string; sig: string } | null {
  if (!cwd) return null;
  for (const name of PROJECT_FILES) {
    const file = join(cwd, name);
    try {
      const stats = statSync(file);
      if (stats.isFile()) return { path: file, sig: `${stats.mtimeMs}:${stats.size}` };
    } catch {
      continue;
    }
  }
  return null;
}

export function parseShownPolicyIds(shownPolicies: string | undefined): string[] {
  if (!shownPolicies) return [];
  const ids: string[] = [];
  const pattern = /^- \[([^\]]+)\]/gm;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(shownPolicies)) !== null) {
    const id = match[1]?.trim();
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function diffMaps(previous: ReadonlyMap<string, string>, current: ReadonlyMap<string, string>): string[] {
  const changed: string[] = [];
  for (const [key, value] of current) {
    if (previous.get(key) !== value) changed.push(key);
  }
  for (const key of previous.keys()) {
    if (!current.has(key)) changed.push(key);
  }
  return changed.sort((a, b) => a.localeCompare(b));
}

function summarizeList(items: readonly string[]): string {
  const shown = items.slice(0, SHOWN_LIST_LIMIT).join(", ");
  const more = items.length - SHOWN_LIST_LIMIT;
  return more > 0 ? `${shown}, and ${more} more` : shown;
}

interface ChatFreezeState {
  memory?: Map<string, string>;
  goals?: string;
  skills?: Map<string, string>;
  project?: { cwd: string | undefined; file: { path: string; sig: string } | null };
  policies?: { revision: string; directives: Map<string, string> };
}

export interface PromptDeltaTrackerOptions {
  backendDir: string;
  goals?: GoalsStore;
  policies?: { store: PoliciesStore; tracker: PolicyTracker };
  history?: ChatHistory;
  globalSkillsDir?: string;
}

export class PromptDeltaTracker {
  private readonly backendDir: string;
  private readonly goals?: GoalsStore;
  private readonly policies?: { store: PoliciesStore; tracker: PolicyTracker };
  private readonly history?: ChatHistory;
  private readonly globalSkillsDir?: string;
  private readonly chats = new Map<string, ChatFreezeState>();
  private readonly pendingRefresh = new Map<string, Set<FrozenSectionKey>>();

  constructor(opts: PromptDeltaTrackerOptions) {
    this.backendDir = opts.backendDir;
    this.goals = opts.goals;
    this.policies = opts.policies;
    this.history = opts.history;
    this.globalSkillsDir = opts.globalSkillsDir;
  }

  private key(agentId: string, chatId: string): string {
    return `${agentId}\u0000${chatId}`;
  }

  private ensure(agentId: string, chatId: string): ChatFreezeState {
    const key = this.key(agentId, chatId);
    let state = this.chats.get(key);
    if (!state) {
      state = {};
      this.chats.set(key, state);
    }
    return state;
  }

  hasMemory(agentId: string, chatId: string): boolean {
    return this.chats.get(this.key(agentId, chatId))?.memory !== undefined;
  }

  hasGoals(agentId: string, chatId: string): boolean {
    return this.chats.get(this.key(agentId, chatId))?.goals !== undefined;
  }

  hasSkills(agentId: string, chatId: string): boolean {
    return this.chats.get(this.key(agentId, chatId))?.skills !== undefined;
  }

  hasProject(agentId: string, chatId: string): boolean {
    return this.chats.get(this.key(agentId, chatId))?.project !== undefined;
  }

  hasPolicies(agentId: string, chatId: string): boolean {
    return this.chats.get(this.key(agentId, chatId))?.policies !== undefined;
  }

  recordMemory(agentId: string, chatId: string): void {
    this.ensure(agentId, chatId).memory = memoryFilesFingerprint(memoryRoot(this.backendDir, agentId), sharedMemoryRoot(this.backendDir));
  }

  recordGoals(agentId: string, chatId: string): void {
    if (!this.goals) return;
    this.ensure(agentId, chatId).goals = goalsFingerprint(this.goals);
  }

  recordSkills(agentId: string, chatId: string): void {
    this.ensure(agentId, chatId).skills = skillsFingerprint(this.backendDir, agentId, this.globalSkillsDir);
  }

  recordProject(agentId: string, chatId: string, cwd: string | undefined): void {
    this.ensure(agentId, chatId).project = { cwd, file: projectFingerprint(cwd) };
  }

  recordPolicies(agentId: string, chatId: string, active: ReadonlyArray<Pick<PolicyRecord, "id" | "directive">>): void {
    if (!this.policies) return;
    const directives = new Map<string, string>();
    for (const p of active) directives.set(p.id, p.directive);
    this.ensure(agentId, chatId).policies = { revision: this.policies.store.revision(agentId), directives };
  }

  seedPoliciesFromShown(agentId: string, chatId: string, shownPolicies: string | undefined): void {
    if (!this.policies) return;
    const merged = new Map(this.policies.store.merged(agentId).map((p) => [p.id, p]));
    const directives = new Map<string, string>();
    for (const id of parseShownPolicyIds(shownPolicies)) {
      const record = merged.get(id);
      if (record) directives.set(id, record.directive);
    }
    this.ensure(agentId, chatId).policies = { revision: this.policies.store.revision(agentId), directives };
  }

  markNeedsBaseline(agentId: string, chatId: string): void {
    const key = this.key(agentId, chatId);
    this.chats.delete(key);
    this.pendingRefresh.set(key, new Set(ALL_FROZEN_SECTIONS));
  }

  consumeRefresh(agentId: string, chatId: string, section: FrozenSectionKey): boolean {
    const key = this.key(agentId, chatId);
    const set = this.pendingRefresh.get(key);
    if (!set?.has(section)) return false;
    set.delete(section);
    if (set.size === 0) this.pendingRefresh.delete(key);
    return true;
  }

  clearChat(agentId: string, chatId: string): void {
    const key = this.key(agentId, chatId);
    this.chats.delete(key);
    this.pendingRefresh.delete(key);
  }

  clearAgent(agentId: string): void {
    const prefix = `${agentId}\u0000`;
    for (const key of [...this.chats.keys()]) if (key.startsWith(prefix)) this.chats.delete(key);
    for (const key of [...this.pendingRefresh.keys()]) if (key.startsWith(prefix)) this.pendingRefresh.delete(key);
  }

  clear(): void {
    this.chats.clear();
    this.pendingRefresh.clear();
  }

  takeReminder(opts: {
    agentId: string;
    chatId: string;
    cwd?: string;
    title?: string | null;
    purpose?: string | null;
    labels?: readonly string[];
    userText?: string;
    offeredTools?: readonly string[];
  }): string | null {
    const state = this.chats.get(this.key(opts.agentId, opts.chatId));
    if (!state) return null;
    const lines: string[] = [];

    if (state.policies && this.policies && !isReflectionChat(opts.chatId) && !isDoctorChat(opts.chatId)) {
      this.collectPolicyDelta(state.policies, opts, lines);
    }

    if (state.memory) {
      const now = memoryFilesFingerprint(memoryRoot(this.backendDir, opts.agentId), sharedMemoryRoot(this.backendDir));
      const changed = diffMaps(state.memory, now);
      if (changed.length > 0) {
        lines.push(`Memory updated since this chat started: ${summarizeList(changed)} (read via codemode memory_read if relevant).`);
        state.memory = now;
      }
    }

    if (state.goals !== undefined && this.goals) {
      const now = goalsFingerprint(this.goals);
      if (now !== state.goals) {
        lines.push("Goals changed since this chat started (call goal_list via codemode if relevant).");
        state.goals = now;
      }
    }

    if (state.skills) {
      const now = skillsFingerprint(this.backendDir, opts.agentId, this.globalSkillsDir);
      const changed = diffMaps(state.skills, now);
      if (changed.length > 0) {
        lines.push(`Skills updated since this chat started: ${summarizeList(changed)} (read SKILL.md if relevant).`);
        state.skills = now;
      }
    }

    if (state.project) {
      const now = projectFingerprint(opts.cwd);
      const prev = state.project.file;
      if (now?.path !== prev?.path || now?.sig !== prev?.sig) {
        if (now) {
          lines.push(`Project instructions updated: ${now.path} (read it if relevant).`);
        } else if (prev && opts.cwd === state.project.cwd) {
          lines.push(`Project instructions removed: ${prev.path}.`);
        }
        state.project = { cwd: opts.cwd, file: now };
      }
    }

    return lines.length > 0 ? `<system-reminder>\n${lines.join("\n")}\n</system-reminder>` : null;
  }

  private collectPolicyDelta(
    tracked: { revision: string; directives: Map<string, string> },
    opts: {
      agentId: string;
      chatId: string;
      cwd?: string;
      title?: string | null;
      purpose?: string | null;
      labels?: readonly string[];
      userText?: string;
      offeredTools?: readonly string[];
    },
    lines: string[],
  ): void {
    if (!this.policies) return;
    const thread = this.history ? recentContextFromThread(this.history, opts.chatId, opts.agentId) : { recentText: [], usedTools: [], threadLen: 0 };
    const trimmed = opts.userText?.trim();
    const recentText = trimmed ? [trimmed.slice(0, 600), ...thread.recentText].slice(0, 4) : thread.recentText;
    const tools = [...new Set([...(opts.offeredTools ?? []), ...thread.usedTools])];
    const selected = this.policies.tracker.resolve(opts.agentId, opts.chatId, {
      cwd: opts.cwd,
      title: opts.title ?? null,
      purpose: opts.purpose ?? null,
      labels: opts.labels ?? [],
      recentText,
      tools,
      threadLen: thread.threadLen,
    });
    const currentActive = [...selected.always, ...selected.situational];
    const mergedActive = new Set(
      this.policies.store
        .merged(opts.agentId)
        .filter((p) => p.status === "active")
        .map((p) => p.id),
    );
    const addedOrUpdated = currentActive.filter((p) => tracked.directives.get(p.id) !== p.directive);
    const retired = [...tracked.directives.keys()].filter((id) => !mergedActive.has(id)).sort((a, b) => a.localeCompare(b));
    if (addedOrUpdated.length > 0) {
      lines.push("Newly active policies for this chat:");
      for (const p of addedOrUpdated) lines.push(`- [${p.id}] ${p.directive}`);
    }
    if (retired.length > 0) {
      lines.push(`Retired policies (no longer apply): ${retired.join(", ")}.`);
    }
    for (const p of addedOrUpdated) tracked.directives.set(p.id, p.directive);
    for (const id of retired) tracked.directives.delete(id);
    tracked.revision = this.policies.store.revision(opts.agentId);
  }
}
