import { useCallback, useRef, type CSSProperties, type ReactNode } from "react";
import { useFlip } from "../kit/use-flip";
import { Button, Sheet } from "../components";
import { Icon, type IconName } from "./icons";
import { useHeightVar } from "../shared/use-height-var";
import { useScrollMemory } from "./session";

export const safeX = (px = "var(--phone-gutter)"): CSSProperties => ({
  paddingLeft: `calc(${px} + var(--phone-safe-left))`,
  paddingRight: `calc(${px} + var(--phone-safe-right))`,
});

export const PHONE_TYPE = {
  micro: { fontSize: "var(--phone-text-micro)" },
  tab: { fontSize: "var(--phone-text-tab)" },
  meta: { fontSize: "var(--phone-text-meta)" },
  body: { fontSize: "var(--phone-text-body)", lineHeight: "var(--phone-leading)" },
  emph: { fontSize: "var(--phone-text-emph)" },
  title: { fontSize: "var(--phone-text-title)" },
  large: { fontSize: "var(--phone-text-large)", lineHeight: "var(--phone-leading-tight)" },
} as const satisfies Record<string, CSSProperties>;

export const PHONE_PAGE = "loki-phone-page relative flex-1 min-h-0 flex flex-col";
export const PHONE_SCROLL = "loki-phone-scroll relative flex-1 min-h-0 overflow-y-auto overscroll-contain";
export const PHONE_ICON_BTN =
  "inline-grid place-items-center flex-none min-w-11 min-h-11 p-0 border-0 rounded-lg bg-transparent text-loki-fg cursor-pointer transition active:scale-95 active:not-disabled:bg-loki-hover disabled:opacity-50 disabled:cursor-default";
export const PHONE_CAPSULE = "flex-none flex items-center rounded-xl border surface shadow-low";
export const PHONE_CIRCLE =
  "inline-grid place-items-center flex-none w-11 h-11 p-0 rounded-xl border surface shadow-low text-loki-fg cursor-pointer transition active:scale-95 active:bg-loki-hover";
export const PHONE_TITLE = "font-bold leading-tight text-loki-fg";
export const PHONE_META = "text-loki-muted [overflow-wrap:anywhere]";
export const PHONE_ERROR = "m-0 text-loki-negative [overflow-wrap:anywhere]";
export const PHONE_EMPTY = "loki-phone-empty grid justify-items-center gap-3 m-0 text-loki-muted text-center";
export const PHONE_LIST = "list-none m-0 p-0";
export const PHONE_GROUP = "py-2 border-t border-loki-border";
export const PHONE_GROUP_TITLE = "m-0 pt-3 pb-1 font-bold text-loki-muted";
export const PHONE_GROUP_NOTE = "m-0 pb-4 text-loki-muted";
export const PHONE_FACT = "flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 min-h-11 py-3";
export const PHONE_SHEET = "loki-phone-sheet grid border-t surface shadow-sheet grid-cols-[minmax(0,1fr)] gap-3 rounded-t-xl rounded-b-none overflow-y-auto";
export const PHONE_SOLID_SHEET =
  "loki-phone-sheet grid !border-0 bg-loki-bg [backdrop-filter:none] shadow-sheet grid-cols-[minmax(0,1fr)] gap-0 rounded-t-xl rounded-b-none overflow-y-auto";
export const PHONE_SHEET_STYLE: CSSProperties = {
  padding:
    "var(--phone-space-4) calc(var(--phone-gutter) + var(--phone-safe-right)) calc(var(--phone-space-4) + var(--phone-safe-bottom)) calc(var(--phone-gutter) + var(--phone-safe-left))",
};
export const PHONE_SOLID_SHEET_STYLE: CSSProperties = {
  ...PHONE_SHEET_STYLE,
  paddingTop: "var(--phone-space-2)",
};

export function useTopClearance<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useHeightVar(
    useCallback(() => ref.current, []),
    "--phone-top-clearance",
  );
  return ref;
}

