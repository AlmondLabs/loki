import { useRef, type CSSProperties, type ReactNode } from "react";
import { countText } from "../components";
import { AgentFace } from "../workspace/agent-chip";
import { Icon, type IconName } from "./icons";
import { PHONE_FACT, PHONE_GROUP, PHONE_GROUP_TITLE, PHONE_ICON_BTN, PHONE_LIST, PHONE_TYPE, safeX } from "./ui";

export const PRESENCE_DOT =
  "absolute -right-0.5 -bottom-0.5 w-3 h-3 box-border rounded-full border-2 border-loki-muted bg-loki-bg ring-2 ring-loki-panel data-[on=true]:border-phone-presence data-[on=true]:bg-phone-presence";

export function useHold(onHold: (() => void) | null | undefined) {
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const start = () => {
    if (!onHold) return;
    held.current = false;
    hold.current = setTimeout(() => {
      held.current = true;
      onHold();
    }, 550);
  };
  const end = () => {
    if (hold.current) clearTimeout(hold.current);
    hold.current = null;
  };
  const tap = (fn: () => void) => () => {
    if (held.current) {
      held.current = false;
      return;
    }
    fn();
  };
  return { start, end, tap };
}

export function Avatar({ name, src, size = 36, presence }: { name: string | null | undefined; src: string | null; size?: number; presence?: boolean }) {
  return (
    <span className="relative inline-grid flex-none">
      <AgentFace name={name} src={src} size={size} />
      {presence !== undefined && <span aria-hidden className={PRESENCE_DOT} data-on={presence} />}
    </span>
  );
}

export function RowIcon({ name }: { name: IconName }) {
  return (
    <span aria-hidden className="grid place-items-center flex-none w-9 h-9 text-loki-fg group-data-[quiet]:text-loki-muted group-data-[dim]/item:opacity-75">
      <Icon name={name} size={22} />
    </span>
  );
}

export interface PhoneRowProps {
  lead?: ReactNode;
  title: ReactNode;
  preview?: ReactNode;
  time?: string | null;
  badge?: number | null;
  unread?: boolean;
  flags?: ReactNode;
  label?: string;
  onOpen: () => void;
  onActions?: (() => void) | null;
  actionsLabel?: string;
  dim?: boolean;
  live?: boolean;
  launch?: string;
  flip?: string;
}

export function PhoneRow({
  lead,
  title,
  preview,
  time,
  badge,
  unread = false,
  flags,
  label,
  onOpen,
  onActions,
  actionsLabel,
  dim = false,
  live = false,
  launch,
  flip,
}: PhoneRowProps) {
  const hold = useHold(onActions);
  const count = badge != null && badge > 0 ? badge : null;
  return (
    <li className="group/item relative flex items-stretch" data-dim={dim || undefined} data-flip={flip}>
      <button
        type="button"
        className="loki-phone-row flex-1 min-w-0 flex items-center gap-3 min-h-15 w-full py-2 border-0 bg-transparent text-loki-fg text-left cursor-pointer select-none [-webkit-touch-callout:none] active:bg-loki-hover"
        style={safeX()}
        data-launch={launch}
        aria-label={label}
        onClick={hold.tap(onOpen)}
        onPointerDown={hold.start}
        onPointerUp={hold.end}
        onPointerCancel={hold.end}
        onPointerLeave={hold.end}
        onContextMenu={(e) => {
          if (!onActions) return;
          e.preventDefault();
          hold.end();
          onActions();
        }}
      >
        {lead}
        <span className="flex-1 min-w-0 grid gap-0.5 group-data-[dim]/item:opacity-75">
          <span
            className={unread ? "flex items-center gap-1 min-w-0 leading-tight font-bold" : "flex items-center gap-1 min-w-0 leading-tight font-normal"}
            style={PHONE_TYPE.emph}
          >
            <span className="min-w-0 truncate">{title}</span>
            {flags}
          </span>
          {preview && (
            <span className="loki-phone-row-preview truncate leading-tight text-loki-muted" style={PHONE_TYPE.body}>
              {preview}
            </span>
          )}
        </span>
        {count !== null ? (
          <span
            className="flex-none min-w-6 h-5.5 px-2 box-border rounded-full bg-phone-unread text-phone-on-unread font-bold leading-5.5 text-center tabular-nums"
            style={PHONE_TYPE.meta}
          >
            {countText(count)}
          </span>
        ) : live ? (
          <span
            aria-hidden
            className="w-2 h-2 flex-none mx-1 rounded-full bg-loki-positive"
            style={{ animation: "loki-live-pulse 1.6s ease-in-out infinite" }}
          />
        ) : time ? (
          <span className="loki-phone-row-time flex-none self-start pt-0.5 text-loki-muted whitespace-nowrap tabular-nums" style={PHONE_TYPE.meta}>
            {time}
          </span>
        ) : null}
      </button>
      {onActions && (
        <button
          type="button"
          className={`${PHONE_ICON_BTN} absolute top-1/2 -translate-y-1/2 bg-loki-panel opacity-0 pointer-events-none focus-visible:opacity-100 focus-visible:pointer-events-auto`}
          style={{ right: "calc(var(--phone-space-1) + var(--phone-safe-right))" }}
          aria-label={actionsLabel ?? "Actions"}
          aria-haspopup="dialog"
          onClick={onActions}
        >
          <Icon name="more" size={20} />
        </button>
      )}
    </li>
  );
}

