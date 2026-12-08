import { cn } from "@/lib/utils";
import { createContext, memo, useContext, useEffect, useState, type ReactNode } from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { BrainIcon, CheckCircleIcon, ChevronRightIcon, ListChecksIcon, WrenchIcon, XCircleIcon, type LucideIcon } from "lucide-react";
import type { PlanItem, TranscriptRow, WholeRow } from "../../../core/attention/transcript.ts";
import { isNamedStep, stepFailed, stepKind, stepName, stepTarget, stepTitle, stepIconOf, stepLines, workSummary, type StepLine } from "../shared/tool-steps";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Glyph, glyphOf } from "../shared/icons";
import { AgentPlan, planProgress } from "./agent-plan";
import { thoughtOf, thoughtWords } from "./thought";

export const StepsLoad = createContext<((row: number) => Promise<WholeRow | null>) | null>(null);

const fetched = new WeakMap<TranscriptRow, WholeRow>();
const ownWhole = (row: TranscriptRow): WholeRow => ({ step: row.tool ?? null, detail: row.detail ?? null });
const fills = (row: TranscriptRow, whole: WholeRow | null): whole is WholeRow => (row.role === "event" ? !!whole?.detail : !!whole?.step);

export function useWhole(row: TranscriptRow): { whole: WholeRow | undefined; state: "ready" | "loading" | "failed"; retry: () => void } {
  const load = useContext(StepsLoad);
  const lean = row.tool?.row ?? row.row;
  const [got, setGot] = useState<{ row: TranscriptRow; whole: WholeRow | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const have = fetched.get(row) ?? (got?.row === row ? got.whole : undefined);
  useEffect(() => {
    if (lean === undefined || !load || fetched.has(row)) return;
    let live = true;
    void load(lean).then((whole) => {
      const filled = fills(row, whole) ? whole : null;
      if (filled) fetched.set(row, filled);
      if (live) setGot({ row, whole: filled });
    });
    return () => {
      live = false;
    };
  }, [row, lean, load, attempt]);
  if (lean === undefined || !load) return { whole: ownWhole(row), state: "ready", retry: () => {} };
  if (have) return { whole: have, state: "ready", retry: () => {} };
  return {
    whole: undefined,
    state: have === null ? "failed" : "loading",
    retry: () => {
      setGot(null);
      setAttempt((n) => n + 1);
    },
  };
}

export function EventDetail({ row }: { row: TranscriptRow }) {
  const { whole, state, retry } = useWhole(row);
  if (state === "loading") return <p className="m-0 text-xs text-muted-foreground">Loading…</p>;
  if (state === "failed")
    return (
      <p className="m-0 flex items-center gap-2 text-xs text-muted-foreground">
        Could not load this step.{" "}
        <Button size="xs" variant="outline" onClick={retry}>
          Try Again
        </Button>
      </p>
    );
  return whole?.detail ? (
    <pre className="mt-2 ml-3 max-h-56 overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-words rounded-md border border-loki-border bg-loki-well p-2 text-xs text-loki-fg">
      {whole.detail}
    </pre>
  ) : null;
}

type Filter = "all" | "failed" | "steps" | "housekeeping";
const FILTER_FROM = 8;
const FILTERS: ReadonlyArray<[Filter, string]> = [
  ["all", "all"],
  ["failed", "failed"],
  ["steps", "steps"],
  ["housekeeping", "files and search"],
];
const KEEP: Record<Filter, (row: TranscriptRow) => boolean> = { all: () => true, failed: stepFailed, steps: isNamedStep, housekeeping: (r) => !isNamedStep(r) };
const isFilter = (v: unknown): v is Filter => FILTERS.some(([f]) => f === v);

export const Work = memo(
  function Work({
    rows: all,
    thoughts: after = NO_ROWS,
    running,
    arrived,
    waiting = false,
    planAsBefore = false,
  }: {
    rows: TranscriptRow[];
    thoughts?: readonly TranscriptRow[];
    running: boolean;
    arrived: boolean;
    waiting?: boolean;
    planAsBefore?: boolean;
  }) {
    const plan = stretchPlan(all);
    const rows = all.filter((r) => !r.tool?.plan);
    const [open, setOpen] = useState(false);
    const [at, setAt] = useState<number | null>(null);
    const [filter, setFilter] = useState<Filter>("all");
    const lines = stepLines(rows);
    const show = () => {
      setAt(null);
      setFilter("all");
      setOpen(true);
    };
    const listed: Array<{ step: number } | { thought: TranscriptRow }> = [
      ...all.flatMap((r) => {
        const k = rows.indexOf(r);
        return [...(r.thought ? [{ thought: r }] : []), ...(k >= 0 && KEEP[filter](r) ? [{ step: k }] : [])];
      }),
      ...after.map((r) => ({ thought: r })),
    ].filter((item) => "step" in item || filter === "all");
    const HeaderIcon = running ? WrenchIcon : ListChecksIcon;
    return (
      <div data-row="tool" data-arrived={arrived || undefined} className="flex flex-col gap-2">
        {plan && (planAsBefore ? <PlanAsBefore items={plan} /> : <AgentPlan items={plan} />)}
        {rows.length > 0 && (
          <Collapsible.Root open={open} onOpenChange={(next) => (next ? show() : setOpen(false))} className="not-prose max-w-none">
            <Collapsible.Trigger
              className={cn(
                "-ml-2 flex w-fit max-w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-loki-hover hover:text-foreground",
                running && !waiting && "shimmer",
              )}
            >
              <ChevronRightIcon className={cn("size-4 flex-none transition-transform", open ? "rotate-90" : "rotate-0")} />
              <HeaderIcon className="size-4 flex-none" />
              <span className="min-w-0 text-left">{waiting ? "Waiting on you" : workSummary(rows, running)}</span>
            </Collapsible.Trigger>
            <Collapsible.Panel className="mt-2 ml-2 space-y-3 border-l border-loki-border pl-4 text-popover-foreground">
              {rows.length > FILTER_FROM && (
                <ToggleGroup
                  aria-label="Show"
                  value={[filter]}
                  onValueChange={(v: unknown[]) => {
                    if (isFilter(v[0])) setFilter(v[0]);
                  }}
                  className="flex w-fit flex-row items-center gap-2 border-b border-loki-border"
                >
                  {FILTERS.map(([f, label]) => {
                    const n = rows.filter(KEEP[f]).length;
                    if (f === "failed" && !n) return null;
                    return (
                      <Toggle
                        key={f}
                        value={f}
                        className="inline-flex h-7 shrink-0 cursor-default items-center justify-center gap-1 border-0 border-b-2 border-transparent bg-transparent px-2 text-xs font-normal whitespace-nowrap text-loki-muted transition-colors hover:text-loki-fg aria-pressed:border-loki-fg aria-pressed:font-semibold aria-pressed:text-loki-fg"
                      >
                        {label} <span className="text-muted-foreground tabular-nums">{n}</span>
                      </Toggle>
                    );
                  })}
                </ToggleGroup>
              )}
              {listed.map((item, i) =>
                "step" in item ? (
                  <Step
                    key={`s${item.step}`}
                    row={rows[item.step]}
                    line={lines[item.step]}
                    active={running && item.step === rows.length - 1}
                    waiting={waiting}
                    open={at === item.step}
                    onToggle={() => setAt(at === item.step ? null : item.step)}
                  />
                ) : (
                  <ThoughtStep key={`t${i}`} row={item.thought} />
                ),
              )}
            </Collapsible.Panel>
          </Collapsible.Root>
        )}
      </div>
    );
  },
  (a, b) =>
    a.running === b.running &&
    a.arrived === b.arrived &&
    a.waiting === b.waiting &&
    a.planAsBefore === b.planAsBefore &&
    (a.thoughts?.length ?? 0) === (b.thoughts?.length ?? 0) &&
    (a.thoughts ?? NO_ROWS).every((r, i) => r === b.thoughts?.[i]) &&
    a.rows.length === b.rows.length &&
    a.rows.every((r, i) => r === b.rows[i]),
);

const NO_ROWS: readonly TranscriptRow[] = [];

function StepRow({
  icon: StepIcon,
  status = "complete",
  label,
  className,
  children,
}: {
  icon: LucideIcon;
  status?: "complete" | "active" | "pending";
  label: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex gap-2 text-sm fade-in-0 slide-in-from-top-2 animate-in",
        status === "active" ? "text-foreground" : status === "pending" ? "text-muted-foreground/50" : "text-muted-foreground",
        className,
      )}
    >
      <div className="relative mt-0.5">
        <StepIcon className="size-4" />
        <div className="-mx-px absolute top-7 bottom-0 left-1/2 w-px bg-border" />
      </div>
      <div className="flex-1 space-y-2 overflow-hidden">
        <div>{label}</div>
        {children}
      </div>
    </div>
  );
}

