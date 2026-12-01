import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import type { AttentionItem } from "../../../core/attention/model.ts";
import type { AccountLabel } from "../../../core/frame-types.ts";
import { Meta, Row } from "../components";
import { useAsyncPicker } from "./handoff-picker";

export function pickableLabels(labels: readonly AccountLabel[]): AccountLabel[] {
  return labels.filter((l) => l.type === "user").sort((a, b) => a.name.localeCompare(b.name));
}

export function LabelPicker({
  item,
  labelsOf,
  onPick,
  onCancel,
}: {
  item: AttentionItem;
  labelsOf: (item: AttentionItem) => Promise<AccountLabel[] | string>;
  onPick: (labelIds: string[]) => Promise<string | null>;
  onCancel: () => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const {
    data: labels,
    error,
    busy,
    hi,
    setHi,
    listRef,
    pick,
    onKey,
  } = useAsyncPicker(
    `${item.agent_id}/${item.id}`,
    async () => {
      const out = await labelsOf(item);
      return typeof out === "string" ? out : pickableLabels(out);
    },
    onCancel,
  );

  useEffect(() => boxRef.current?.focus({ preventScroll: true }), []);
  const cancel = useEffectEvent(onCancel);
  useLayoutEffect(() => {
    const box = boxRef.current;
    const slot = box?.parentElement;
    if (!box || !slot) return;
    const move = slot.parentElement?.querySelector('[data-verb="label"]');
    if (move) box.style.right = `${Math.max(0, slot.getBoundingClientRect().right - move.getBoundingClientRect().right)}px`;
    const away = (e: PointerEvent) => {
      if (!box.contains(e.target as Node)) cancel();
    };
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, []);

  const options = labels ?? [];
  const choose = (id: string) => pick(() => onPick([id]));
  const handleKey = onKey(options.length, (i) => choose(options[i].id));

  return (
    <div
      ref={boxRef}
      role="dialog"
      tabIndex={-1}
      aria-label="Add a Label"
      className="loki-popover loki-label-menu glass-strong shadow-float border border-transparent box-border absolute z-20 rounded-xl overflow-hidden p-0 flex flex-col gap-0 [&_[role=listbox]]:p-1 [&_[role=listbox]]:rounded-[inherit] [&_.loki-meta]:px-2 [&_.loki-meta]:py-1"
      style={{ top: "auto", bottom: 6, right: 18, width: 220, maxWidth: "calc(100% - 16px)" }}
      onKeyDown={handleKey}
    >
      {busy && <Meta>Adding the label…</Meta>}
      {!labels && !error && <Meta>Loading labels…</Meta>}
      {labels?.length === 0 && <Meta wrap>This account has no labels of its own yet. Make them in Gmail.</Meta>}
      {labels && labels.length > 0 && (
        <div
          ref={listRef}
          role="listbox"
          tabIndex={0}
          aria-label="Labels"
          aria-activedescendant={`label-option-${String(hi)}`}
          className="flex flex-col"
          style={{ maxHeight: 200, overflow: "auto" }}
        >
          {labels.map((l, i) => (
            <Row
              key={l.id}
              id={`label-option-${String(i)}`}
              role="option"
              tabIndex={-1}
              dense
              selected={i === hi}
              aria-selected={i === hi}
              disabled={busy}
              onMouseEnter={() => setHi(i)}
              onClick={() => choose(l.id)}
              className="loki-truncate"
              style={{ fontSize: "var(--text-sm)" }}
            >
              {l.name}
            </Row>
          ))}
        </div>
      )}
      {error && (
        <Meta negative wrap>
          {error}
        </Meta>
      )}
    </div>
  );
}