export function RowSection({
  icon,
  lead,
  title,
  aside,
  count,
  open = true,
  onToggle,
  onTitle,
  titleLabel,
  children,
}: {
  icon: IconName;
  lead?: ReactNode;
  title: string;
  aside?: ReactNode;
  count?: number | null;
  open?: boolean;
  onToggle?: () => void;
  onTitle?: () => void;
  titleLabel?: string;
  children: ReactNode;
}) {
  const inner = (
    <>
      {lead ?? <Icon name={icon} size={18} />}
      <span className="flex-1 min-w-0 font-bold leading-tight" style={PHONE_TYPE.emph}>
        {title}
        {aside && <span className="font-normal text-loki-muted"> · {aside}</span>}
      </span>
      {count != null && count > 0 && (
        <span className="text-loki-muted tabular-nums" style={PHONE_TYPE.meta}>
          {countText(count)}
        </span>
      )}
      {(onTitle ?? onToggle) && (
        <Icon
          name={onTitle ? "chevron-right" : "chevron-down"}
          size={18}
          className={onToggle && !open ? "text-loki-muted transition-transform -rotate-90" : "text-loki-muted transition-transform"}
        />
      )}
    </>
  );
  const btnCls = "flex items-center gap-2 w-full min-h-11 pt-3 pb-1 border-0 bg-transparent text-loki-fg text-left";
  return (
    <section className="pb-2" aria-label={title}>
      <h2 className="m-0 font-normal" data-flip={`head:${title}`}>
        {onTitle ? (
          <button
            type="button"
            className={`${btnCls} cursor-pointer`}
            style={safeX()}
            data-launch={`section:${title}`}
            aria-label={titleLabel}
            onClick={onTitle}
          >
            {inner}
          </button>
        ) : onToggle ? (
          <button type="button" className={`${btnCls} cursor-pointer`} style={safeX()} aria-expanded={open} onClick={onToggle}>
            {inner}
          </button>
        ) : (
          <span className={`${btnCls} cursor-default`} style={safeX()}>
            {inner}
          </span>
        )}
      </h2>
      {open && children}
    </section>
  );
}

export function RowGroup({ title, radio = false, children }: { title?: string; radio?: boolean; children: ReactNode }) {
  return (
    <section className={PHONE_GROUP} data-grouped="" aria-label={title}>
      {title && (
        <h2 className={PHONE_GROUP_TITLE} style={{ ...safeX(), ...PHONE_TYPE.meta }}>
          {title}
        </h2>
      )}
      <ul className={PHONE_LIST} role={radio ? "radiogroup" : undefined} aria-label={radio ? title : undefined}>
        {children}
      </ul>
    </section>
  );
}

export function MenuRow({
  icon,
  label,
  aside = null,
  page = false,
  sheet = false,
  danger = false,
  checked,
  disabled = false,
  launch,
  onClick,
}: {
  icon: IconName;
  label: string;
  aside?: ReactNode;
  page?: boolean;
  sheet?: boolean;
  danger?: boolean;
  checked?: boolean;
  disabled?: boolean;
  launch?: string;
  onClick: () => void;
}) {
  return (
    <li role={checked === undefined ? undefined : "none"}>
      <button
        type="button"
        className={`group/row flex items-center gap-3 w-full min-h-13 px-1 border-0 border-b border-loki-border bg-transparent text-left cursor-pointer active:bg-loki-hover disabled:text-loki-muted disabled:cursor-default in-data-[grouped]:border-b-0 ${
          danger ? "text-loki-negative" : "text-loki-fg"
        }`}
        style={{ ...PHONE_TYPE.emph, ...safeX() }}
        data-launch={launch}
        role={checked === undefined ? undefined : "radio"}
        aria-checked={checked}
        aria-haspopup={sheet ? "dialog" : undefined}
        disabled={disabled}
        onClick={onClick}
      >
        <Icon name={icon} size={22} />
        <span className="flex-1 min-w-0 truncate group-aria-[checked=true]/row:font-bold">{label}</span>
        {aside != null && aside !== false && (
          <span className="text-loki-muted" style={PHONE_TYPE.body}>
            {aside}
          </span>
        )}
        {page && <Icon name="chevron-right" size={18} className="text-loki-muted" />}
        {checked !== undefined && <Icon name="check" size={20} className="text-phone-link invisible group-aria-[checked=true]/row:visible" />}
      </button>
    </li>
  );
}

export function FactRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <li className={PHONE_FACT} style={{ ...safeX(), ...PHONE_TYPE.body }}>
      <span className="flex-none text-loki-fg">{label}</span>
      <span className="flex-[1_1_6em] min-w-0 text-right text-loki-muted [overflow-wrap:anywhere] tabular-nums">{value}</span>
    </li>
  );
}