export function TopBar({
  left,
  title,
  sub,
  right,
  banner,
  progress = null,
  height = 48,
  inline = false,
}: {
  inline?: boolean;
  left?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
  banner?: ReactNode;
  progress?: number | null;
  height?: number;
}) {
  const ref = useTopClearance<HTMLElement>();
  return (
    <header
      ref={ref}
      className="absolute top-0 inset-x-0 pb-3 pointer-events-none [&>*]:pointer-events-auto"
      style={{
        zIndex: "var(--phone-layer-bar)",
        paddingTop: "var(--phone-safe-top)",
        background: "linear-gradient(var(--loki-bg) 75%, transparent)",
      }}
    >
      <div
        className="flex items-center gap-2"
        style={{
          minHeight: height,
          paddingLeft: "calc(var(--phone-space-2) + var(--phone-safe-left))",
          paddingRight: "calc(var(--phone-space-3) + var(--phone-safe-right))",
        }}
      >
        {left && <div className={PHONE_CAPSULE}>{left}</div>}
        <div className={inline ? "flex-1 min-w-0 first:pl-2 flex items-baseline gap-2" : "flex-1 min-w-0 first:pl-2"}>
          <h1 className={`${PHONE_TITLE} m-0 truncate`} style={PHONE_TYPE.emph} data-phone-heading tabIndex={-1}>
            {title}
          </h1>
          {sub && (
            <div
              className={
                inline
                  ? "flex items-center gap-2 mt-0.5 truncate text-loki-muted min-w-0"
                  : "flex items-center gap-2 mt-0.5 overflow-hidden whitespace-nowrap text-loki-muted"
              }
              style={PHONE_TYPE.meta}
            >
              {sub}
            </div>
          )}
        </div>
        {right && <div className={`${PHONE_CAPSULE} gap-1`}>{right}</div>}
      </div>
      {banner}
      {progress !== null && (
        <div aria-hidden className="h-0.5 bg-loki-border overflow-hidden">
          <div
            className="h-full bg-loki-accent origin-left"
            style={{
              transform: `scaleX(${Math.max(0, Math.min(1, progress)).toFixed(3)})`,
              transition: "transform var(--spring-smooth-ms) var(--spring-smooth)",
            }}
          />
        </div>
      )}
    </header>
  );
}

