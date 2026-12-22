import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { LATER_MAX_DAYS, dateChoice, dateValue, morningAt, returnChoices } from "../../../core/attention/return-times.ts";
import { Button, Field, Meta, Row } from "../components";

export { LATER_MAX_DAYS, dateChoice, returnChoices, type ReturnChoice } from "../../../core/attention/return-times.ts";

const whenText = (at: Date, now: Date) =>
  at.toDateString() === now.toDateString()
    ? at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : at.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export function ReturnPicker({ onPick, onCancel }: { onPick: (at: Date) => void; onCancel: () => void }) {
  const [now] = useState(() => new Date());
  const choices = returnChoices(now);
  const [hi, setHi] = useState(0);
  const [date, setDate] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => listRef.current?.focus({ preventScroll: true }), []);
  const picked = dateChoice(date, now);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const inDate = e.target instanceof HTMLInputElement;
    if (e.key === "Escape") onCancel();
    else if (e.key === "Enter" && inDate) {
      if (picked) onPick(picked);
    } else if (inDate) return;
    else if (e.key === "ArrowDown") setHi((i) => Math.min(i + 1, choices.length - 1));
    else if (e.key === "ArrowUp") setHi((i) => Math.max(i - 1, 0));
    else if (e.key === "Enter") onPick(choices[hi].at);
    else return;
    e.preventDefault();
  };

  return (
    <div role="dialog" aria-label="When should it come back" onKeyDown={onKey} className="flex flex-col gap-2">
      <Meta>When should it come back</Meta>
      <div
        ref={listRef}
        role="listbox"
        tabIndex={0}
        aria-label="Return times"
        aria-activedescendant={`return-option-${choices[hi].id}`}
        className="flex flex-col"
      >
        {choices.map((c, i) => (
          <Row
            key={c.id}
            id={`return-option-${c.id}`}
            role="option"
            tabIndex={-1}
            dense
            selected={i === hi}
            aria-selected={i === hi}
            onMouseEnter={() => setHi(i)}
            onClick={() => onPick(c.at)}
            style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0 }}
          >
            <span className="text-sm">{c.label}</span>
            <Meta>{whenText(c.at, now)}</Meta>
          </Row>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <Meta>A date</Meta>
        <Field
          type="date"
          size="sm"
          value={date}
          min={dateValue(morningAt(now, 1))}
          max={dateValue(morningAt(now, LATER_MAX_DAYS))}
          onChange={(e) => setDate(e.target.value)}
          aria-label="A date"
        />
        {date && !picked && <Meta negative>Pick a day from tomorrow to {String(LATER_MAX_DAYS)} days on</Meta>}
        {picked && (
          <Button size="sm" tone="paper" onClick={() => onPick(picked)}>
            Pick
          </Button>
        )}
      </div>
    </div>
  );
}
