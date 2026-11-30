import { createContext, memo, useContext, useEffect, useState } from "react";
import type { TranscriptRow, WholeRow } from "../../../core/attention/transcript.ts";
import { Button, Sheet } from "../components";
import { Icon } from "../shared/icons";
import { PHONE_SOLID_SHEET, PHONE_SOLID_SHEET_STYLE } from "../phone/ui";
import {
  isNamedStep,
  lastFailure,
  stepFailed,
  stepIcon,
  stepKind,
  stepName,
  stepTarget,
  stepTitle,
  stepLines,
  stepVerbOf,
  workSummary,
  type StepLine as StepLineText,
} from "../shared/tool-steps";

export const StepsTouch = createContext(false);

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

const STEPS_NONE = "m-0 text-loki-muted in-[.loki-phone]:text-sm";
const STEPS_HEADING = "m-0 mb-1 text-xs font-semibold text-loki-muted in-[.loki-phone]:mb-2 in-[.loki-phone]:text-sm in-[.loki-phone]:font-bold";
const STEPS_CODE =
  "m-0 overflow-auto whitespace-pre-wrap rounded-lg border border-loki-border bg-loki-panel p-2 font-mono text-xs leading-snug text-loki-fg wrap-anywhere data-[failed]:border-loki-negative in-[.loki-phone]:max-h-none in-[.loki-phone]:py-3 in-[.loki-phone]:px-4 in-[.loki-phone]:rounded-xl";

function NotLoaded({ retry }: { retry: () => void }) {
  return (
    <p className={STEPS_NONE}>
      Could not load this step.{" "}
      <Button size="sm" onClick={retry}>
        Try Again
      </Button>
    </p>
  );
}

export const ToolSteps = memo(
  function ToolSteps({ rows, running, arrived }: { rows: TranscriptRow[]; running: boolean; arrived?: true }) {
    const touch = useContext(StepsTouch);
    const [open, setOpen] = useState(false);
    const [at, setAt] = useState<number | null>(null);
    const failure = running ? null : lastFailure(rows);
    const show = (step: number | null) => {
      setAt(step);
      setOpen(true);
    };
    return (
      <div data-row="tool" data-arrived={arrived} className="loki-steps my-0.5 ml-3 font-sans text-xs text-loki-muted">
        <button
          type="button"
          className="loki-steps-line inline-flex max-w-full cursor-pointer items-center gap-1 border-0 bg-transparent px-0 py-0.5 text-left font-inherit text-inherit hover:text-loki-fg"
          data-running={running || undefined}
          aria-expanded={open}
          onClick={() => (open ? setOpen(false) : show(null))}
        >
          <span className="loki-steps-label">{workSummary(rows, running)}</span>
          <Icon name={!touch && open ? "chevron-down" : "chevron-right"} size={14} className="flex-none opacity-70" />
        </button>
        {failure !== null && touch && (
          <button
            type="button"
            className="loki-steps-failure mb-0.5 flex max-w-full cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left font-inherit text-loki-negative"
            onClick={() => show(failure)}
          >
            <Icon name="close" size={12} />
            <span className="loki-truncate">{stepTarget(rows[failure]) ?? stepName(rows[failure])}</span>
            <span>failed</span>
          </button>
        )}
        {open &&
          (touch ? (
            <StepsSheet rows={rows} title={workSummary(rows)} start={at} onClose={() => setOpen(false)} />
          ) : (
            <StepsList rows={rows} openAt={at} onOpen={setAt} />
          ))}
      </div>
    );
  },
  (a, b) => a.running === b.running && a.arrived === b.arrived && a.rows.length === b.rows.length && a.rows.every((r, i) => r === b.rows[i]),
);

function StepText({ row, line }: { row: TranscriptRow; line: StepLineText }) {
  return (
    <span className="grid min-w-0 flex-1">
      <span className="loki-truncate inline-flex items-baseline gap-2 text-loki-fg in-[.loki-phone]:text-base in-[.loki-phone]:in-data-[minor]:text-sm in-[.loki-phone]:in-data-[minor]:text-loki-muted">
        <span className="loki-truncate">{stepVerbOf(row)}</span>
        {stepFailed(row) && <span className="text-loki-negative">Failed</span>}
      </span>
      <span className="loki-truncate in-[.loki-phone]:text-sm in-[.loki-phone]:text-loki-muted">{line.title}</span>
    </span>
  );
}

function StepOneLine({ row, line }: { row: TranscriptRow; line: StepLineText }) {
  return (
    <span className="flex min-w-0 flex-1 items-baseline gap-3">
      <span className="loki-truncate inline-flex items-baseline gap-2 text-loki-fg">{line.title}</span>
      <span className={`ml-auto flex-none text-xs ${stepFailed(row) ? "text-loki-negative" : "text-loki-muted"}`} data-failed={stepFailed(row) || undefined}>
        {line.tag}
      </span>
    </span>
  );
}

export function StepDetail({ row }: { row: TranscriptRow }) {
  return row.role === "event" ? <EventResult row={row} /> : <ToolDetail row={row} />;
}

