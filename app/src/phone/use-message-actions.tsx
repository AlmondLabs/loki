import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { TranscriptRow } from "../../../core/attention/transcript.ts";
import { Button, Sheet } from "../components";
import { MessageHold } from "../chat/transcript";
import { SheetRow } from "./home";
import { PHONE_LIST, PHONE_META, PHONE_SHEET, PHONE_SHEET_STYLE, PHONE_TITLE, PHONE_TYPE } from "./ui";

export function useMessageActions(names: { user: string; assistant: string }): { wrap: (thread: ReactNode) => ReactNode; sheet: ReactNode } {
  const [held, setHeld] = useState<{ row: TranscriptRow; selecting: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const close = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setHeld(null);
    setCopied(false);
  };
  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(close, 600);
    } catch {
      setHeld((h) => (h ? { ...h, selecting: true } : h));
    }
  };
  const onHold = useCallback((row: TranscriptRow) => setHeld({ row, selecting: false }), []);
  const wrap = (thread: ReactNode) => <MessageHold.Provider value={onHold}>{thread}</MessageHold.Provider>;
  if (!held) return { wrap, sheet: null };
  const { row, selecting } = held;
  const who = row.role === "user" ? names.user : names.assistant;
  const sheet = (
    <Sheet label={`Message from ${who}`} onClose={close} placement="bottom" className={PHONE_SHEET} style={PHONE_SHEET_STYLE}>
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex-1 min-w-0 grid gap-0.5">
          <div className={`${PHONE_TITLE} truncate`} style={PHONE_TYPE.emph}>
            {selecting ? "Select text" : who}
          </div>
          {!selecting && (
            <div className={`${PHONE_META} line-clamp-2`} style={PHONE_TYPE.meta}>
              {row.text}
            </div>
          )}
        </div>
      </div>
      {selecting ? (
        <div
          className="p-3 rounded-xl bg-loki-well border border-loki-border whitespace-pre-wrap select-text max-h-[50vh] overflow-y-auto [overflow-wrap:anywhere]"
          style={PHONE_TYPE.body}
          tabIndex={0}
          aria-label="The message's text"
        >
          {row.text}
        </div>
      ) : (
        <ul className={PHONE_LIST}>
          <SheetRow icon={copied ? "check" : "copy"} label={copied ? "Copied" : "Copy"} onClick={() => void copy(row.text)} />
          <SheetRow icon="select" label="Select text" onClick={() => setHeld({ row, selecting: true })} />
        </ul>
      )}
      <Button size="touch" tone="paper" block className="justify-center" onClick={close}>
        {selecting ? "Done" : "Cancel"}
      </Button>
    </Sheet>
  );
  return { wrap, sheet };
}
