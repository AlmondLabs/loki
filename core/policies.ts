export const MAX_ALWAYS_POLICIES = 10;
export const MAX_DIRECTIVE_CHARS = 240;
export const MAX_SITUATIONAL_INJECTED = 6;
export const POLICY_FILE_VERSION = 1;

export type PolicyScope = "always" | "situational";
export type PolicyStatus = "active" | "superseded" | "retired";
export type PolicyLayer = "shared" | "agent";

export interface PolicyTriggers {
  paths?: string[];
  keywords?: string[];
  tools?: string[];
}

export interface Policy {
  id: string;
  directive: string;
  scope: PolicyScope;
  triggers?: PolicyTriggers;
  status: PolicyStatus;
  superseded_by?: string | null;
  helpful: number;
  friction: number;
  source_chat?: string | null;
  reason?: string | null;
  created_at: string;
  updated_at: string;
}

export interface PolicyFile {
  version: number;
  policies: Policy[];
}

export interface PolicyContext {
  cwd?: string | null;
  title?: string | null;
  purpose?: string | null;
  labels?: readonly string[];
  recentText?: readonly string[];
  tools?: readonly string[];
  pinnedSituationalIds?: ReadonlySet<string>;
}

export interface SelectedPolicies {
  always: Policy[];
  situational: Policy[];
  dropped: Policy[];
  matchedCount: number;
}

export interface PolicyCapEvent {
  kind: "cap_hit";
  at: string;
  reason: "always_cap" | "directive_chars" | "situational_cap";
  agent_id: string;
  chat_id?: string | null;
  limit: number;
  actual: number;
  ids: string[];
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_ID_LENGTH = 64;

/** Validates and normalizes a kebab-case policy identifier. */
export function normalizePolicyId(raw: string): string {
  const id = raw.trim().toLowerCase();
  if (!id || id.length > MAX_ID_LENGTH || !SLUG_PATTERN.test(id)) {
    throw new Error(`policy id "${raw}" must be kebab-case ([a-z0-9-]) up to ${MAX_ID_LENGTH} characters`);
  }
  return id;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const cleaned = raw
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
  return cleaned.length > 0 ? cleaned : undefined;
}

function parseTriggers(raw: unknown): PolicyTriggers | undefined {
  if (!isObjectRecord(raw)) return undefined;
  const paths = stringList(raw.paths);
  const keywords = stringList(raw.keywords);
  const tools = stringList(raw.tools);
  if (!paths && !keywords && !tools) return undefined;
  return {
    ...(paths ? { paths } : {}),
    ...(keywords ? { keywords } : {}),
    ...(tools ? { tools } : {}),
  };
}

function parseScope(raw: unknown): PolicyScope {
  return raw === "situational" ? "situational" : "always";
}

function parseStatus(raw: unknown): PolicyStatus {
  if (raw === "superseded" || raw === "retired") return raw;
  return "active";
}

function nonNegInt(raw: unknown): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0;
}

function optionalText(raw: unknown): string | null | undefined {
  if (raw === null) return null;
  if (typeof raw === "string") return raw;
  return undefined;
}

function parsePolicy(raw: unknown): Policy | null {
  if (!isObjectRecord(raw)) return null;
  if (typeof raw.id !== "string" || typeof raw.directive !== "string") return null;
  let id: string;
  try {
    id = normalizePolicyId(raw.id);
  } catch {
    return null;
  }
  const directive = raw.directive.trim();
  if (!directive) return null;
  const triggers = parseTriggers(raw.triggers);
  const supersededBy = optionalText(raw.superseded_by);
  const sourceChat = optionalText(raw.source_chat);
  const reason = optionalText(raw.reason);
  const createdAt = typeof raw.created_at === "string" ? raw.created_at : "";
  const updatedAt = typeof raw.updated_at === "string" ? raw.updated_at : createdAt;
  return {
    id,
    directive,
    scope: parseScope(raw.scope),
    ...(triggers ? { triggers } : {}),
    status: parseStatus(raw.status),
    ...(supersededBy !== undefined ? { superseded_by: supersededBy } : {}),
    helpful: nonNegInt(raw.helpful),
    friction: nonNegInt(raw.friction),
    ...(sourceChat !== undefined ? { source_chat: sourceChat } : {}),
    ...(reason !== undefined ? { reason } : {}),
    created_at: createdAt,
    updated_at: updatedAt,
  };
}

