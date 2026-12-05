import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from "react";
import type { AttentionItem } from "../../../core/attention/model.ts";
import type { HandoffSource } from "../../../core/attention/use-attention.ts";
import { Meta, Row, sentence } from "../components";

export function useAsyncPicker<T>(card: string, load: () => Promise<T | string>, onCancel: () => void) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [hi, setHi] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const ask = useEffectEvent(load);
  useEffect(() => {
    let gone = false;
    void ask().then((out) => {
      if (gone) return;
      if (typeof out === "string") setError(out);
      else setData(out);
    });
    return () => {
      gone = true;
    };
  }, [card]);
  const ready = data !== null;
  useEffect(() => {
    if (ready) listRef.current?.focus({ preventScroll: true });
  }, [ready]);

  const pick = (run: () => Promise<string | null>, onOk?: () => void) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void run().then((err) => {
      setBusy(false);
      if (err) setError(err);
      else onOk?.();
    });
  };
  const onKey = (count: number, onEnter: (index: number) => void) => (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.key === "Escape") onCancel();
    else if (e.key === "ArrowDown") setHi((i) => Math.min(i + 1, count - 1));
    else if (e.key === "ArrowUp") setHi((i) => Math.max(i - 1, 0));
    else if (e.key === "Enter" && hi >= 0 && hi < count) onEnter(hi);
    else return;
    e.preventDefault();
  };
  return { data, error, busy, hi, setHi, listRef, pick, onKey };
}

export function HandoffPicker({
  item,
  source,
  touch = false,
  onDone,
  onCancel,
}: {
  item: AttentionItem;
  source: HandoffSource;
  touch?: boolean;
  onDone: () => void;
  onCancel: () => void;
}) {
  const {
    data: proposal,
    error,
    busy,
    hi,
    setHi,
    listRef,
    pick,
    onKey,
  } = useAsyncPicker(`${item.agent_id}/${item.id}`, () => source.handoffPropose(item), onCancel);

  const options: Array<{ conversation_id: string | null; label: string; meta: string | null }> = proposal
    ? [
        proposal.proposed.kind === "new"
          ? { conversation_id: null, label: proposal.proposed.title, meta: "new chat" }
          : { conversation_id: proposal.proposed.conversation_id, label: proposal.proposed.title, meta: "went here before" },
        ...proposal.choices.map((c) => ({ conversation_id: c.conversation_id, label: c.title, meta: null })),
      ]
    : [];

  const choose = (conversationId: string | null) => pick(() => source.handoff(item, conversationId), onDone);
  const handleKey = onKey(options.length, (i) => choose(options[i].conversation_id));
  const owner = item.outside?.owner_name ?? "its agent";

  return (
    <div role="dialog" aria-label={`Hand off to ${owner}`} onKeyDown={handleKey} className="flex flex-col" style={{ gap: touch ? "var(--phone-space-2)" : 8 }}>
      <Meta>{busy ? `Handing off to ${owner}…` : `Hand off to ${owner}`}</Meta>
      {proposal?.note && <Meta wrap>{sentence(proposal.note)}</Meta>}
      {!proposal && !error && <Meta>Asking for its chats…</Meta>}
      {proposal && (
        <div
          ref={listRef}
          role="listbox"
          tabIndex={0}
          aria-label="Chats"
          aria-activedescendant={`handoff-option-${String(hi)}`}
          className="flex flex-col"
          style={{ maxHeight: 200, overflowY: "auto", overflowX: "hidden" }}
        >
          {options.map((o, i) => (
            <Row
              key={o.conversation_id ?? "new"}
              id={`handoff-option-${String(i)}`}
              role="option"
              tabIndex={-1}
              dense={!touch}
              touch={touch}
              selected={i === hi}
              aria-selected={i === hi}
              disabled={busy}
              onMouseEnter={() => setHi(i)}
              onClick={() => choose(o.conversation_id)}
              style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0 }}
            >
              <span
                className="loki-truncate"
                style={{
                  fontSize: touch ? "var(--phone-text-body)" : "var(--text-sm)",
                }}
              >
                {o.label}
              </span>
              {o.meta && <Meta>{sentence(o.meta)}</Meta>}
            </Row>
          ))}
        </div>
      )}
      {error && (
        <Meta negative wrap>
          {sentence(error)}
        </Meta>
      )}
    </div>
  );
}
