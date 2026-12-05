import type { MailAddressing, MailCompose, MailMode, MailPerson } from "../../../core/frame-types.ts";
import { useId, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Chip, Field, Meta, sentence } from "../components";
import { PopUp } from "../settings/layout";
import { XIcon } from "lucide-react";
import { Glyph } from "../shared/icons";

export const MAIL_MODES: ReadonlyArray<{ mode: MailMode; word: string }> = [
  { mode: "reply", word: "reply" },
  { mode: "reply_all", word: "reply all" },
  { mode: "forward", word: "forward" },
];

export const MAIL_SUGGEST_ROW =
  "flex min-w-0 cursor-pointer items-baseline gap-2 rounded-md border-0 bg-transparent px-2 py-1 text-left font-inherit text-xs text-inherit aria-selected:bg-loki-hover hover:bg-loki-hover";
export const MAIL_WHO_BTN =
  "min-w-0 cursor-pointer truncate border-0 bg-transparent p-0 text-left font-inherit text-loki-muted hover:not-disabled:text-loki-accent";

export function startAddressing(compose: MailCompose): MailAddressing {
  return { mode: "reply_all", ...compose.modes.reply_all, bcc: [], from: compose.default_from, signature: true };
}

export function addressingFor(compose: MailCompose, mode: MailMode, prev: MailAddressing | null): MailAddressing {
  const base = prev ?? startAddressing(compose);
  const who = mode === "forward" ? { to: [], cc: [] } : compose.modes[mode];
  return { ...base, mode, to: [...who.to], cc: [...who.cc] };
}

export function addressOf(entry: string): string {
  return ([...entry.matchAll(/<([^<>]+)>/g)].at(-1)?.[1] ?? entry).trim().toLowerCase();
}