function EventResult({ row }: { row: TranscriptRow }) {
  const { whole, state, retry } = useWhole(row);
  if (state === "loading") return <p className={STEPS_NONE}>Loading this step…</p>;
  if (state === "failed") return <NotLoaded retry={retry} />;
  if (!whole?.detail && !row.command) return <p className={STEPS_NONE}>Nothing more was recorded for this step.</p>;
  return (
    <div className="mt-1 mr-0 mb-2 ml-6 grid gap-2 in-[.loki-phone]:m-0 in-[.loki-phone]:gap-4 in-[.loki-phone]:pb-2">
      {row.command && (
        <section>
          <h3 className={STEPS_HEADING}>Command</h3>
          <pre className={STEPS_CODE} style={{ maxHeight: 240 }}>
            {row.command}
          </pre>
        </section>
      )}
      {whole?.detail ? (
        <section>
          <h3 className={STEPS_HEADING}>{stepKind(row) === "skill" ? "Skill" : stepFailed(row) ? "Result · failed" : "Result"}</h3>
          <pre className={STEPS_CODE} style={{ maxHeight: 240 }} data-failed={stepFailed(row) || undefined}>
            {whole.detail}
          </pre>
        </section>
      ) : (
        <p className={STEPS_NONE}>Nothing more was recorded for this step.</p>
      )}
    </div>
  );
}

export function EventDetail({ row }: { row: TranscriptRow }) {
  const { whole, state, retry } = useWhole(row);
  if (state === "loading") return <p className={STEPS_NONE}>Loading…</p>;
  if (state === "failed") return <NotLoaded retry={retry} />;
  return whole?.detail ? (
    <pre
      className="mt-2 ml-3 overflow-auto whitespace-pre-wrap break-words rounded-md border border-loki-border bg-loki-well p-2 text-xs text-loki-fg"
      style={{ maxHeight: 220 }}
    >
      {whole.detail}
    </pre>
  ) : null;
}

function ToolDetail({ row }: { row: TranscriptRow }) {
  const { whole, state, retry } = useWhole(row);
  const t = whole?.step ?? undefined;
  const kind = stepKind(row);
  const inputHeading = kind === "agent" ? "Asked" : stepIcon(stepName(row)) === "terminal" ? "Command" : "Input";
  if (state === "loading") return <p className={STEPS_NONE}>Loading this step…</p>;
  if (state === "failed") return <NotLoaded retry={retry} />;
  if (!t?.input && !t?.output && !t?.description) return <p className={STEPS_NONE}>No input or output was recorded for this step.</p>;
  return (
    <div className="mt-1 mr-0 mb-2 ml-6 grid gap-2 in-[.loki-phone]:m-0 in-[.loki-phone]:gap-4 in-[.loki-phone]:pb-2">
      {t.description && (
        <section>
          <h3 className={STEPS_HEADING}>Description</h3>
          <p className="m-0 rounded-lg border border-loki-border bg-loki-panel p-2 leading-snug text-loki-fg wrap-anywhere in-[.loki-phone]:py-3 in-[.loki-phone]:px-4 in-[.loki-phone]:rounded-xl">
            {t.description}
          </p>
        </section>
      )}
      {t.input && (
        <section>
          <h3 className={STEPS_HEADING}>{inputHeading}</h3>
          <pre className={STEPS_CODE} style={{ maxHeight: 240 }}>
            {t.input}
          </pre>
        </section>
      )}
      <section>
        <h3 className={STEPS_HEADING}>{t.failed ? "Output · failed" : "Output"}</h3>
        {t.output ? (
          <pre className={STEPS_CODE} style={{ maxHeight: 240 }} data-failed={t.failed || undefined}>
            {t.output}
          </pre>
        ) : (
          <p className={STEPS_NONE}>{t.failed ? "It failed without saying why." : "Nothing came back yet."}</p>
        )}
      </section>
    </div>
  );
}

type Filter = "all" | "failed" | "steps" | "housekeeping";
const FILTER_FROM = 8;
const CHIPS: ReadonlyArray<[Filter, string]> = [
  ["all", "All"],
  ["failed", "Failed"],
  ["steps", "Steps"],
  ["housekeeping", "Files and search"],
];
const KEEP: Record<Filter, (row: TranscriptRow) => boolean> = { all: () => true, failed: stepFailed, steps: isNamedStep, housekeeping: (r) => !isNamedStep(r) };

const shownSteps = (rows: TranscriptRow[], f: Filter): number[] => rows.flatMap((r, k) => (KEEP[f](r) ? [k] : []));

