import { useState } from "react";
import { LATER_MAX_DAYS, dateValue, morningAt } from "../../../core/attention/return-times.ts";
import { Button, Field } from "../components";
import { useNow } from "../components/use-now";
import { dateChoice, returnChoices } from "./deck";
import { PHONE_META, PHONE_TYPE, PhoneSheet } from "./ui";

export function ReturnTimeSheet({ title, onPick, onClose }: { title: string; onPick: (until: string) => void; onClose: () => void }) {
  const now = useNow();
  const [day, setDay] = useState("");
  const current = new Date(now);
  const picked = day ? dateChoice(day, current) : null;
  return (
    <PhoneSheet
      label="When should it come back?"
      title="When should it come back?"
      sub={title}
      onClose={onClose}
      primary={{ label: "Come Back That Day", tone: "positive", disabled: !picked, onClick: () => picked && onPick(picked) }}
    >
      {returnChoices(current).map((c) => (
        <Button key={c.label} size="touch" tone="paper" block className="justify-center" onClick={() => onPick(c.until)}>
          {c.label}
        </Button>
      ))}
      <Field
        size="touch"
        className="w-full box-border"
        type="date"
        aria-label="A date"
        value={day}
        min={dateValue(morningAt(current, 1))}
        max={dateValue(morningAt(current, LATER_MAX_DAYS))}
        onChange={(e) => setDay(e.target.value)}
      />
      {day && !picked && (
        <p className={`${PHONE_META} m-0`} style={PHONE_TYPE.meta}>
          Pick a day from tomorrow to {String(LATER_MAX_DAYS)} days on.
        </p>
      )}
    </PhoneSheet>
  );
}
