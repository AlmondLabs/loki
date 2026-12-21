import type { UsageLine, UsageOrigin, UsageSummary } from "../../../core/usage.ts";
import { Chip, Row } from "../components";
import { PERIOD_LABELS, PERIODS, hitRateText, modelName, money, originName, shareText, tokenCount, type UsagePeriod } from "../shared/usage-words";
import { UsageBars } from "../shared/usage-bars";
import { useUsage, type UsageApi } from "../shared/use-usage";
import { Block, Fact, PopUp, Setting } from "./layout";

export function UsagePage({ usage }: { usage: UsageApi }) {
  const { period, pick, setFilter, failed, summary, priced, seededUntil, agentName, narrowed } = useUsage(usage);
  if (!summary) return <Block title="Usage">{<Fact label="Ledger" value={failed ? "loki's daemon did not answer" : "Loading…"} />}</Block>;
  return (
    <>
      <SpendSection summary={summary} period={period} onPeriod={pick} narrowed={narrowed} onShowAll={() => setFilter({})} seededUntil={seededUntil} />
      <TokensSection summary={summary} />
      <Block title="By origin" help="Your chats, the helpers they started, and loki's background passes">
        <Breakdown lines={summary.by_origin} name={originName} priced={() => true} onPick={(key) => setFilter({ origin: key as UsageOrigin })} />
      </Block>
      <Block title="By agent">
        <Breakdown lines={summary.by_agent} name={agentName} priced={() => true} onPick={(key) => setFilter({ agent_id: key })} />
      </Block>
      <Block title="By model">
        <Breakdown lines={summary.by_model} name={modelName} priced={priced} onPick={(key) => setFilter({ model: key })} />
      </Block>
    </>
  );
}

function SpendSection({
  summary,
  period,
  onPeriod,
  narrowed,
  onShowAll,
  seededUntil,
}: {
  summary: UsageSummary;
  period: UsagePeriod;
  onPeriod: (p: UsagePeriod) => void;
  narrowed: string | null;
  onShowAll: () => void;
  seededUntil: string | null;
}) {
  const hourly = period === "24h";
  return (
    <Block title="Spend" help="Estimated at each provider's API prices; a subscription sign-in is billed by its plan, not by these">
      <Setting label="Period" help="Which window to sum spend and tokens over.">
        <PopUp label="Period" options={PERIODS} value={period} onPick={onPeriod} labels={PERIOD_LABELS} />
      </Setting>
      {narrowed && (
        <Fact
          label="Showing"
          value={
            <Chip label active onClick={onShowAll} aria-label={`Show everything, not only ${narrowed}`}>
              {narrowed} ×
            </Chip>
          }
        />
      )}
      <Fact
        label="Estimated"
        value={
          <span className="inline-flex items-baseline gap-2">
            <span style={{ fontSize: "var(--text-2xl)", fontWeight: 700 }}>{money(summary.cost.total)}</span>
            <span className="loki-meta">{tokenCount(summary.tokens.total)} tokens</span>
          </span>
        }
      />
      <Fact label={hourly ? "By hour" : "By day"} value={<UsageBars series={summary.series} hourly={hourly} />} />
      {summary.unpriced_tokens > 0 && (
        <Fact label="No price" value={`${tokenCount(summary.unpriced_tokens)} tokens from models with no known price, left out of the estimate`} />
      )}
      {summary.cost.other > 0 && seededUntil !== null && (
        <Fact
          label="Before"
          value={`${new Date(seededUntil).toLocaleDateString(undefined, { month: "short", day: "numeric" })}, cost comes from an earlier turn log and is not split by token type`}
        />
      )}
    </Block>
  );
}

function TokensSection({ summary }: { summary: UsageSummary }) {
  const { tokens, cost } = summary;
  return (
    <Block title="Tokens" help="What was sent fresh, read from the provider's cache or written to it, and what the model wrote back">
      <Fact label="Input" value={<Amount tokens={tokens.input} cost={cost.input} />} />
      <Fact label="Cache read" value={<Amount tokens={tokens.cache_read} cost={cost.cache_read} />} />
      <Fact label="Cache write" value={<Amount tokens={tokens.cache_write} cost={cost.cache_write} />} />
      <Fact
        label="Output"
        value={<Amount tokens={tokens.output} cost={cost.output} note={tokens.reasoning > 0 ? `${tokenCount(tokens.reasoning)} of it reasoning` : null} />}
      />
      {cost.other > 0 && <Fact label="Not split" value={money(cost.other)} />}
      <Fact label="Cache hit rate" value={summary.cache_hit_rate === null ? "—" : `${hitRateText(summary.cache_hit_rate)} of prompt input read from cache`} />
      <Fact label="Cache saved" value={`${money(summary.cache_savings)} against paying for the cache reads as fresh input`} />
    </Block>
  );
}

function Amount({ tokens, cost, note = null }: { tokens: number; cost: number; note?: string | null }) {
  return (
    <span>
      {tokenCount(tokens)}
      <span className="loki-meta" style={{ marginLeft: 8 }}>
        {money(cost)}
        {note ? ` · ${note}` : ""}
      </span>
    </span>
  );
}

function Breakdown({
  lines,
  name,
  priced,
  onPick,
}: {
  lines: UsageLine[];
  name: (key: string) => string;
  priced: (key: string) => boolean;
  onPick: (key: string) => void;
}) {
  if (lines.length === 0) return <Fact label="Nothing" value="No calls in this period" />;
  const known = (l: UsageLine) => priced(l.key) && (l.cost > 0 || l.tokens === 0);
  return (
    <div className="grid gap-0.5">
      {lines.map((l) => (
        <Row key={l.key} dense onClick={() => onPick(l.key)} title={`Show only ${name(l.key)}`}>
          <span
            className="grid grid-cols-[minmax(0,1fr)_80px_64px_72px_56px] items-center gap-3"
            style={{
              width: "100%",
              fontSize: "var(--text-sm)",
            }}
          >
            <span className="loki-truncate" title={l.key}>
              {name(l.key)}
            </span>
            <span aria-hidden style={{ height: 6, borderRadius: "var(--radius-sm)", background: "var(--loki-hover)" }}>
              <span
                className="block"
                style={{
                  height: "100%",
                  width: `${Math.round(l.share * 100)}%`,
                  borderRadius: "var(--radius-sm)",
                  background: "var(--loki-accent)",
                }}
              />
            </span>
            <span className="loki-meta whitespace-nowrap text-right" title="Share of prompt input read from cache">
              {l.cache_hit_rate === null ? "—" : `${hitRateText(l.cache_hit_rate)} hit`}
            </span>
            <span style={{ textAlign: "right" }}>{known(l) ? money(l.cost) : "No price"}</span>
            <span className="loki-meta" style={{ textAlign: "right" }}>
              {known(l) ? shareText(l.share) : tokenCount(l.tokens)}
            </span>
          </span>
        </Row>
      ))}
    </div>
  );
}
