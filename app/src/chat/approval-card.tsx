import type { ReactNode } from "react";
import type { PendingApproval } from "../../../core/attention/model.ts";
import { formatInput } from "../../../core/attention/format.ts";

export function ApprovalCard({ approval, actions }: { approval: PendingApproval; actions?: ReactNode }) {
  return (
    <div data-approval className="loki-approval border-t border-loki-accent bg-loki-brass-soft px-5 py-3">
      <div className="loki-label mb-2 text-loki-accent">
        Needs your approval · <code className="loki-approval-tool loki-mono text-loki-fg">{approval.toolName}</code>
      </div>
      <pre
        className="loki-approval-input m-0 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-loki-border bg-loki-well p-3 text-xs text-loki-fg"
        style={{ maxHeight: 140 }}
      >
        {formatInput(approval.input)}
      </pre>
      {actions && <div className="mt-3 flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
