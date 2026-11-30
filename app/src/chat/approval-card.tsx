import type { ReactNode } from "react";
import type { PendingApproval } from "../../../core/attention/model.ts";
import { formatInput } from "../../../core/attention/format.ts";

export function ApprovalCard({ approval, actions }: { approval: PendingApproval; actions?: ReactNode }) {
  return (
    <div
      data-approval
      className="border-t border-loki-accent bg-loki-brass-soft px-5 py-3 in-[.loki-phone]:mx-3 in-[.loki-phone]:mt-2 in-[.loki-phone]:p-3 in-[.loki-phone]:border in-[.loki-phone]:border-loki-border in-[.loki-phone]:rounded-xl in-[.loki-phone]:bg-loki-panel"
    >
      <div className="loki-label mb-2 text-loki-accent">
        Needs your approval · <code className="loki-mono text-loki-fg wrap-anywhere">{approval.toolName}</code>
      </div>
      <pre
        className="m-0 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-loki-border bg-loki-well p-3 text-xs text-loki-fg in-[.loki-phone]:max-h-[15vh]"
        style={{ maxHeight: 140 }}
      >
        {formatInput(approval.input)}
      </pre>
      {actions && <div className="mt-3 flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
