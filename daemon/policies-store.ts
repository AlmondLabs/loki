import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  hasTriggers,
  MAX_ALWAYS_POLICIES,
  MAX_DIRECTIVE_CHARS,
  mergePolicies,
  normalizePolicyId,
  parsePolicyFile,
  POLICY_FILE_VERSION,
  type Policy,
  type PolicyCapEvent,
  type PolicyFile,
  type PolicyLayer,
  type PolicyScope,
  type PolicyStatus,
  type PolicyTriggers,
} from "../core/policies.ts";
import { writeJsonAtomic } from "../mod/json-file.ts";
import { commitMemoryFiles, memoryRoot, sharedMemoryRoot } from "./memory.ts";

export const POLICIES_FILENAME = "policies.json";
export const SHARED_POLICIES_PATH = "shared/policies.json";
export const AGENT_POLICIES_PATH = "system/policies.json";

export interface PolicyAuthor {
  name: string;
  email: string;
}

export interface UpsertPolicyInput {
  agentId: string;
  layer: PolicyLayer;
  id: string;
  directive: string;
  scope: PolicyScope;
  triggers?: PolicyTriggers;
  supersedes?: string[];
  reason?: string | null;
  sourceChat?: string | null;
  author: PolicyAuthor;
}

export interface RetirePolicyInput {
  agentId: string;
  id: string;
  layer?: PolicyLayer;
  reason?: string | null;
  author: PolicyAuthor;
}

export interface FeedbackPolicyInput {
  agentId: string;
  id: string;
  layer?: PolicyLayer;
  outcome: "helpful" | "friction";
  delta?: number;
  reason?: string | null;
  author: PolicyAuthor;
}

export type PolicyRecord = Policy & { layer: PolicyLayer };

interface LayerLocation {
  layer: PolicyLayer;
  root: string;
  file: string;
  displayPath: string;
}

function statKey(file: string): string {
  try {
    const st = statSync(file);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return "0:0";
  }
}

function cleanTriggers(triggers?: PolicyTriggers): PolicyTriggers | undefined {
  if (!triggers) return undefined;
  const clean = (items?: readonly string[]) => {
    const next = (items ?? []).map((item) => item.trim()).filter(Boolean);
    return next.length > 0 ? [...new Set(next)] : undefined;
  };
  const paths = clean(triggers.paths);
  const keywords = clean(triggers.keywords);
  const tools = clean(triggers.tools);
  if (!paths && !keywords && !tools) return undefined;
  return {
    ...(paths ? { paths } : {}),
    ...(keywords ? { keywords } : {}),
    ...(tools ? { tools } : {}),
  };
}

/** Git-backed store for shared and per-agent atomic policies. */
export class PoliciesStore {
  private readonly backendDir: string;
  private readonly onCapHit?: (event: PolicyCapEvent) => void;
  private readonly now: () => Date;

  constructor(backendDir: string, opts?: { onCapHit?: (event: PolicyCapEvent) => void; now?: () => Date }) {
    this.backendDir = backendDir;
    this.onCapHit = opts?.onCapHit;
    this.now = opts?.now ?? (() => new Date());
  }

  private location(layer: PolicyLayer, agentId: string): LayerLocation {
    if (layer === "shared") {
      const root = sharedMemoryRoot(this.backendDir);
      return { layer, root, file: join(root, POLICIES_FILENAME), displayPath: SHARED_POLICIES_PATH };
    }
    if (!agentId) throw new Error("agent id required for agent policy");
    const root = memoryRoot(this.backendDir, agentId);
    return { layer, root, file: join(root, "system", POLICIES_FILENAME), displayPath: AGENT_POLICIES_PATH };
  }

  private readFrom(file: string): PolicyFile {
    if (!existsSync(file)) return { version: POLICY_FILE_VERSION, policies: [] };
    try {
      return parsePolicyFile(JSON.parse(readFileSync(file, "utf8")) as unknown);
    } catch {
      return { version: POLICY_FILE_VERSION, policies: [] };
    }
  }

  private async writeAndCommit(loc: LayerLocation, fileData: PolicyFile, message: string, author: PolicyAuthor): Promise<void> {
    mkdirSync(dirname(loc.file), { recursive: true });
    writeJsonAtomic(loc.file, fileData, { pretty: true, newline: true });
    await commitMemoryFiles(loc.root, [loc.file], message, author);
  }

  readLayer(layer: PolicyLayer, agentId = ""): Policy[] {
    if (layer === "agent" && !agentId) return [];
    return this.readFrom(this.location(layer, agentId).file).policies;
  }

