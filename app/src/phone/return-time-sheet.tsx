import { useState } from "react";
import { Button, Field, Sheet } from "../components";
import { useNow } from "../components/use-now";
import { dateChoice, returnChoices } from "./deck";
import { PHONE_META, PHONE_SHEET, PHONE_SHEET_STYLE, PHONE_TITLE, PHONE_TYPE } from "./ui";

export function ReturnTimeSheet({ title, onPick, onClose }: { title: string; onPick: (until: string) => void; onClose: () => void }) {
  const now = useNow();
  const [day, setDay] = useState("");
  const picked = day ? dateChoice(day, new Date(now)) : null;
  return (
    <Sheet label="When should it come back?" onClose={onClose} placement="bottom" className={PHONE_SHEET} style={PHONE_SHEET_STYLE}>
      <div className={PHONE_TITLE} style={PHONE_TYPE.emph}>
        When should it come back?
      </div>
      <p className={`${PHONE_META} m-0`} style={PHONE_TYPE.meta}>
        {title}
      </p>
      {returnChoices(new Date(now)).map((c) => (
        <Button key={c.label} size="touch" tone="paper" block className="justify-center" onClick={() => onPick(c.until)}>
          {c.label}
        </Button>
      ))}
      <Field size="touch" className="w-full box-border" type="date" aria-label="A date" value={day} onChange={(e) => setDay(e.target.value)} />
      <Button size="touch" tone="positive" block className="justify-center" disabled={!picked} onClick={() => picked && onPick(picked)}>
        Come Back That Day
      </Button>
      <Button size="touch" tone="paper" block className="justify-center" onClick={onClose}>
        Cancel
      </Button>
    </Sheet>
  );
}
