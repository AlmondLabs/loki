import type { AttentionItem } from "../../../core/attention/model.ts";
import { clockText, timesLabel, untilTime } from "../../../core/attention/lane-times.ts";
import type { Lane, ResolvedLane } from "../../../core/attention/lanes.ts";
import type { FlowLane } from "../../../core/attention/use-attention.ts";
import { Button, Sheet, sentence } from "../components";
import { useNow } from "../components/use-now";
import { Icon } from "./icons";
import { laneChoices } from "./deck";
import { PHONE_META, PHONE_SHEET, PHONE_SHEET_STYLE, PHONE_TITLE, PHONE_TYPE } from "./ui";

export function LaneTitle({ lane, onOpen }: { lane: ResolvedLane | null; onOpen: () => void }) {
  const name = lane ? sentence(lane.name) : "Flow";
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1 max-w-full min-h-11 p-0 border-0 bg-transparent text-inherit cursor-pointer"
      aria-haspopup="dialog"
      aria-label={`${name}, choose a lane`}
      onClick={onOpen}
    >
      <span className="min-w-0 truncate">{name}</span>
      <Icon name="chevron-down" size={18} />
    </button>
  );
}

export function laneDetails(lanes: Lane[], activeId: string, now: Date, locale?: string): Map<string, string> {
  const until = untilTime(lanes, activeId, now);
  const details = new Map<string, string>();
  for (const lane of lanes) {
    if (until && lane.id === activeId) details.set(lane.id, `Until ${clockText(until, locale)}`);
    else if (lane.times?.length) details.set(lane.id, timesLabel(lane.times, locale));
  }
  return details;
}

export function LaneSheet({ flow, items, onClose }: { flow: FlowLane; items: AttentionItem[]; onClose: () => void }) {
  const now = useNow();
  const details = laneDetails(flow.lanes ?? [], flow.laneId, new Date(now));
  return (
    <Sheet label="Choose a lane" onClose={onClose} placement="bottom" className={PHONE_SHEET} style={PHONE_SHEET_STYLE}>
      <div className={PHONE_TITLE} style={PHONE_TYPE.emph}>
        Lanes
      </div>
      <div role="radiogroup" aria-label="Lanes">
        {laneChoices(flow.lanes, items).map((c) => {
          const chosen = c.id === (flow.lane?.id ?? "");
          const detail = details.get(c.id);
          return (
            <button
              key={c.id}
              type="button"
              role="radio"
              aria-checked={chosen}
              className="flex items-center gap-3 w-full min-h-13 px-1 border-0 border-b border-loki-border bg-transparent text-loki-fg text-left cursor-pointer active:bg-loki-hover"
              style={PHONE_TYPE.emph}
              onClick={() => {
                flow.setLaneId(c.id);
                onClose();
              }}
            >
              <span className="flex-1 min-w-0 truncate">
                {sentence(c.name)}
                {detail && " "}
                {detail && (
                  <span className={`${PHONE_META} block font-normal whitespace-normal`} style={PHONE_TYPE.meta}>
                    {detail}
                  </span>
                )}
              </span>
              {chosen && <Icon name="check" size={20} />}
            </button>
          );
        })}
      </div>
      <Button size="touch" tone="paper" block className="justify-center" onClick={onClose}>
        Cancel
      </Button>
    </Sheet>
  );
}
