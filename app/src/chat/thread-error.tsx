import { useState } from "react";
import { ChevronRightIcon } from "lucide-react";
import { MOVE_OUT_OF_REACH } from "../../../core/frame-client.ts";
import { Button } from "../components";
import type { TranscriptRow } from "./transcript";
import { readTurnError, retryMessage } from "./turn-error";

export function ThreadError({
  error,
  rows,
  onRetry,
  onKeepHere,
}: {
  error: string;
  rows: TranscriptRow[];
  onRetry?: (text: string) => void;
  onKeepHere?: () => Promise<string | null>;
}) {
  const [open, setOpen] = useState(false);
  const e = readTurnError(error);
  const retry = onRetry ? retryMessage(rows) : null;
  const moving = onKeepHere && error.includes(MOVE_OUT_OF_REACH);
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 font-sans text-xs text-loki-negative wrap-anywhere" role="alert">
      <span>{e.text}</span>
      {moving && (
        <Button size="sm" onClick={() => void onKeepHere()}>
          Keep It Here
        </Button>
      )}
      {retry && (
        <Button size="sm" onClick={() => onRetry?.(retry.text)}>
          {retry.label}
        </Button>
      )}
      {e.raw && (
        <div className="basis-full text-loki-muted">
          <button
            type="button"
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-1 py-0.5 font-sans text-xs text-loki-muted hover:bg-loki-hover hover:text-loki-fg"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            <ChevronRightIcon className={`size-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
            <span>Details</span>
          </button>
          {open && (
            <pre
              className="mt-1 overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-words rounded-lg border border-loki-border bg-loki-panel p-2 font-mono text-xs"
              style={{ maxHeight: 160 }}
            >
              {e.raw}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