function ThoughtStep({ row }: { row: TranscriptRow }) {
  const [open, setOpen] = useState(false);
  const t = thoughtOf([row]);
  if (!t) return null;
  return (
    <StepRow
      icon={BrainIcon}
      status="complete"
      label={
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="cursor-pointer text-left hover:text-foreground">
          {thoughtWords(t.seconds)}
        </button>
      }
    >
      {open && <p className="m-0 text-xs whitespace-pre-wrap text-muted-foreground">{t.text}</p>}
    </StepRow>
  );
}

export const stretchPlan = (rows: readonly TranscriptRow[]): readonly PlanItem[] | null => [...rows].reverse().find((r) => r.tool?.plan)?.tool?.plan ?? null;

export const samePlan = (a: readonly PlanItem[] | null, b: readonly PlanItem[] | null): boolean =>
  a !== null && b !== null && a.length === b.length && a.every((item, i) => item.content === b[i].content && item.status === b[i].status);

function PlanAsBefore({ items }: { items: readonly PlanItem[] }) {
  return (
    <p data-plan="as-before" className="m-0 flex items-center gap-2 text-xs text-muted-foreground">
      <ListChecksIcon aria-hidden className="size-4" />
      plan as before · {planProgress(items)}
    </p>
  );
}

export function Step({
  row,
  line,
  active,
  waiting,
  open,
  onToggle,
}: {
  row: TranscriptRow;
  line: StepLine;
  active: boolean;
  waiting: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const failed = stepFailed(row);
  const asking = active && waiting;
  const tag = asking ? "Waiting" : line.tag;
  return (
    <StepRow
      icon={glyphOf(line.icon)}
      status={active ? "active" : "complete"}
      className={!active && !failed && isNamedStep(row) ? "text-foreground" : undefined}
      label={
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${line.full}, ${tag}`}
          title={line.full}
          onClick={onToggle}
          className="flex w-full min-w-0 cursor-pointer items-baseline gap-3 text-left hover:text-foreground"
        >
          {active && !waiting ? <span className="shimmer min-w-0 truncate">{line.title}</span> : <span className="min-w-0 truncate">{line.title}</span>}
          <span className={cn("ml-auto shrink-0 text-xs", failed ? "text-loki-negative" : asking ? "text-loki-attention" : "text-muted-foreground")}>
            {tag}
          </span>
        </button>
      }
    >
      {open && <StepOpened row={row} running={active} />}
    </StepRow>
  );
}

export function StepOpened({ row, running }: { row: TranscriptRow; running: boolean }) {
  const { whole, state, retry } = useWhole(row);
  if (state === "loading") return <p className="m-0 text-xs text-muted-foreground">Loading this step…</p>;
  if (state === "failed")
    return (
      <p className="m-0 flex items-center gap-2 text-xs text-muted-foreground">
        Could not load this step
        <Button size="xs" variant="outline" onClick={retry}>
          Try Again
        </Button>
      </p>
    );
  const kind = stepKind(row);
  const failed = stepFailed(row);
  if (row.role === "event" || kind === "agent" || kind === "background") {
    const t = whole?.step ?? null;
    const command = row.role === "event" ? row.command : undefined;
    const asked = row.role === "event" ? undefined : t?.input;
    const said = whole?.detail ?? t?.output ?? null;
    return (
      <Collapsible.Root defaultOpen>
        <Collapsible.Trigger className="group flex w-full cursor-pointer items-center gap-2 text-left text-sm text-muted-foreground hover:text-foreground">
          <Glyph icon={glyphOf(stepIconOf(row))} size={16} />
          <p className="min-w-0 truncate text-sm">{stepTarget(row) ?? stepName(row)}</p>
          <ChevronRightIcon className="size-3.5 shrink-0 text-loki-muted transition-transform group-data-[panel-open]:rotate-90" />
        </Collapsible.Trigger>
        <Collapsible.Panel className="text-popover-foreground">
          <div className="mt-4 space-y-2 border-l-2 border-muted pl-4">
            {command && (
              <div className="space-y-2 text-sm text-muted-foreground">
                <h4 className="font-semibold text-xs">Command</h4>
                <pre className="m-0 font-mono text-xs whitespace-pre-wrap">{command}</pre>
              </div>
            )}
            {asked && (
              <div className="space-y-2 text-sm text-muted-foreground">
                <h4 className="font-semibold text-xs">Asked</h4>
                <p className="m-0 whitespace-pre-wrap">{asked}</p>
              </div>
            )}
            {said ? (
              <div className="text-sm text-muted-foreground">
                <pre className={failed ? "m-0 font-mono text-xs whitespace-pre-wrap text-loki-negative" : "m-0 font-mono text-xs whitespace-pre-wrap"}>
                  {said}
                </pre>
              </div>
            ) : (
              <div className="text-sm text-muted-foreground">{running ? "still working" : "nothing more was recorded"}</div>
            )}
          </div>
        </Collapsible.Panel>
      </Collapsible.Root>
    );
  }
  const t = whole?.step;
  const shell = kind === "command";
  const statusText = running ? "running" : failed ? "failed" : "done";
  return (
    <div className="not-prose mb-0 w-full rounded-md border">
      <div className="flex w-full items-center gap-2 p-3">
        <WrenchIcon className="size-4 text-muted-foreground" />
        <span className="font-semibold text-sm">{stepTitle(stepName(row))}</span>
        <Badge className="gap-1 rounded-sm text-xs" variant="secondary">
          {failed ? (
            <XCircleIcon className="size-4 text-loki-negative" />
          ) : (
            <CheckCircleIcon className={cn("size-4", running ? "animate-pulse text-muted-foreground" : "text-loki-positive")} />
          )}
          {statusText}
        </Badge>
      </div>
      {t?.description && <p className="m-0 px-4 pt-3 text-xs text-muted-foreground">{t.description}</p>}
      {t?.input && (
        <div className="space-y-2 overflow-hidden p-4">
          <h4 className="font-semibold text-muted-foreground text-xs">{shell ? "Command" : "Input"}</h4>
          <pre className="overflow-hidden break-words rounded-md bg-muted/50 p-3 font-mono text-xs whitespace-pre-wrap">{t.input}</pre>
        </div>
      )}
      {t?.output ? (
        <div className="space-y-2 p-4">
          <h4 className="font-semibold text-muted-foreground text-xs">{failed ? "output · failed" : "output"}</h4>
          <div
            className={cn("overflow-hidden rounded-md text-xs [&_table]:w-full", failed ? "bg-destructive/10 text-destructive" : "bg-muted/50 text-foreground")}
          >
            <pre className="p-3 font-mono whitespace-pre-wrap break-words">{t.output}</pre>
          </div>
        </div>
      ) : (
        <p className="m-0 px-4 pb-3 text-xs text-muted-foreground">
          {running ? "nothing came back yet" : failed ? "it failed without saying why" : "no output was recorded"}
        </p>
      )}
    </div>
  );
}