function Filters({ rows, value, onChange }: { rows: TranscriptRow[]; value: Filter; onChange: (f: Filter) => void }) {
  if (rows.length <= FILTER_FROM) return null;
  return (
    <div className="mb-1 flex flex-wrap gap-2 border-b border-loki-border pt-0.5 pb-2" role="group" aria-label="Show">
      {CHIPS.map(([f, label]) => {
        const n = rows.filter(KEEP[f]).length;
        if (f === "failed" && !n) return null;
        return (
          <button
            key={f}
            type="button"
            className={`cursor-pointer rounded-full border bg-transparent px-2 py-0.5 font-inherit ${
              value === f ? "border-loki-accent text-loki-fg" : "border-loki-border text-loki-muted"
            }`}
            aria-pressed={value === f}
            onClick={() => onChange(f)}
          >
            {label} <span className="tabular-nums opacity-80">{n}</span>
          </button>
        );
      })}
    </div>
  );
}

function StepLine({ row, line, size, twoLines = false }: { row: TranscriptRow; line: StepLineText; size: number; twoLines?: boolean }) {
  return (
    <>
      <Icon name={line.icon} size={size} className="mt-px flex-none in-[.loki-phone]:mt-0 in-[.loki-phone]:text-loki-muted" />
      {twoLines ? <StepText row={row} line={line} /> : <StepOneLine row={row} line={line} />}
    </>
  );
}

function StepsList({ rows, openAt, onOpen }: { rows: TranscriptRow[]; openAt: number | null; onOpen: (at: number | null) => void }) {
  const [filter, setFilter] = useState<Filter>(openAt !== null && stepFailed(rows[openAt]) && rows.length > FILTER_FROM ? "failed" : "all");
  const lines = stepLines(rows);
  return (
    <div className="mt-1 mb-2 rounded-lg border border-loki-border bg-loki-panel p-2" style={{ maxWidth: 720 }}>
      <Filters rows={rows} value={filter} onChange={setFilter} />
      <ol className="my-1 grid list-none gap-0.5 p-0">
        {shownSteps(rows, filter).map((at) => (
          <li key={at}>
            <button
              type="button"
              className="loki-steps-step -ml-1 flex w-full cursor-pointer list-none items-start gap-2 rounded-md border-0 bg-transparent p-1 text-left font-inherit text-inherit hover:bg-loki-hover data-[minor]:py-0.5"
              data-minor={!isNamedStep(rows[at]) || undefined}
              aria-expanded={openAt === at}
              aria-label={`${lines[at].full}, ${lines[at].tag}`}
              title={lines[at].full}
              onClick={() => onOpen(openAt === at ? null : at)}
            >
              <StepLine row={rows[at]} line={lines[at]} size={16} />
            </button>
            {openAt === at && <StepDetail row={rows[at]} />}
          </li>
        ))}
      </ol>
    </div>
  );
}

function StepsSheet({ rows, title, start, onClose }: { rows: TranscriptRow[]; title: string; start: number | null; onClose: () => void }) {
  const [at, setAt] = useState<number | null>(start);
  const step = at === null ? null : rows[at];
  const lines = stepLines(rows);
  return (
    <Sheet label={step ? stepName(step) : title} onClose={onClose} placement="bottom" className={PHONE_SOLID_SHEET} style={PHONE_SOLID_SHEET_STYLE}>
      <div className="grid justify-items-center gap-2 touch-none">
        <span aria-hidden className="w-9 h-1 rounded-full bg-loki-control-border" />
        <div className="w-full grid grid-cols-[44px_minmax(0,1fr)] items-center gap-3 pb-3">
          {step ? (
            <button
              type="button"
              className="grid place-items-center w-11 h-11 p-0 border-0 rounded-full bg-loki-hover text-loki-fg cursor-pointer"
              aria-label="Back to the steps"
              onClick={() => setAt(null)}
            >
              <Icon name="back" size={20} />
            </button>
          ) : (
            <button
              type="button"
              className="grid place-items-center w-11 h-11 p-0 border-0 rounded-full bg-loki-hover text-loki-fg cursor-pointer"
              aria-label="Close"
              onClick={onClose}
            >
              <Icon name="close" size={20} />
            </button>
          )}
          <h2 className="m-0 truncate text-left font-bold" style={{ fontSize: "var(--phone-text-emph)" }}>
            {step ? stepTitle(stepName(step)) : title}
          </h2>
        </div>
      </div>
      {step ? (
        <StepDetail row={step} />
      ) : (
        <ol className="list-none m-0 p-0 pb-2 [&>li]:relative [&>li+li]:before:content-[''] [&>li+li]:before:absolute [&>li+li]:before:left-5 [&>li+li]:before:-top-3 [&>li+li]:before:w-px [&>li+li]:before:h-6 [&>li+li]:before:bg-loki-border">
          {rows.map((row, k) => (
            <li key={k}>
              <button
                type="button"
                className="flex w-full min-h-16 items-center gap-4 py-2 px-3 border-0 rounded-xl bg-transparent text-loki-fg text-left cursor-pointer active:bg-loki-hover data-[minor]:min-h-13"
                data-minor={!isNamedStep(row) || undefined}
                onClick={() => setAt(k)}
              >
                <StepLine row={row} line={lines[k]} size={20} twoLines />
                <Icon name="chevron-right" size={18} className="flex-none self-center text-loki-muted" />
              </button>
            </li>
          ))}
        </ol>
      )}
    </Sheet>
  );
}
