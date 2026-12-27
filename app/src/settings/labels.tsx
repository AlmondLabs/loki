import { useState } from "react";
import { Button, Field, Sheet, SheetFooter, SheetHeader } from "../components";
import { labelColor, paletteColor } from "../chat/labels";
import { keyFor } from "../shell/keymap";
import { LABEL_COLORS, LABEL_MAX, labelName, type LabelView } from "../../../core/labels.ts";
import { Block, Setting } from "./layout";

export interface LabelsApi {
  list: LabelView[] | null;
  edit: (change: { name: string; rename?: string; color?: number } | { name: string; remove: true }) => Promise<string | null>;
}

type RowMode = "show" | "rename" | "color" | "remove";

export function Labels({ api }: { api: LabelsApi }) {
  const [error, setError] = useState<string | null>(null);
  if (!api.list) return <Setting label="Labels" help="Asking loki…" />;
  return (
    <Block help={`Labels gather related chats across agents, and label:name in the list's Search or ${keyFor("search.open")} finds them.`}>
      {error && (
        <div role="alert" className="loki-meta loki-meta--negative loki-meta--wrap">
          {error}
        </div>
      )}
      {api.list.length === 0 ? (
        <Setting label="None yet" help="Label a chat and it shows here." />
      ) : (
        api.list.map((l) => <LabelRow key={l.name} label={l} list={api.list} api={api} onError={setError} />)
      )}
    </Block>
  );
}

function LabelRow({ label, list, api, onError }: { label: LabelView; list: LabelView[] | null; api: LabelsApi; onError: (e: string | null) => void }) {
  const [mode, setMode] = useState<RowMode>("show");
  const [name, setName] = useState(label.name);
  const [busy, setBusy] = useState(false);
  const run = async (change: Parameters<LabelsApi["edit"]>[0]) => {
    setBusy(true);
    try {
      const err = await api.edit(change);
      onError(err);
      if (!err) setMode("show");
    } catch (e) {
      setBusy(false);
      throw e;
    }
    setBusy(false);
  };
  const renamed = labelName(name);
  const chats = `${label.chats} ${label.chats === 1 ? "chat" : "chats"}`;
  return (
    <div role="group" aria-label={`${label.name}, ${chats}`} className="grid gap-2" style={{ padding: "12px 0" }}>
      <div className="grid grid-cols-[auto_1fr_auto] items-center gap-3">
        <span aria-hidden className="size-1.5 flex-none rounded-full" style={{ background: labelColor(label.name, list) }} />
        <span className="min-w-0">
          <strong>{label.name}</strong>
          <span className="loki-meta" style={{ marginLeft: 8 }}>
            {chats}
          </span>
        </span>
        <span className="flex gap-2">
          <Button size="sm" onClick={() => (setName(label.name), setMode(mode === "rename" ? "show" : "rename"))} aria-label={`Rename ${label.name}`}>
            Rename…
          </Button>
          <Button size="sm" onClick={() => setMode(mode === "color" ? "show" : "color")} aria-label={`Colour of ${label.name}`}>
            Colour
          </Button>
          <Button size="sm" tone="negative" onClick={() => setMode(mode === "remove" ? "show" : "remove")} aria-label={`Delete ${label.name}`}>
            Delete…
          </Button>
        </span>
      </div>
      {mode === "rename" && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (renamed && renamed !== label.name) void run({ name: label.name, rename: renamed });
          }}
        >
          <Field
            size="sm"
            name="label-name"
            aria-label={`New name for ${label.name}`}
            autoComplete="off"
            spellCheck={false}
            maxLength={LABEL_MAX + 8}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="flex-1"
          />
          <Button size="sm" tone="positive" type="submit" disabled={busy || !renamed || renamed === label.name}>
            {busy ? "Saving…" : renamed && renamed !== name.trim() ? `Save as ${renamed}` : "Save"}
          </Button>
        </form>
      )}
      {mode === "color" && (
        <div role="radiogroup" aria-label={`Colour of ${label.name}`} className="flex gap-2">
          {Array.from({ length: LABEL_COLORS }, (_, color) => (
            <button
              key={color}
              type="button"
              role="radio"
              aria-checked={color === label.color}
              aria-label={`Colour ${color + 1}`}
              className={`relative size-6 cursor-pointer rounded-md border-0 p-0 after:absolute after:-inset-1 ${color === label.color ? "outline-2 outline-loki-fg outline-offset-2" : ""}`}
              style={{ background: paletteColor(color) }}
              disabled={busy}
              onClick={() => void run({ name: label.name, color })}
            />
          ))}
        </div>
      )}
      {mode === "remove" && (
        <Sheet label={`Delete ${label.name}`} onClose={() => setMode("show")} width={420}>
          <SheetHeader title={`Delete ${label.name}?`} onClose={() => setMode("show")} />
          <div className="px-5 py-4 text-sm text-loki-muted">
            Take {label.name} off {chats}? The chats stay.
          </div>
          <SheetFooter>
            <Button size="sm" onClick={() => setMode("show")}>
              Cancel
            </Button>
            <Button size="sm" tone="negative" disabled={busy} onClick={() => void run({ name: label.name, remove: true })}>
              {busy ? "Deleting…" : "Delete"}
            </Button>
          </SheetFooter>
        </Sheet>
      )}
    </div>
  );
}
