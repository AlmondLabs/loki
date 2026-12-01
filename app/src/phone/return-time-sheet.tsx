import { useState } from "react";
import { Button, Field } from "../components";
import { useNow } from "../components/use-now";
import { dateChoice, returnChoices } from "./deck";
import { PhoneSheet } from "./ui";

export function ReturnTimeSheet({ title, onPick, onClose }: { title: string; onPick: (until: string) => void; onClose: () => void }) {
  const now = useNow();
  const [day, setDay] = useState("");
  const picked = day ? dateChoice(day, new Date(now)) : null;
  return (
    <PhoneSheet
      label="When should it come back?"
      title="When should it come back?"
      sub={title}
      onClose={onClose}
      primary={{ label: "Come Back That Day", tone: "positive", disabled: !picked, onClick: () => picked && onPick(picked) }}
    >
      {returnChoices(new Date(now)).map((c) => (
        <Button key={c.label} size="touch" tone="paper" block className="justify-center" onClick={() => onPick(c.until)}>
          {c.label}
        </Button>
      ))}
      <Field size="touch" className="w-full box-border" type="date" aria-label="A date" value={day} onChange={(e) => setDay(e.target.value)} />
    </PhoneSheet>
  );
}
