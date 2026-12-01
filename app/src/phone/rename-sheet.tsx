import { Field } from "../components";
import { DESK_NAME_MAX } from "../shell/sidebar-model";
import { useRenameForm, type RenameDeskProps } from "../workspace/rename-chat";

import { PhoneSheet } from "./ui";

export function RenameSheet(props: RenameDeskProps) {
  const { onClose, onPurpose } = props;
  // Outside (HTML): a form of two fields and no submit button does not submit on Return, so each field saves on it.
  const { value, setValue, purposeValue, setPurposeValue, busy, error, setError, fieldRef, canSave, save, onEnter: saveOnReturn } = useRenameForm(props);
  return (
    <PhoneSheet
      label="Rename chat"
      title="Rename chat"
      error={error}
      onClose={onClose}
      primary={{ label: busy ? "Saving…" : "Save", tone: "positive", disabled: !canSave, onClick: () => void save() }}
    >
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field
          ref={fieldRef}
          size="touch"
          className="w-full box-border"
          name="desk-name"
          aria-label="Chat name"
          enterKeyHint="done"
          autoComplete="off"
          spellCheck={false}
          maxLength={DESK_NAME_MAX}
          value={value}
          readOnly={busy}
          aria-invalid={error ? true : undefined}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          onKeyDown={saveOnReturn}
        />
        {onPurpose && (
          <Field
            size="touch"
            className="w-full box-border"
            name="desk-purpose"
            aria-label="Chat purpose"
            placeholder="What this chat is for"
            enterKeyHint="done"
            autoComplete="off"
            value={purposeValue}
            readOnly={busy}
            onChange={(e) => {
              setPurposeValue(e.target.value);
              setError(null);
            }}
            onKeyDown={saveOnReturn}
          />
        )}
      </form>
    </PhoneSheet>
  );
}
