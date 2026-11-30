import { useEffect, useEffectEvent, useState } from "react";
import { Button, Chip, Sheet } from "../components";
import { folderName, shownFolders } from "./new-chat-folders";
import { messageOf } from "../../../core/errors.ts";
import { PHONE_ERROR, PHONE_META, PHONE_SHEET, PHONE_SHEET_STYLE, PHONE_TITLE, PHONE_TYPE } from "./ui";

const shortPath = (path: string) => path.replace(/^\/Users\/[^/]+/, "~");

export function FolderSheet({
  load,
  onMove,
  onClose,
}: {
  load: () => Promise<{ current: string | null; choices: string[] }>;
  onMove: (folder: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const [state, setState] = useState<{ current: string | null; choices: string[] } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const read = useEffectEvent(() => load());
  useEffect(() => {
    let live = true;
    read()
      .then((s) => live && setState(s))
      .catch(() => live && setState({ current: null, choices: [] }));
    return () => {
      live = false;
    };
  }, []);

  const folders = state ? (state.current && !state.choices.includes(state.current) ? [state.current, ...state.choices] : state.choices) : [];
  const lit = picked ?? state?.current ?? null;
  const shown = shownFolders(folders, lit, all);
  const canMove = !!picked && picked !== state?.current && !busy;
  const move = async () => {
    if (!canMove || !picked) return;
    setBusy(true);
    setError(null);
    let err: string | null;
    try {
      err = await onMove(picked);
    } catch (e) {
      err = messageOf(e);
    }
    // Outside (React Compiler): it cannot compile a finally; the catch cannot throw, so this runs after either branch.
    setBusy(false);
    if (err) setError(err);
    else onClose();
  };
  return (
    <Sheet label="Change folder" onClose={onClose} placement="bottom" className={PHONE_SHEET} style={PHONE_SHEET_STYLE}>
      <div className={PHONE_TITLE} style={PHONE_TYPE.emph}>
        Change folder
      </div>
      {state === null ? (
        <p className={`${PHONE_META} m-0`} style={PHONE_TYPE.meta}>
          Asking the Mac for folders…
        </p>
      ) : folders.length < 2 ? (
        <p className={`${PHONE_META} m-0`} style={PHONE_TYPE.meta}>
          {state.current ? `In ${shortPath(state.current)}. ` : ""}This agent has worked in no other folder; pick one on the Mac.
        </p>
      ) : (
        <>
          <div role="radiogroup" aria-label="Folder" className="loki-phone-chips flex flex-wrap gap-2">
            {shown.map((f) => (
              <Chip
                key={f}
                touch
                role="radio"
                active={f === lit}
                aria-checked={f === lit}
                aria-label={shortPath(f)}
                onClick={() => (setPicked(f), setError(null))}
              >
                {folderName(f)}
              </Chip>
            ))}
            {!all && folders.length > shown.length && (
              <Chip touch onClick={() => setAll(true)}>
                {`More (${folders.length - shown.length})`}
              </Chip>
            )}
          </div>
          <p className={`${PHONE_META} m-0`} style={PHONE_TYPE.meta}>
            {lit ? `${lit === state.current ? "Now in" : "Move to"} ${shortPath(lit)}` : ""}
          </p>
        </>
      )}
      {error && (
        <p role="alert" className={PHONE_ERROR} style={PHONE_TYPE.meta}>
          {error}
        </p>
      )}
      <Button size="touch" tone="positive" block className="justify-center" disabled={!canMove} onClick={() => void move()}>
        {busy ? "Moving…" : "Move"}
      </Button>
      <Button size="touch" tone="paper" block className="justify-center" onClick={onClose}>
        Cancel
      </Button>
    </Sheet>
  );
}