export function StateWord({ state, children }: { state: "on" | "wait" | "off"; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span
        aria-hidden
        className="w-2.5 h-2.5 box-border border-2 border-loki-muted rounded-full data-[state=on]:border-phone-presence data-[state=on]:bg-phone-presence data-[state=off]:border-loki-negative"
        data-state={state}
      />
      {children}
    </span>
  );
}

const SKELETON_WIDTHS = [
  [62, 84],
  [48, 70],
  [70, 58],
  [54, 78],
  [66, 64],
] as const;

export function SkeletonRows({ label, rows = 4 }: { label: string; rows?: number }) {
  return (
    <div className="pointer-events-none" style={{ animation: "loki-word-in 240ms ease-out 300ms both" }} role="status">
      <span className="sr-only">{label}</span>
      <ul aria-hidden className={PHONE_LIST}>
        {SKELETON_WIDTHS.slice(0, rows).map(([title, preview]) => (
          <li key={`${title}-${preview}`} className="loki-phone-row flex items-center gap-3 min-h-15 w-full py-2" style={safeX()}>
            <span className="loki-phone-skel flex-none w-9 h-9 rounded-full" />
            <span className="flex-1 min-w-0 grid gap-0.5">
              <span className="loki-phone-skel rounded-lg h-3" style={{ width: `${title}%` }} />
              <span className="loki-phone-skel rounded-lg h-2.5 mt-1" style={{ width: `${preview}%` }} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SkeletonCard({ label, compact = false }: { label: string; compact?: boolean }) {
  return (
    <div
      className={
        compact
          ? "pointer-events-none grid gap-3 m-0 p-4 border border-loki-border rounded-xl bg-loki-panel"
          : "pointer-events-none grid gap-3 m-3 p-4 border border-loki-border rounded-3xl bg-loki-panel"
      }
      style={{ animation: "loki-word-in 240ms ease-out 300ms both" }}
      role="status"
    >
      <span className="sr-only">{label}</span>
      <div aria-hidden className="flex items-center gap-3 mb-2">
        <span className="loki-phone-skel flex-none w-9 h-9 rounded-full" />
        <span className="flex-1 min-w-0 grid gap-0.5">
          <span className="loki-phone-skel rounded-lg h-3" style={{ width: "46%" }} />
          <span className="loki-phone-skel rounded-lg h-2.5 mt-1" style={{ width: "68%" }} />
        </span>
      </div>
      {[92, 84, 88, 52].map((w) => (
        <span key={w} aria-hidden className="loki-phone-skel rounded-lg h-3" style={{ width: `${w}%` }} />
      ))}
    </div>
  );
}

export function SimpleRow({
  leading,
  title,
  titleClass = "truncate",
  preview,
  meta,
  chevron = false,
  dim = false,
  indent = 0,
  expanded,
  trailing,
  below,
  ariaLabel,
  onClick,
}: {
  leading?: ReactNode;
  title: ReactNode;
  titleClass?: string;
  preview?: ReactNode;
  meta?: ReactNode;
  chevron?: boolean;
  dim?: boolean;
  indent?: number;
  expanded?: boolean;
  trailing?: ReactNode;
  below?: ReactNode;
  ariaLabel?: string;
  onClick?: () => void;
}) {
  const pad: CSSProperties = {
    paddingLeft: "calc(var(--phone-gutter) + var(--phone-safe-left))",
    paddingRight: trailing ? "var(--phone-space-2)" : "calc(var(--phone-gutter) + var(--phone-safe-right))",
  };
  const indentCls = indent === 1 ? "pl-4" : indent >= 2 ? "pl-8" : "";
  const body = (
    <>
      {leading}
      <span className="flex-1 min-w-0 grid gap-0.5 group-data-[dim]/item:opacity-75">
        <span className="flex items-start justify-between gap-2">
          <span className={`flex-1 min-w-0 font-normal ${titleClass}`} style={PHONE_TYPE.emph}>
            {title}
          </span>
          {meta && (
            <span className="flex-none pt-0.5 text-loki-muted whitespace-nowrap tabular-nums" style={PHONE_TYPE.meta}>
              {meta}
            </span>
          )}
        </span>
        {preview && (
          <span className="text-loki-muted truncate leading-tight" style={PHONE_TYPE.body}>
            {preview}
          </span>
        )}
      </span>
      {chevron && <Icon name="chevron-right" size={18} className="text-loki-muted flex-none" />}
    </>
  );
  const cls = "loki-phone-row relative flex-1 min-w-0 flex items-center gap-3 min-h-14 py-2 border-0 bg-transparent text-left text-loki-fg select-none";
  return (
    <li className={`group/item relative data-[open]:bg-loki-well ${indentCls}`} data-dim={dim || undefined} data-open={expanded || undefined}>
      <div className="flex items-stretch">
        {onClick ? (
          <button
            type="button"
            className={`${cls} cursor-pointer active:bg-loki-hover`}
            style={pad}
            aria-label={ariaLabel}
            aria-expanded={expanded}
            onClick={onClick}
          >
            {body}
          </button>
        ) : (
          <div className={cls} style={pad}>
            {body}
          </div>
        )}
        {trailing}
      </div>
      {below}
    </li>
  );
}