export function recipientName(entry: string): string {
  const at = entry.lastIndexOf("<");
  const name = at > 0 ? entry.slice(0, at).replace(/"/g, "").trim() : "";
  return name || addressOf(entry);
}

function names(list: readonly string[]): string {
  if (list.length <= 2) return list.map(recipientName).join(", ");
  return `${list.slice(0, 2).map(recipientName).join(", ")} and ${list.length - 2} ${list.length - 2 === 1 ? "other" : "others"}`;
}

export function addressSummary(a: MailAddressing): string {
  const parts = [
    a.to.length ? `to ${names(a.to)}` : "",
    a.cc.length ? `cc ${a.cc.length <= 2 ? names(a.cc) : `${a.cc.length} others`}` : "",
    a.bcc.length ? `bcc ${a.bcc.length}` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "nobody yet: add someone";
}

export const asRecipient = (p: MailPerson): string => (p.name ? `"${p.name.replace(/"/g, "")}" <${p.address}>` : p.address);

export function typedRecipient(text: string): string | null {
  const t = text.trim().replace(/[,;]+$/, "");
  const address = addressOf(t);
  return /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(address) ? t : null;
}

export function suggest(people: readonly MailPerson[], query: string, taken: ReadonlySet<string>, n = 6): MailPerson[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const starts = (p: MailPerson) =>
    p.address.startsWith(q) ||
    p.name
      .toLowerCase()
      .split(/\s+/)
      .some((w) => w.startsWith(q));
  const has = (p: MailPerson) => p.address.includes(q) || p.name.toLowerCase().includes(q);
  const open = people.filter((p) => !taken.has(p.address));
  return [...open.filter(starts), ...open.filter((p) => !starts(p) && has(p))].slice(0, n);
}

type Row = "to" | "cc" | "bcc";

function RecipientRow({
  row,
  list,
  people,
  taken,
  onChange,
  onTyping,
  touch,
  autoFocus,
}: {
  row: Row;
  list: string[];
  people: readonly MailPerson[];
  taken: ReadonlySet<string>;
  onChange: (list: string[]) => void;
  onTyping?: (typing: boolean) => void;
  touch: boolean;
  autoFocus?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [pick, setPick] = useState(0);
  const found = suggest(people, query, taken);
  const at = Math.min(pick, Math.max(0, found.length - 1));
  const add = (entry: string) => {
    if (!taken.has(addressOf(entry))) onChange([...list, entry]);
    setQuery("");
    setPick(0);
  };
  const addBeforeBlur = (p: MailPerson) => (e: ReactPointerEvent) => {
    e.preventDefault();
    add(asRecipient(p));
  };
  const keys = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === "ArrowDown" && found.length) {
      e.preventDefault();
      setPick((at + 1) % found.length);
    } else if (e.key === "ArrowUp" && found.length) {
      e.preventDefault();
      setPick((at - 1 + found.length) % found.length);
    } else if ((e.key === "Enter" || e.key === "Tab" || e.key === "," || e.key === ";") && !e.nativeEvent.isComposing) {
      const typed = typedRecipient(query);
      const chosen = found.length ? found[at] : null;
      if (e.key !== "," && e.key !== ";" && chosen) {
        e.preventDefault();
        add(asRecipient(chosen));
      } else if (typed) {
        e.preventDefault();
        add(typed);
      } else if (e.key === "Enter") e.preventDefault();
    } else if (e.key === "Backspace" && query === "" && list.length) {
      onChange(list.slice(0, -1));
    } else if (e.key === "Escape" && query) {
      e.preventDefault();
      setQuery("");
    }
  };
  const size = touch ? "var(--phone-text-body)" : "var(--text-sm)";
  const listId = useId();
  const label = { to: "To", cc: "Cc", bcc: "Bcc" }[row];
  return (
    <div className="flex min-w-0 items-center gap-2 border-b border-loki-border last:border-b-0">
      <Meta className="flex-none" style={{ width: 28 }}>
        {label}
      </Meta>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 py-0.5">
        {list.map((entry, i) => (
          <Chip
            key={addressOf(entry)}
            touch={touch}
            title={addressOf(entry)}
            onClick={() => onChange(list.filter((_, j) => j !== i))}
            aria-label={`Remove ${recipientName(entry)}`}
          >
            {recipientName(entry)}{" "}
            <span aria-hidden>
              <Glyph icon={XIcon} size={12} inline />
            </span>
          </Chip>
        ))}
        <div className="flex-1" style={{ position: "relative", minWidth: 120 }}>
          <Field
            bare
            size={touch ? "touch" : "sm"}
            value={query}
            autoFocus={autoFocus}
            aria-label={`Add someone to ${label}`}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={found.length > 0}
            aria-controls={found.length > 0 ? listId : undefined}
            aria-activedescendant={found.length > 0 ? `${listId}-${at}` : undefined}
            placeholder={list.length ? "" : "Name or address"}
            onChange={(e) => {
              setQuery(e.target.value);
              setPick(0);
            }}
            onKeyDown={keys}
            onFocus={() => onTyping?.(true)}
            onBlur={() => {
              onTyping?.(false);
              const typed = typedRecipient(query);
              if (typed) add(typed);
            }}
            style={{ fontSize: size, width: "100%" }}
          />
          {found.length > 0 && (
            <div
              id={listId}
              className="surface shadow-float border absolute top-full left-0 z-20 flex max-w-full flex-col rounded-lg p-1"
              style={{ minWidth: 240 }}
              role="listbox"
              aria-label="Suggestions"
            >
              {found.map((p, i) => (
                <button
                  key={p.address}
                  id={`${listId}-${i}`}
                  type="button"
                  tabIndex={-1}
                  role="option"
                  aria-selected={i === at}
                  className={MAIL_SUGGEST_ROW}
                  onPointerDown={addBeforeBlur(p)}
                >
                  <span className="font-semibold">{p.name || p.address}</span>
                  {p.name && <Meta>{p.address}</Meta>}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function formatMailControl(s: string, touch: boolean): string {
  return touch ? sentence(s) : s.replace(/(^|\s)([a-z])/g, (_, lead: string, c: string) => lead + c.toUpperCase());
}

function MailLeadPicker<T extends string>({
  label,
  options,
  value,
  labels,
  touch,
  disabled,
  onPick,
}: {
  label: string;
  options: readonly T[];
  value: T;
  labels: Partial<Record<T, string>>;
  touch: boolean;
  disabled: boolean;
  onPick: (v: T) => void;
}) {
  if (!touch) {
    return <PopUp label={label} options={options} value={value} onPick={(v) => !disabled && onPick(v)} labels={labels} />;
  }
  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => {
        const picked = options.find((o) => o === e.target.value);
        if (picked) onPick(picked);
      }}
      style={{
        font: "inherit",
        fontSize: "var(--phone-text-body)",
        color: "var(--loki-fg)",
        background: "transparent",
        border: "none",
      }}
    >
      {options.map((opt) => (
        <option key={opt} value={opt}>
          {labels[opt] ?? opt}
        </option>
      ))}
    </select>
  );
}

function MailLeadControls({
  compose,
  addressing,
  open,
  full,
  touch,
  disabled,
  onMode,
  onFrom,
}: {
  compose: MailCompose;
  addressing: MailAddressing;
  open: boolean;
  full: boolean;
  touch: boolean;
  disabled: boolean;
  onMode: (m: MailMode) => void;
  onFrom: (addr: string) => void;
}) {
  if (!full) return null;
  const modeLabels: Partial<Record<MailMode, string>> = {};
  for (const m of MAIL_MODES) {
    modeLabels[m.mode] = formatMailControl(m.word, touch);
  }
  const fromOptions = compose.from.map((f) => f.address);
  const fromLabels: Record<string, string> = {};
  for (const f of compose.from) {
    fromLabels[f.address] = `${sentence("from")} ${f.address}`;
  }
  return (
    <>
      <MailLeadPicker
        label={sentence("how it is sent")}
        options={MAIL_MODES.map((m) => m.mode)}
        value={addressing.mode}
        labels={modeLabels}
        touch={touch}
        disabled={disabled}
        onPick={onMode}
      />
      {compose.from.length > 1 && open && (
        <MailLeadPicker
          label={sentence("from")}
          options={fromOptions}
          value={addressing.from ?? compose.default_from}
          labels={fromLabels}
          touch={touch}
          disabled={disabled}
          onPick={onFrom}
        />
      )}
    </>
  );
}

export function MailAddressLine({
  compose,
  value,
  onChange,
  open,
  onOpen,
  onTyping,
  touch = false,
  disabled = false,
  full = true,
}: {
  compose: MailCompose | null;
  value: MailAddressing | null;
  onChange: (a: MailAddressing) => void;
  open: boolean;
  onOpen: (open: boolean) => void;
  onTyping?: (typing: boolean) => void;
  touch?: boolean;
  disabled?: boolean;
  full?: boolean;
}) {
  if (!compose) return <Meta>Reply to all</Meta>;
  const a = value ?? startAddressing(compose);
  const taken = new Set([...a.to, ...a.cc, ...a.bcc].map(addressOf));
  const set = (patch: Partial<MailAddressing>) => onChange({ ...a, ...patch });
  const lead = (
    <MailLeadControls
      compose={compose}
      addressing={a}
      open={open}
      full={full}
      touch={touch}
      disabled={disabled}
      onMode={(m) => onChange(addressingFor(compose, m, a))}
      onFrom={(addr) => set({ from: addr })}
    />
  );
  if (!open) {
    return (
      <div className="flex min-w-0 items-baseline gap-2 text-xs">
        {lead}
        <button
          type="button"
          className={MAIL_WHO_BTN}
          disabled={disabled}
          onClick={() => onOpen(true)}
          title={touch ? undefined : "Who it goes to: press to change"}
        >
          {sentence(addressSummary(a))}
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-col" style={{ gap: touch ? "var(--phone-space-1)" : 2 }}>
      <div className="flex min-w-0 items-baseline gap-2 text-xs">
        {lead}
        <span className="flex-1" />
        <button type="button" className={`${MAIL_WHO_BTN} flex-none`} onClick={() => onOpen(false)}>
          {formatMailControl("done", touch)}
        </button>
      </div>
      <RecipientRow row="to" list={a.to} people={compose.people} taken={taken} onChange={(to) => set({ to })} onTyping={onTyping} touch={touch} autoFocus />
      <RecipientRow row="cc" list={a.cc} people={compose.people} taken={taken} onChange={(cc) => set({ cc })} onTyping={onTyping} touch={touch} />
      {full && <RecipientRow row="bcc" list={a.bcc} people={compose.people} taken={taken} onChange={(bcc) => set({ bcc })} onTyping={onTyping} touch={touch} />}
    </div>
  );
}
