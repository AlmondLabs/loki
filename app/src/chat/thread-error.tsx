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
        <details className="basis-full text-loki-muted">
          <summary className="w-max cursor-pointer">Details</summary>
          <pre
            className="mt-1 overflow-auto whitespace-pre-wrap rounded-lg border border-loki-border bg-loki-panel p-2 font-mono text-xs"
            style={{ maxHeight: 160 }}
          >
            {e.raw}
          </pre>
        </details>
      )}
    </div>
  );
}