  merged(agentId: string): Policy[] {
    return mergePolicies(this.readLayer("shared"), this.readLayer("agent", agentId));
  }

  revision(agentId: string): string {
    const sharedFile = this.location("shared", agentId).file;
    const agentFile = agentId ? this.location("agent", agentId).file : "";
    return `${statKey(sharedFile)}|${agentFile ? statKey(agentFile) : "0:0"}`;
  }

  list(agentId: string, filter?: { layer?: PolicyLayer; scope?: PolicyScope; status?: PolicyStatus }): PolicyRecord[] {
    const out: PolicyRecord[] = [];
    const layers: PolicyLayer[] = filter?.layer ? [filter.layer] : ["shared", "agent"];
    for (const layer of layers) {
      for (const policy of this.readLayer(layer, agentId)) {
        if (filter?.scope && policy.scope !== filter.scope) continue;
        if (filter?.status && policy.status !== filter.status) continue;
        out.push({ ...policy, layer });
      }
    }
    return out;
  }

  async upsert(input: UpsertPolicyInput): Promise<{ policy: Policy; superseded: string[] }> {
    const id = normalizePolicyId(input.id);
    const directive = input.directive.trim();
    if (!directive) throw new Error("policy directive cannot be empty");
    const nowIso = this.now().toISOString();

    if (directive.length > MAX_DIRECTIVE_CHARS) {
      this.onCapHit?.({
        kind: "cap_hit",
        at: nowIso,
        reason: "directive_chars",
        agent_id: input.agentId,
        chat_id: input.sourceChat ?? null,
        limit: MAX_DIRECTIVE_CHARS,
        actual: directive.length,
        ids: [id],
      });
      throw new Error(`policy directive is ${directive.length} chars (max ${MAX_DIRECTIVE_CHARS}); shorten it into a crisp rule`);
    }

    const triggers = cleanTriggers(input.triggers);
    if (input.scope === "situational" && !hasTriggers(triggers)) {
      throw new Error("situational policies require at least one trigger (paths, keywords, or tools)");
    }

    const supersedeSet = new Set((input.supersedes ?? []).map((s) => normalizePolicyId(s)).filter((s) => s !== id));

    const sharedLoc = this.location("shared", input.agentId);
    const agentLoc = this.location("agent", input.agentId);
    const sharedFile = this.readFrom(sharedLoc.file);
    const agentFile = this.readFrom(agentLoc.file);

    const superseded: string[] = [];
    const markSuperseded = (list: Policy[]): Policy[] =>
      list.map((p) => {
        if (!supersedeSet.has(p.id) || p.status === "superseded") return p;
        superseded.push(p.id);
        return { ...p, status: "superseded", superseded_by: id, updated_at: nowIso };
      });

    const nextShared = markSuperseded(sharedFile.policies);
    const nextAgent = markSuperseded(agentFile.policies);

    const targetPolicies = input.layer === "shared" ? nextShared : nextAgent;
    const existing = targetPolicies.find((p) => p.id === id);
    const nextPolicy: Policy = {
      id,
      directive,
      scope: input.scope,
      ...(input.scope === "situational" && triggers ? { triggers } : {}),
      status: "active",
      superseded_by: null,
      helpful: existing?.helpful ?? 0,
      friction: existing?.friction ?? 0,
      ...(input.sourceChat !== undefined
        ? { source_chat: input.sourceChat }
        : existing?.source_chat !== undefined
          ? { source_chat: existing.source_chat }
          : {}),
      ...(input.reason !== undefined ? { reason: input.reason } : existing?.reason !== undefined ? { reason: existing.reason } : {}),
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
    };

    const updatedTarget = existing ? targetPolicies.map((p) => (p.id === id ? nextPolicy : p)) : [...targetPolicies, nextPolicy];
    const finalShared = input.layer === "shared" ? updatedTarget : nextShared;
    const finalAgent = input.layer === "agent" ? updatedTarget : nextAgent;

    const activeAlways = mergePolicies(finalShared, finalAgent).filter((p) => p.status === "active" && p.scope === "always");
    if (activeAlways.length > MAX_ALWAYS_POLICIES) {
      const ids = activeAlways.map((p) => p.id);
      this.onCapHit?.({
        kind: "cap_hit",
        at: nowIso,
        reason: "always_cap",
        agent_id: input.agentId,
        chat_id: input.sourceChat ?? null,
        limit: MAX_ALWAYS_POLICIES,
        actual: activeAlways.length,
        ids,
      });
      throw new Error(
        `active always-on policy cap reached (${activeAlways.length}/${MAX_ALWAYS_POLICIES}); supersede or retire one of [${ids.filter((x) => x !== id).join(", ")}] or use scope: "situational"`,
      );
    }

    const commitReason = input.reason?.trim() || (existing ? `Update policy ${id}` : `Add policy ${id}`);
    const otherChanged =
      input.layer === "shared" ? nextAgent.some((p, i) => p !== agentFile.policies[i]) : nextShared.some((p, i) => p !== sharedFile.policies[i]);

    if (input.layer === "shared") {
      await this.writeAndCommit(sharedLoc, { version: POLICY_FILE_VERSION, policies: finalShared }, commitReason, input.author);
      if (otherChanged) await this.writeAndCommit(agentLoc, { version: POLICY_FILE_VERSION, policies: finalAgent }, `Supersede policy via ${id}`, input.author);
    } else {
      await this.writeAndCommit(agentLoc, { version: POLICY_FILE_VERSION, policies: finalAgent }, commitReason, input.author);
      if (otherChanged)
        await this.writeAndCommit(sharedLoc, { version: POLICY_FILE_VERSION, policies: finalShared }, `Supersede policy via ${id}`, input.author);
    }

    return { policy: nextPolicy, superseded };
  }

