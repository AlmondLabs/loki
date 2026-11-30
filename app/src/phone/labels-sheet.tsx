import { LabelEditor } from "../chat/labels";
import type { LabelView } from "../../../core/labels.ts";
import { PhoneSheet } from "./ui";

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
    <PhoneSheet label="Labels" title="Labels" cancelLabel="Done" onClose={onClose}>
      <LabelEditor current={current} list={list} touch onChange={onChange} />
    </PhoneSheet>
  );
}
