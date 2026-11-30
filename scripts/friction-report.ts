import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PolicyCapEvent } from "../core/policies.ts";
import { FRICTION_LEDGER_FILE, type FrictionLedgerEntry } from "../daemon/friction-signals.ts";

interface BucketStats {
  stretches: number;
  userTurns: number;
  assistantTurns: number;
  stops: number;
  pushbacks: number;
  subagents: number;
  memoryEdits: number;
}

export interface FrictionReportSummary {
  total: BucketStats;
  byAgent: Map<string, BucketStats>;
  byWeek: Map<string, BucketStats>;
  capHits: Record<"always_cap" | "directive_chars" | "situational_cap", number>;
  droppedPolicies: Map<string, number>;
}

const emptyStats = (): BucketStats => ({
  stretches: 0,
  userTurns: 0,
  assistantTurns: 0,
  stops: 0,
  pushbacks: 0,
  subagents: 0,
  memoryEdits: 0,
});

function addEntry(target: BucketStats, entry: FrictionLedgerEntry): void {
  target.stretches++;
  target.userTurns += entry.user_turns;
  target.assistantTurns += entry.assistant_turns;
  target.stops += entry.rubber_stamp_stops;
  target.pushbacks += entry.explicit_pushbacks;
  target.subagents += entry.subagent_calls;
  target.memoryEdits += entry.memory_edits;
}

function isoWeekKey(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "unknown";
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Summarizes supervision friction and policy cap pressure from friction-ledger.jsonl. */
export function summarizeFrictionLedger(raw: string): FrictionReportSummary {
  const total = emptyStats();
  const byAgent = new Map<string, BucketStats>();
  const byWeek = new Map<string, BucketStats>();
  const capHits: FrictionReportSummary["capHits"] = { always_cap: 0, directive_chars: 0, situational_cap: 0 };
  const droppedPolicies = new Map<string, number>();

  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isObjectRecord(parsed)) continue;

    if (parsed.kind === "chat_stretch" && typeof parsed.agent_id === "string" && typeof parsed.at === "string") {
      const entry: FrictionLedgerEntry = {
        kind: "chat_stretch",
        at: parsed.at,
        agent_id: parsed.agent_id,
        chat_id: typeof parsed.chat_id === "string" ? parsed.chat_id : "",
        title: typeof parsed.title === "string" ? parsed.title : null,
        user_turns: num(parsed.user_turns),
        assistant_turns: num(parsed.assistant_turns),
        rubber_stamp_stops: num(parsed.rubber_stamp_stops),
        explicit_pushbacks: num(parsed.explicit_pushbacks),
        subagent_calls: num(parsed.subagent_calls),
        memory_edits: num(parsed.memory_edits),
        active_policy_ids: Array.isArray(parsed.active_policy_ids) ? parsed.active_policy_ids.filter((x): x is string => typeof x === "string") : [],
      };
      addEntry(total, entry);

      const agentStats = byAgent.get(entry.agent_id) ?? emptyStats();
      addEntry(agentStats, entry);
      byAgent.set(entry.agent_id, agentStats);

      const week = isoWeekKey(entry.at);
      const weekStats = byWeek.get(week) ?? emptyStats();
      addEntry(weekStats, entry);
      byWeek.set(week, weekStats);
    } else if (parsed.kind === "cap_hit") {
      const reason = parsed.reason;
      if (reason === "always_cap" || reason === "directive_chars" || reason === "situational_cap") {
        const event: Pick<PolicyCapEvent, "reason" | "ids"> = {
          reason,
          ids: Array.isArray(parsed.ids) ? parsed.ids.filter((x): x is string => typeof x === "string") : [],
        };
        capHits[event.reason]++;
        if (event.reason === "situational_cap") {
          for (const id of event.ids) droppedPolicies.set(id, (droppedPolicies.get(id) ?? 0) + 1);
        }
      }
    }
  }

  return { total, byAgent, byWeek, capHits, droppedPolicies };
}

function formatStatsLine(label: string, s: BucketStats): string {
  const stopRate = s.assistantTurns > 0 ? ((s.stops / s.assistantTurns) * 100).toFixed(1) : "0.0";
  const subPerTurn = s.userTurns > 0 ? (s.subagents / s.userTurns).toFixed(2) : "0.00";
  const memPerTurn = s.userTurns > 0 ? (s.memoryEdits / s.userTurns).toFixed(2) : "0.00";
  return `${label}: stretches=${s.stretches} user=${s.userTurns} asst=${s.assistantTurns} stops=${s.stops} (${stopRate}/100 asst) pushbacks=${s.pushbacks} subagents/turn=${subPerTurn} mem_edits/turn=${memPerTurn}`;
}

export function formatFrictionReport(summary: FrictionReportSummary): string {
  const lines: string[] = [formatStatsLine("Total", summary.total)];
  if (summary.byAgent.size > 0) {
    lines.push("", "By agent:");
    for (const [agentId, s] of [...summary.byAgent.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      lines.push(`  ${formatStatsLine(agentId, s)}`);
    }
  }
  if (summary.byWeek.size > 0) {
    lines.push("", "By week:");
    for (const [week, s] of [...summary.byWeek.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      lines.push(`  ${formatStatsLine(week, s)}`);
    }
  }
  lines.push(
    "",
    `Cap pressure: always_cap=${summary.capHits.always_cap}, directive_chars=${summary.capHits.directive_chars}, situational_cap=${summary.capHits.situational_cap}`,
  );
  if (summary.droppedPolicies.size > 0) {
    const topDropped = [...summary.droppedPolicies.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 10)
      .map(([id, count]) => `${id} (${count})`)
      .join(", ");
    lines.push(`Most dropped situational policies: ${topDropped}`);
  }
  return lines.join("\n");
}

if (process.argv[1]?.endsWith("friction-report.ts")) {
  const stateDir = process.argv[2] ?? join(homedir(), ".loki", "state");
  const ledger = join(stateDir, FRICTION_LEDGER_FILE);
  if (!existsSync(ledger)) {
    console.log(`No friction ledger found at ${ledger}`);
    process.exit(0);
  }
  const summary = summarizeFrictionLedger(readFileSync(ledger, "utf8"));
  console.log(formatFrictionReport(summary));
}