  private findLocation(agentId: string, id: string, preferred?: PolicyLayer): { loc: LayerLocation; file: PolicyFile; index: number } {
    const order: PolicyLayer[] = preferred ? [preferred] : ["agent", "shared"];
    for (const layer of order) {
      const loc = this.location(layer, agentId);
      const file = this.readFrom(loc.file);
      const index = file.policies.findIndex((p) => p.id === id);
      if (index >= 0) return { loc, file, index };
    }
    throw new Error(`no policy "${id}"`);
  }

  async retire(input: RetirePolicyInput): Promise<{ policy: Policy; layer: PolicyLayer }> {
    const id = normalizePolicyId(input.id);
    const { loc, file, index } = this.findLocation(input.agentId, id, input.layer);
    const nowIso = this.now().toISOString();
    const current = file.policies[index];
    const updated: Policy = {
      ...current,
      status: "retired",
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
      updated_at: nowIso,
    };
    const nextFile: PolicyFile = {
      version: POLICY_FILE_VERSION,
      policies: file.policies.map((p, i) => (i === index ? updated : p)),
    };
    await this.writeAndCommit(loc, nextFile, input.reason?.trim() || `Retire policy ${id}`, input.author);
    return { policy: updated, layer: loc.layer };
  }

  async feedback(input: FeedbackPolicyInput): Promise<{ policy: Policy; layer: PolicyLayer }> {
    const id = normalizePolicyId(input.id);
    const { loc, file, index } = this.findLocation(input.agentId, id, input.layer);
    const nowIso = this.now().toISOString();
    const current = file.policies[index];
    const step = typeof input.delta === "number" && Number.isFinite(input.delta) && input.delta > 0 ? Math.floor(input.delta) : 1;
    const updated: Policy = {
      ...current,
      helpful: input.outcome === "helpful" ? current.helpful + step : current.helpful,
      friction: input.outcome === "friction" ? current.friction + step : current.friction,
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
      updated_at: nowIso,
    };
    const nextFile: PolicyFile = {
      version: POLICY_FILE_VERSION,
      policies: file.policies.map((p, i) => (i === index ? updated : p)),
    };
    await this.writeAndCommit(loc, nextFile, input.reason?.trim() || `Record ${input.outcome} feedback on ${id}`, input.author);
    return { policy: updated, layer: loc.layer };
  }

  async pruneSuperseded(agentId: string, olderThanDays = 30, author: PolicyAuthor): Promise<number> {
    const cutoffMs = this.now().getTime() - olderThanDays * 86_400_000;
    let removed = 0;
    for (const layer of ["shared", "agent"] as const) {
      const loc = this.location(layer, agentId);
      const file = this.readFrom(loc.file);
      if (!file.policies.length) continue;
      const kept = file.policies.filter((p) => {
        if (p.status === "active") return true;
        const ts = Date.parse(p.updated_at || p.created_at);
        if (Number.isFinite(ts) && ts < cutoffMs) {
          removed++;
          return false;
        }
        return true;
      });
      if (kept.length !== file.policies.length) {
        await this.writeAndCommit(loc, { version: POLICY_FILE_VERSION, policies: kept }, `Prune stale policies older than ${olderThanDays}d`, author);
      }
    }
    return removed;
  }
}
