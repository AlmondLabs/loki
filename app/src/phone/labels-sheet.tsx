import { Button, Sheet } from "../components";
import { LabelEditor } from "../chat/labels";
import type { LabelView } from "../../../core/labels.ts";
import { PHONE_SHEET, PHONE_SHEET_STYLE, PHONE_TITLE, PHONE_TYPE } from "./ui";

export function LabelsSheet({
  current,
  list,
  onChange,
  onClose,
}: {
  current: readonly string[];
  list: readonly LabelView[] | null;
  onChange: (labels: string[]) => Promise<string | null>;
  onClose: () => void;
}) {
  return (
    <Sheet label="Labels" onClose={onClose} placement="bottom" className={PHONE_SHEET} style={PHONE_SHEET_STYLE}>
      <div className={PHONE_TITLE} style={PHONE_TYPE.emph}>
        Labels
      </div>
      <LabelEditor current={current} list={list} touch onChange={onChange} />
      <Button size="touch" tone="paper" block className="justify-center" onClick={onClose}>
        Done
      </Button>
    </Sheet>
  );
}
