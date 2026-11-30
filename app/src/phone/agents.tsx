import { useEffect, useEffectEvent, useMemo, useState, type ReactNode } from "react";
import type { AttentionItem } from "../../../core/attention/model.ts";
import type { AgentDetails, AgentsApi } from "../agents/agents";
import { ago } from "../shared/ago";
import { READING, answered, valueOf, type Fetched } from "../shared/fetched";
import { avatarUrl } from "../workspace/env";

import { AGENT_FILTERS, agentLine, agentRows, agentsShown, type AgentFilter, type AgentRowModel, type LinkState } from "./model";
import { navigate } from "./router";
import { Avatar, PhoneRow, SkeletonRows } from "./rows";
import { Button, Chip } from "../components";
import { Scroll, TopBar } from "./ui";
import type { ChatSummary } from "../../../core/frame-types.ts";

export type PhoneAgentsApi = Pick<AgentsApi, "get" | "read" | "log" | "diff">;

const cache = new Map<string, AgentDetails>();
const inflight = new Map<string, Promise<AgentDetails | null>>();
export const knownDescription = (agentId: string): string | null => cache.get(agentId)?.agent.description ?? null;
export function useAgentDetails(api: PhoneAgentsApi, agentId: string | null): Fetched<AgentDetails> {
  const [d, setD] = useState<Fetched<AgentDetails>>(READING);
  const fetchDetails = useEffectEvent((id: string) => api.get(id));
  useEffect(() => {
    if (!agentId || cache.get(agentId) !== undefined) return;
    let live = true;
    let p = inflight.get(agentId);
    if (!p) {
      p = fetchDetails(agentId).then((r) => {
        if (r) cache.set(agentId, r);
        inflight.delete(agentId);
        return r;
      });
      inflight.set(agentId, p);
    }
    void p.then((r) => live && setD(answered(r)));
    return () => {
      live = false;
    };
  }, [agentId]);
  const hit = agentId ? cache.get(agentId) : undefined;
  return hit ? { kind: "read", value: hit } : d;
}

const kept = new Map<"filter", AgentFilter>();

export function Agents({
  agents,
  loaded,
  link,
  desks,
  items,
  api,
  banner,
}: {
  agents: Array<{ id: string; name: string }>;
  loaded: boolean;
  link: LinkState;
  desks: ChatSummary[];
  items: AttentionItem[];
  api: PhoneAgentsApi;
  banner?: ReactNode;
}) {
  const [filter, setFilterState] = useState<AgentFilter>(() => kept.get("filter") ?? "all");
  const setFilter = (f: AgentFilter) => {
    kept.set("filter", f);
    setFilterState(f);
  };
  const rows = useMemo(() => agentRows(agents, desks, items), [agents, desks, items]);
  const shown = agentsShown(rows, filter);
  const running = rows.filter((r) => r.running).length;
  return (
    <div className="loki-phone-page relative flex-1 min-h-0 flex flex-col">
      <TopBar
        title="Agents"
        sub={
          rows.length ? (
            <span>
              {rows.length === 1 ? "1 agent" : `${rows.length} agents`}
              {running ? ` · ${running} running` : ""}
            </span>
          ) : undefined
        }
        banner={banner}
      />
      <Scroll memory="agents" flush>
        {rows.length > 0 && (
          <div
            role="group"
            aria-label="Show"
            className="loki-phone-chips flex gap-2 overflow-x-auto pt-3 pb-2"
            style={{ paddingLeft: "calc(var(--phone-gutter) + var(--phone-safe-left))", paddingRight: "calc(var(--phone-gutter) + var(--phone-safe-right))" }}
          >
            {AGENT_FILTERS.map((f) => (
              <Chip key={f.id} touch active={filter === f.id} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
                {f.label}
              </Chip>
            ))}
          </div>
        )}
        <ul aria-label="Agents" className="list-none m-0 p-0">
          {shown.map((r) => (
            <AgentRow key={r.id} row={r} api={api} />
          ))}
        </ul>
        {rows.length === 0 ? (
          !loaded ? (
            link === "offline" ? (
              <p
                className="grid justify-items-center gap-3 m-0 py-6 text-loki-muted text-center"
                style={{
                  fontSize: "var(--phone-text-body)",
                  paddingLeft: "calc(var(--phone-gutter) + var(--phone-safe-left))",
                  paddingRight: "calc(var(--phone-gutter) + var(--phone-safe-right))",
                }}
              >
                The Mac is unreachable. Agents show once it answers.
              </p>
            ) : (
              <SkeletonRows label="Asking the Mac…" />
            )
          ) : (
            <div
              className="grid justify-items-center gap-3 m-0 py-6 text-loki-muted text-center"
              style={{
                fontSize: "var(--phone-text-body)",
                paddingLeft: "calc(var(--phone-gutter) + var(--phone-safe-left))",
                paddingRight: "calc(var(--phone-gutter) + var(--phone-safe-right))",
              }}
            >
              <p className="m-0 font-bold text-loki-fg" style={{ fontSize: "var(--phone-text-emph)" }}>
                No agents yet
              </p>
              <p className="m-0">Make one in loki on the Mac; it shows here at once.</p>
            </div>
          )
        ) : (
          shown.length === 0 && (
            <div
              className="grid justify-items-center gap-3 m-0 py-6 text-loki-muted text-center"
              style={{
                fontSize: "var(--phone-text-body)",
                paddingLeft: "calc(var(--phone-gutter) + var(--phone-safe-left))",
                paddingRight: "calc(var(--phone-gutter) + var(--phone-safe-right))",
              }}
            >
              <p className="m-0">{filter === "running" ? "No agent is working right now." : "Nothing waits on you."}</p>
              <Button size="touch" tone="paper" onClick={() => setFilter("all")}>
                Show All Agents
              </Button>
            </div>
          )
        )}
      </Scroll>
    </div>
  );
}

function AgentRow({ row, api }: { row: AgentRowModel; api: PhoneAgentsApi }) {
  const fetched = useAgentDetails(api, row.id);
  const d = valueOf(fetched);
  const name = d?.agent.name ?? row.name;
  const line = fetched.kind === "unanswered" ? agentLine(row, "No local record on this Mac") : agentLine(row, d?.agent.description);
  return (
    <PhoneRow
      lead={<Avatar name={name} src={avatarUrl(row.id)} presence={row.running} />}
      title={name}
      preview={line}
      time={d?.lastCommit ? ago(d.lastCommit.at) : null}
      badge={row.waiting || null}
      unread={row.waiting > 0}
      label={`${name}, ${line}`}
      launch={`agent:${row.id}`}
      onOpen={() => navigate({ kind: "agent", agentId: row.id })}
    />
  );
}
