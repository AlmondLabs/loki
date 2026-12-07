import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { TranscriptRow } from "../../../core/attention/transcript.ts";
import { MessageHold } from "../chat/transcript";
import { SheetRow } from "./home";
import { PHONE_LIST, PHONE_TYPE, PhoneSheet } from "./ui";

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
    <PhoneSheet
      label={`Message from ${who}`}
      title={selecting ? "Select text" : who}
      sub={!selecting ? <span className="line-clamp-2">{row.text}</span> : undefined}
      cancelLabel={selecting ? "Done" : "Cancel"}
      onClose={close}
    >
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
    </PhoneSheet>
  );
  return { wrap, sheet };
}