export function Scroll({
  children,
  style,
  memory,
  flush = false,
  flip,
}: {
  children: ReactNode;
  style?: CSSProperties;
  memory?: string;
  flush?: boolean;
  flip?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useScrollMemory(ref, memory);
  useFlip(ref, flip);
  return (
    <div
      ref={ref}
      className={PHONE_SCROLL}
      style={{
        ...safeX(),
        paddingTop: flush ? "var(--phone-top-clearance)" : "calc(var(--phone-top-clearance) + var(--phone-space-3))",
        paddingBottom: "var(--phone-space-6)",
        scrollPaddingTop: "var(--phone-top-clearance)",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function BackButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button type="button" className={PHONE_ICON_BTN} onClick={onClick} aria-label={`Back to ${label}`}>
      <Icon name="back" size={22} />
    </button>
  );
}

export function ConfirmSheet({
  title,
  children,
  action,
  busyAction,
  tone = "negative",
  busy = false,
  error = null,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  action: string;
  busyAction?: string;
  tone?: "negative" | "brass";
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet label={title} onClose={busy ? undefined : onClose} placement="bottom" className={PHONE_SHEET} style={PHONE_SHEET_STYLE}>
      <div className="flex-1 min-w-0 grid gap-0.5">
        <h2 className={`${PHONE_TITLE} m-0`} style={PHONE_TYPE.emph}>
          {title}
        </h2>
        <div className="text-loki-muted" style={PHONE_TYPE.body}>
          {children}
        </div>
      </div>
      {error && (
        <p role="alert" className={PHONE_ERROR} style={PHONE_TYPE.meta}>
          {error}
        </p>
      )}
      <div className="grid grid-cols-[1fr_2fr] gap-2">
        <Button size="touch" tone="paper" disabled={busy} onClick={onClose} className="justify-center">
          Cancel
        </Button>
        <Button size="touch" tone={tone} disabled={busy} onClick={onConfirm} className="justify-center">
          {busy ? (busyAction ?? action) : error ? "Try again" : action}
        </Button>
      </div>
    </Sheet>
  );
}

export function PageShell({
  left,
  title,
  sub,
  right,
  banner,
  progress,
  inline,
  memory,
  flush,
  flip,
  scrollStyle,
  children,
  after,
}: {
  left?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
  banner?: ReactNode;
  progress?: number | null;
  inline?: boolean;
  memory?: string;
  flush?: boolean;
  flip?: string;
  scrollStyle?: CSSProperties;
  children: ReactNode;
  after?: ReactNode;
}) {
  return (
    <div className={PHONE_PAGE}>
      <TopBar left={left} title={title} sub={sub} right={right} banner={banner} progress={progress} inline={inline} />
      <Scroll memory={memory} flush={flush} flip={flip} style={scrollStyle}>
        {children}
      </Scroll>
      {after}
    </div>
  );
}

export function EmptyState({
  headline,
  body,
  icon,
  done = false,
  status = Boolean(icon),
  children,
}: {
  headline?: ReactNode;
  body?: ReactNode;
  icon?: IconName;
  done?: boolean;
  status?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={`${PHONE_EMPTY} py-6`} style={{ ...safeX(), ...PHONE_TYPE.body }} role={status ? "status" : undefined}>
      {icon && (
        <span className={`inline-grid place-items-center mb-1 ${done ? "text-loki-positive" : "text-loki-muted"}`}>
          <Icon name={icon} size={done ? 30 : 28} />
        </span>
      )}
      {headline && (
        <p className="m-0 font-bold text-loki-fg" style={PHONE_TYPE.title}>
          {headline}
        </p>
      )}
      {body && <p className="m-0">{body}</p>}
      {children}
    </div>
  );
}

export function PhoneSheet({
  label,
  title,
  sub,
  headAside,
  error,
  solid = false,
  busy = false,
  onClose,
  cancelLabel = "Cancel",
  primary,
  children,
}: {
  label?: string;
  title?: ReactNode;
  sub?: ReactNode;
  headAside?: ReactNode;
  error?: string | null;
  solid?: boolean;
  busy?: boolean;
  onClose: () => void;
  cancelLabel?: string | null;
  primary?: { label: string; tone?: "brass" | "negative" | "positive"; disabled?: boolean; onClick: () => void };
  children?: ReactNode;
}) {
  return (
    <Sheet
      label={label ?? (typeof title === "string" ? title : "Sheet")}
      onClose={busy ? undefined : onClose}
      placement="bottom"
      className={solid ? PHONE_SOLID_SHEET : PHONE_SHEET}
      style={solid ? PHONE_SOLID_SHEET_STYLE : PHONE_SHEET_STYLE}
    >
      {(title || sub || headAside) && (
        <div className="flex items-start gap-3">
          <div className="flex-1 min-w-0 grid gap-0.5">
            {title && (
              <h2 className={`${PHONE_TITLE} m-0`} style={PHONE_TYPE.emph}>
                {title}
              </h2>
            )}
            {sub && (
              <p className={`${PHONE_META} m-0`} style={PHONE_TYPE.meta}>
                {sub}
              </p>
            )}
          </div>
          {headAside}
        </div>
      )}
      {error && (
        <p role="alert" className={PHONE_ERROR} style={PHONE_TYPE.meta}>
          {error}
        </p>
      )}
      {children}
      {(cancelLabel !== null || primary) &&
        (primary ? (
          <div className="grid grid-cols-[1fr_2fr] gap-2">
            {cancelLabel !== null && (
              <Button size="touch" tone="paper" disabled={busy} onClick={onClose} className="justify-center">
                {cancelLabel}
              </Button>
            )}
            <Button size="touch" tone={primary.tone ?? "brass"} disabled={busy || primary.disabled} onClick={primary.onClick} className="justify-center">
              {primary.label}
            </Button>
          </div>
        ) : (
          <Button size="touch" tone="paper" block disabled={busy} onClick={onClose} className="justify-center">
            {cancelLabel}
          </Button>
        ))}
    </Sheet>
  );
}
