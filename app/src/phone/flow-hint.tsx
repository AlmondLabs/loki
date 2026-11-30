import type { AttentionItem } from "../../../core/attention/model.ts";
import { createSessionValue } from "../shared/session-value";
import { Icon } from "./icons";
import { PHONE_TYPE } from "./ui";

export const FLOW_HINT_KEY = "loki.phone.flowHint";

export type HintState = "unseen" | "seen";

export function createFlowHint(storage: () => Storage = () => localStorage) {
  return createSessionValue<HintState>(FLOW_HINT_KEY, (raw) => (raw === "seen" ? "seen" : "unseen"), storage);
}

const flowHint = createFlowHint();

export function hintShows(state: HintState, item: AttentionItem | undefined): boolean {
  return state === "unseen" && !!item && !item.pendingApproval;
}

export function useFlowHint(item: AttentionItem | undefined): { shown: boolean; dismiss: () => void } {
  const [state, set] = flowHint.use();
  return { shown: hintShows(state, item), dismiss: () => set("seen") };
}

export function FlowHint({ words, onDismiss }: { words: string; onDismiss: () => void }) {
  return (
    <div
      className="absolute inset-x-3 flex items-center gap-2 py-2 pr-2 pl-3 border border-loki-glass-edge rounded-xl glass-strong text-loki-fg"
      style={{ bottom: "calc(var(--phone-touch) * 2)", zIndex: 4, ...PHONE_TYPE.meta }}
      role="note"
    >
      <span className="flex-1">{words}</span>
      <button
        type="button"
        className="flex-none inline-flex items-center justify-center w-11 h-11 -my-2 border-0 rounded-full bg-transparent text-loki-muted cursor-pointer"
        onClick={onDismiss}
        aria-label="Dismiss Hint"
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
