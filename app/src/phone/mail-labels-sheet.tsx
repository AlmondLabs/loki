import { useEffect, useEffectEvent, useState } from "react";
import { Button, Chip, Sheet, sentence } from "../components";
import type { AccountLabel } from "../../../core/frame-types.ts";
import { messageOf } from "../../../core/errors.ts";
import { PHONE_ERROR, PHONE_META, PHONE_SHEET, PHONE_SHEET_STYLE, PHONE_TITLE, PHONE_TYPE } from "./ui";

const SYSTEM_PICKS = new Set(["STARRED", "IMPORTANT"]);

export function MailLabelsSheet({
  load,
  onAdd,
  onClose,
}: {
  load: () => Promise<AccountLabel[] | string>;
  onAdd: (labelIds: string[]) => Promise<string | null>;
  onClose: () => void;
}) {
  const [labels, setLabels] = useState<AccountLabel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const read = useEffectEvent(() => load());
  useEffect(() => {
    let live = true;
    read()
      .then((r) => {
        if (!live) return;
        if (typeof r === "string") setError(r);
        else setLabels(r.filter((l) => l.type === "user" || SYSTEM_PICKS.has(l.id)));
      })
      .catch((e: unknown) => live && setError(messageOf(e)));
    return () => {
      live = false;
    };
  }, []);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const add = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    setError(null);
    let err: string | null;
    try {
      err = await onAdd([...picked]);
    } catch (e) {
      err = messageOf(e);
    }
    setBusy(false);
    if (err) setError(err);
    else onClose();
  };
  return (
    <Sheet label="Labels in Gmail" onClose={onClose} placement="bottom" className={PHONE_SHEET} style={PHONE_SHEET_STYLE}>
      <div className={PHONE_TITLE} style={PHONE_TYPE.emph}>
        Labels in Gmail
      </div>
      {labels === null && !error ? (
        <p className={`${PHONE_META} m-0`} style={PHONE_TYPE.meta}>
          Asking Gmail for labels…
        </p>
      ) : labels?.length === 0 ? (
        <p className={`${PHONE_META} m-0`} style={PHONE_TYPE.meta}>
          This account has no labels of its own yet; make one in Gmail.
        </p>
      ) : (
        labels && (
          <div role="group" aria-label="Labels" className="loki-phone-chips flex flex-wrap gap-2">
            {labels.map((l) => (
              <Chip key={l.id} touch active={picked.includes(l.id)} aria-pressed={picked.includes(l.id)} onClick={() => toggle(l.id)}>
                {l.type === "system" ? sentence(l.name.toLowerCase()) : l.name}
              </Chip>
            ))}
          </div>
        )
      )}
      {error && (
        <p role="alert" className={PHONE_ERROR} style={PHONE_TYPE.meta}>
          {error}
        </p>
      )}
      <Button size="touch" tone="positive" block className="justify-center" disabled={!picked.length || busy} onClick={() => void add()}>
        {busy ? "Adding…" : "Add"}
      </Button>
      <Button size="touch" tone="paper" block className="justify-center" onClick={onClose}>
        Cancel
      </Button>
    </Sheet>
  );
}
