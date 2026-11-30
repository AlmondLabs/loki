import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button, Field, Sheet } from "../components";
import { DESK_NAME_MAX, cleanDeskName } from "../shell/sidebar-model";
import { cleanPurpose, saveRename } from "../workspace/rename-chat";

import { PHONE_ERROR, PHONE_SHEET, PHONE_SHEET_STYLE, PHONE_TITLE, PHONE_TYPE } from "./ui";

export function RenameSheet({
  name,
  onRename,
  onClose,
  purpose = null,
  onPurpose,
}: {
  name: string;
  onRename: (name: string) => Promise<string | null>;
  onClose: () => void;
  purpose?: string | null;
  onPurpose?: (purpose: string) => Promise<string | null>;
}) {
  const [value, setValue] = useState(name);
  const [purposeValue, setPurposeValue] = useState(purpose ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const t = setTimeout(() => fieldRef.current?.select(), 0);
    return () => clearTimeout(t);
  }, []);

  const next = cleanDeskName(value);
  const nextPurpose = cleanPurpose(purposeValue);
  const renamed = !!next && next !== name.trim();
  const repurposed = !!onPurpose && nextPurpose !== (purpose ?? "");
  const canSave = !!next && (renamed || repurposed) && !busy;
  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    const renameArg = renamed ? next : null;
    const purposeArg = repurposed ? nextPurpose : null;
    let err: string | null;
    try {
      err = await saveRename({ name: renameArg, purpose: purposeArg }, onRename, onPurpose);
    } catch (e) {
      setBusy(false);
      throw e;
    }
    setBusy(false);
    if (err) setError(err);
    else onClose();
  };
  // Outside (HTML): a form of two fields and no submit button does not submit on Return, so each field saves on it.
  const saveOnReturn = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void save();
    }
  };
  return (
    <Sheet label="Rename chat" onClose={onClose} placement="bottom" className={PHONE_SHEET} style={PHONE_SHEET_STYLE}>
      <div className={PHONE_TITLE} style={PHONE_TYPE.emph}>
        Rename chat
      </div>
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
      {error && (
        <p role="alert" className={PHONE_ERROR} style={PHONE_TYPE.meta}>
          {error}
        </p>
      )}
      <Button size="touch" tone="positive" block className="justify-center" disabled={!canSave} onClick={() => void save()}>
        {busy ? "Saving…" : "Save"}
      </Button>
      <Button size="touch" tone="paper" block className="justify-center" onClick={onClose}>
        Cancel
      </Button>
    </Sheet>
  );
}