/** Parses unknown JSON into a validated PolicyFile, skipping malformed entries. */
export function parsePolicyFile(raw: unknown): PolicyFile {
  if (!isObjectRecord(raw)) return { version: POLICY_FILE_VERSION, policies: [] };
  const version = typeof raw.version === "number" && Number.isFinite(raw.version) && raw.version >= 1 ? Math.floor(raw.version) : POLICY_FILE_VERSION;
  const list = Array.isArray(raw.policies) ? raw.policies.map(parsePolicy).filter((p): p is Policy => p !== null) : [];
  return { version, policies: list };
}

/** True when triggers define at least one non-empty path, keyword, or tool matcher. */
export function hasTriggers(triggers?: PolicyTriggers): boolean {
  if (!triggers) return false;
  return (triggers.paths?.length ?? 0) > 0 || (triggers.keywords?.length ?? 0) > 0 || (triggers.tools?.length ?? 0) > 0;
}

/** Merges shared and agent policies; an agent policy with the same id overrides shared. */
export function mergePolicies(shared: readonly Policy[], agent: readonly Policy[]): Policy[] {
  const byId = new Map<string, Policy>();
  for (const p of shared) byId.set(p.id, p);
  for (const p of agent) byId.set(p.id, p);
  return [...byId.values()];
}

const normalizePath = (value: string): string => value.replace(/\\/g, "/").toLowerCase();

function countTriggerMatches(triggers: PolicyTriggers | undefined, cwd: string, haystack: string, tools: readonly string[]): number {
  if (!triggers) return 0;
  let hits = 0;
  if (cwd && triggers.paths?.length) {
    for (const p of triggers.paths) {
      const needle = normalizePath(p.trim());
      if (needle && cwd.includes(needle)) hits++;
    }
  }
  if (haystack && triggers.keywords?.length) {
    for (const kw of triggers.keywords) {
      const needle = kw.trim().toLowerCase();
      if (needle && haystack.includes(needle)) hits++;
    }
  }
  if (tools.length > 0 && triggers.tools?.length) {
    for (const t of triggers.tools) {
      const needle = t.trim().toLowerCase();
      if (!needle) continue;
      if (tools.some((offered) => offered === needle || offered.startsWith(`${needle}__`) || offered.endsWith(`__${needle}`))) hits++;
    }
  }
  return hits;
}

/** Selects active always-on and context-triggered situational policies within caps. */
export function selectActivePolicies(
  merged: readonly Policy[],
  ctx: PolicyContext,
  limits?: { maxAlways?: number; maxSituational?: number },
): SelectedPolicies {
  const maxAlways = limits?.maxAlways ?? MAX_ALWAYS_POLICIES;
  const maxSituational = limits?.maxSituational ?? MAX_SITUATIONAL_INJECTED;

  const active = merged.filter((p) => p.status === "active");
  const always = active.filter((p) => p.scope === "always").slice(0, maxAlways);

  const cwd = ctx.cwd ? normalizePath(ctx.cwd) : "";
  const haystack = [ctx.title ?? "", ctx.purpose ?? "", ...(ctx.labels ?? []), ...(ctx.recentText ?? [])].filter(Boolean).join("\n").toLowerCase();
  const tools = (ctx.tools ?? []).map((t) => t.toLowerCase());
  const pinned = ctx.pinnedSituationalIds;

  const candidates: Array<{ policy: Policy; score: number }> = [];
  for (const policy of active) {
    if (policy.scope !== "situational") continue;
    const matchCount = countTriggerMatches(policy.triggers, cwd, haystack, tools);
    const isPinned = pinned?.has(policy.id) === true;
    if (matchCount === 0 && !isPinned) continue;
    const utility = Math.max(-3, Math.min(3, policy.helpful - policy.friction));
    const score = matchCount * 2 + utility + (isPinned ? 0.5 : 0);
    candidates.push({ policy, score });
  }

  candidates.sort((a, b) => b.score - a.score || b.policy.updated_at.localeCompare(a.policy.updated_at) || a.policy.id.localeCompare(b.policy.id));

  const situational = candidates.slice(0, maxSituational).map((c) => c.policy);
  const dropped = candidates.slice(maxSituational).map((c) => c.policy);
  return { always, situational, dropped, matchedCount: candidates.length };
}

/** Formats selected policies into the prompt section shown to the agent. */
export function formatPoliciesSection(selected: SelectedPolicies): string | undefined {
  if (!selected.always.length && !selected.situational.length) return undefined;
  const lines: string[] = ["Working policies for this person (follow these directly; they take precedence over generic defaults):"];
  for (const p of selected.always) lines.push(`- [${p.id}] ${p.directive}`);
  if (selected.situational.length > 0) {
    lines.push("", "Active for this context:");
    for (const p of selected.situational) lines.push(`- [${p.id}] ${p.directive}`);
  }
  return lines.join("\n");
}
