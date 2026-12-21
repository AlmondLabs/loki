import type { ReactNode } from "react";
import type { UsageLine, UsageOrigin } from "../../../core/usage.ts";
import { UsageBars } from "../shared/usage-bars";
import { useUsage, type UsageApi } from "../shared/use-usage";
import { PERIOD_LABELS, PERIODS, hitRateText, modelName, money, originName, shareText, tokenCount } from "../shared/usage-words";
import { sentence } from "../components";
import { FactRow, MenuRow, RowGroup } from "./rows";
import { BackButton, PHONE_GROUP_NOTE, PHONE_TYPE, PageShell, safeX } from "./ui";

export function UsageScreen({ usage, banner, backLabel = "more", onBack }: { usage: UsageApi; banner?: ReactNode; backLabel?: string; onBack: () => void }) {
  const { period, pick, setFilter, failed, summary, priced, agentName, narrowed } = useUsage(usage);
  return (
    <PageShell left={<BackButton onClick={onBack} label={backLabel} />} title="Usage" banner={banner} memory="usage" flush>
      <div className="grid">
        <RowGroup title="Period" radio>
          {PERIODS.map((p) => (
            <MenuRow key={p} icon="clock" label={sentence(PERIOD_LABELS[p])} checked={period === p} onClick={() => pick(p)} />
          ))}
        </RowGroup>
        {!summary ? (
          <p className={PHONE_GROUP_NOTE} style={{ ...safeX(), ...PHONE_TYPE.meta, lineHeight: "var(--phone-leading)" }}>
            {failed ? "The Mac did not answer." : "Loading…"}
          </p>
        ) : (
          <>
            {narrowed && (
              <RowGroup title="Showing">
                <MenuRow icon="close" label={`Only ${narrowed}`} aside="Show all" onClick={() => setFilter({})} />
              </RowGroup>
            )}
            <RowGroup title="Estimated">
              <FactRow label="Cost" value={money(summary.cost.total)} />
              <FactRow label="Tokens" value={tokenCount(summary.tokens.total)} />
              <FactRow label="Cache hit rate" value={hitRateText(summary.cache_hit_rate)} />
              <FactRow label="Cache saved" value={money(summary.cache_savings)} />
              {summary.unpriced_tokens > 0 && <FactRow label="No price" value={`${tokenCount(summary.unpriced_tokens)} tokens`} />}
            </RowGroup>
            <div className={PHONE_GROUP_NOTE} style={{ ...safeX(), ...PHONE_TYPE.meta, lineHeight: "var(--phone-leading)" }}>
              <UsageBars series={summary.series} hourly={period === "24h"} />
            </div>
            <Lines
              title="By origin"
              lines={summary.by_origin}
              name={originName}
              priced={() => true}
              onPick={(key) => setFilter({ origin: key as UsageOrigin })}
            />
            <Lines title="By agent" lines={summary.by_agent} name={agentName} priced={() => true} onPick={(key) => setFilter({ agent_id: key })} />
            <Lines title="By model" lines={summary.by_model} name={modelName} priced={priced} onPick={(key) => setFilter({ model: key })} />
            <p className={PHONE_GROUP_NOTE} style={{ ...safeX(), ...PHONE_TYPE.meta, lineHeight: "var(--phone-leading)" }}>
              Estimated at each provider&apos;s API prices. A subscription sign-in is billed by its plan, not by these.
            </p>
          </>
        )}
      </div>
    </PageShell>
  );
}

function lineAside(l: UsageLine, known: boolean): string {
  const base = known ? `${money(l.cost)} · ${shareText(l.share)}` : `No price · ${tokenCount(l.tokens)}`;
  return l.cache_hit_rate === null ? base : `${base} · ${hitRateText(l.cache_hit_rate)} hit`;
}

function Lines({
  title,
  lines,
  name,
  priced,
  onPick,
}: {
  title: string;
  lines: UsageLine[];
  name: (key: string) => string;
  priced: (key: string) => boolean;
  onPick: (key: string) => void;
}) {
  if (lines.length === 0) return null;
  const known = (l: UsageLine) => priced(l.key) && (l.cost > 0 || l.tokens === 0);
  return (
    <RowGroup title={title}>
      {lines.map((l) => (
        <MenuRow key={l.key} icon="filter" label={name(l.key)} aside={lineAside(l, known(l))} onClick={() => onPick(l.key)} />
      ))}
    </RowGroup>
  );
}
