import type {
  ButtonHTMLAttributes,
  CSSProperties,
  HTMLAttributes,
  InputHTMLAttributes,
  KeyboardEvent,
  MouseEvent,
  ReactElement,
  ReactNode,
  Ref,
  TextareaHTMLAttributes,
} from "react";
import { cloneElement, forwardRef, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Toaster, toast } from "sonner";
import { assignRef, cx, firstControl, FOCUSABLE } from "./parts";
import { useSheetMotion } from "./sheet-motion";
import { LAYER } from "../kit/layers";
import { useLeave } from "../kit/leave";
import { lastInput } from "../kit/motion";
import { Icon, type IconName } from "../shared/icons";
import { capitalChildren, capitalFirst } from "../kit/words";
import { ariaShortcut } from "../shell/keymap";
import { inLan } from "../workspace/env";
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { Button as UiButton } from "@/ui/button";
import { Badge } from "@/ui/badge";
import { Dialog, DialogOverlay, DialogPopup, DialogPortal, DialogViewport } from "@/ui/dialog";
import { useListToggle } from "./list-toggle";
import { CheckIcon, PanelLeftOpenIcon, SearchIcon, XIcon } from "lucide-react";

export type Tone = "quiet" | "paper" | "brass" | "positive" | "negative";
export type Size = "sm" | "md" | "touch";

export const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: Tone;
  size?: Size;
  bare?: boolean;
  block?: boolean;
  kbd?: ReactNode;
}

const KIND: Record<Tone, "push" | "plain" | "default" | "destructive"> = {
  quiet: "push",
  paper: "push",
  brass: "plain",
  positive: "default",
  negative: "destructive",
};
const BARE_INK: Record<Tone, string> = {
  quiet: "text-muted-foreground",
  paper: "text-foreground",
  brass: "text-loki-accent",
  positive: "text-loki-accent",
  negative: "text-destructive",
};
const TOUCH_TONE: Record<Tone, string> = {
  quiet: "border-loki-control-border text-loki-muted",
  paper: "border-loki-control-border text-loki-fg",
  brass: "border-loki-control-border text-loki-accent aria-[pressed=true]:border-loki-accent aria-[pressed=true]:bg-loki-brass-soft",
  positive: "border-loki-affirm bg-loki-affirm text-loki-on-affirm",
  negative: "border-loki-control-border text-loki-negative",
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { tone = "quiet", size = "sm", bare, block, kbd, className, children, type = "button", title, ...rest },
  ref,
) {
  const keyTip = kbd != null && typeof kbd === "string" ? kbd : null;
  const tip = keyTip ? `${title ?? (typeof children === "string" ? capitalFirst(children) : "")} (${keyTip})`.trim() : title;
  const shortcut = keyTip ? ariaShortcut(keyTip) : undefined;
  if (inLan || size === "touch")
    return (
      <button
        ref={ref}
        type={type}
        className={cx(
          "inline-flex items-center justify-center gap-2 box-border border rounded-lg bg-transparent font-semibold leading-tight whitespace-nowrap cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-default",
          size === "touch" ? "min-h-11 px-3 text-sm" : size === "md" ? "min-h-9 px-3 text-sm" : "min-h-7 px-3 text-xs",
          TOUCH_TONE[tone],
          bare && tone !== "positive" && "border-transparent",
          block && "w-full justify-start text-left whitespace-normal",
          className,
        )}
        title={tip}
        aria-keyshortcuts={shortcut}
        {...rest}
      >
        {capitalChildren(children)}
      </button>
    );
  const variant = bare && tone !== "positive" ? "ghost" : KIND[tone];
  return (
    <UiButton
      ref={ref}
      type={type}
      variant={variant}
      size={size === "md" ? "default" : "sm"}
      className={cx(bare && tone !== "positive" && BARE_INK[tone], block && "w-full justify-start text-left whitespace-normal", className)}
      title={tip}
      aria-keyshortcuts={shortcut}
      {...rest}
    >
      {capitalChildren(children)}
    </UiButton>
  );
});

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  label: string;
  size?: 24 | 28 | 32 | 36 | 40 | 44;
  tone?: Tone;
  hairline?: boolean;
  danger?: boolean;
  children: ReactNode;
}

const ICON_SIZE = { 24: "icon-xs", 28: "icon-sm", 32: "icon-md", 36: "icon", 40: "icon-lg", 44: "icon-touch" } as const;

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, size = 28, tone = "quiet", hairline, danger, className, style, type = "button", title, ...rest },
  ref,
) {
  return (
    <UiButton
      ref={ref}
      type={type}
      aria-label={label}
      title={title ?? label}
      variant={hairline ? "push" : "ghost"}
      size={ICON_SIZE[size]}
      className={cx(!hairline && BARE_INK[tone], danger && "hover:text-destructive", className)}
      style={style}
      {...rest}
    />
  );
});

export function NavButton({ current, className, type = "button", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { current: boolean }) {
  return (
    <button
      type={type}
      aria-current={current ? "page" : undefined}
      className={cx(
        "flex w-full box-border cursor-default items-center gap-2 rounded-md border border-transparent bg-transparent px-2 py-1 text-left font-sans text-sm text-loki-fg transition-colors [&:hover:not([aria-selected=true])]:bg-loki-hover aria-[current]:bg-loki-selection aria-[current]:font-semibold aria-[current]:text-loki-fg aria-[selected=true]:bg-loki-selection aria-[selected=true]:text-loki-fg",
        className,
      )}
      {...rest}
    />
  );
}

export interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  active?: boolean;
  brass?: boolean;
  attention?: boolean;
  tone?: string;
  static?: boolean;
  touch?: boolean;
  label?: boolean;
  float?: boolean;
  tag?: boolean;
}

export function Chip(props: ChipProps) {
  const { active, brass, attention, tone, static: isStatic, touch, label, float, tag, className, style, children, type = "button", ...rest } = props;
  if (inLan || touch) {
    const cls = cx(
      "inline-flex items-center gap-2 box-border border bg-transparent text-xs leading-tight whitespace-nowrap flex-none active:scale-95 disabled:opacity-50 disabled:cursor-default",
      tag ? "rounded-sm min-h-0 py-px px-2" : touch ? "rounded-md min-h-8 px-3 py-1" : "rounded-md min-h-6 px-2 py-0.5",
      active
        ? "border-loki-fg bg-loki-selection text-loki-fg"
        : brass
          ? "border-loki-accent bg-loki-brass-soft text-loki-accent"
          : attention
            ? "border-loki-attention bg-loki-attention text-loki-on-attention font-bold"
            : "border-loki-control-border text-loki-muted",
      label ? "font-semibold" : "font-normal",
      isStatic || tone ? "cursor-default" : "cursor-pointer",
      float && "surface border shadow-low",
      className?.includes("loki-suggestion-chip") && "loki-chip",
      className,
    );
    const toned = tone ? { color: tone, borderColor: tone, ...style } : style;
    if (isStatic || tone) {
      const { onClick: _onClick, disabled: _disabled, ...span } = rest as ButtonHTMLAttributes<HTMLButtonElement>;
      return (
        <span className={cls} style={toned} {...span}>
          {children}
        </span>
      );
    }
    return (
      <button type={type} className={cls} style={toned} {...rest}>
        {children}
      </button>
    );
  }
  const look = cx(
    "h-6 px-2 font-normal",
    tag ? "rounded-sm" : "rounded-md",
    (active || brass || attention) && "font-semibold",
    label && "font-semibold",
    tag && "h-auto py-px",
    float && "bg-loki-panel shadow-low",
    !isStatic && !tone && "cursor-pointer hover:brightness-110 disabled:cursor-default disabled:opacity-50",
    className,
  );
  const variant = active || brass || attention ? "default" : "secondary";
  const toned = tone ? { color: tone, ...style } : style;
  if (isStatic || tone) {
    const { onClick: _onClick, disabled: _disabled, ...span } = rest as ButtonHTMLAttributes<HTMLButtonElement>;
    return (
      <Badge variant={variant} className={look} style={toned} {...span}>
        {children}
      </Badge>
    );
  }
  return (
    <Badge variant={variant} className={look} style={toned} render={<button type={type} />} {...rest}>
      {children}
    </Badge>
  );
}

interface FieldMods {
  size?: Size;
  mono?: boolean;
  bare?: boolean;
  inline?: boolean;
}
const FIELD_BASE =
  "block w-full box-border min-h-9 px-3 py-1 border border-loki-border rounded-md bg-loki-well text-loki-fg font-sans text-sm leading-snug transition-colors placeholder:text-loki-muted placeholder:opacity-100 disabled:opacity-50 aria-[invalid=true]:border-loki-negative";
const FIELD_SIZE: Record<Size, string | null> = { sm: "min-h-7 px-3 py-1 text-xs", md: null, touch: "min-h-11 p-3 text-sm" };
const fieldClass = ({ size = "md", mono, bare, inline }: FieldMods, className?: string) =>
  cx(
    FIELD_BASE,
    !bare &&
      !inline &&
      "[&:hover:not(:disabled)]:border-loki-control-border focus:border-loki-accent aria-[invalid=true]:focus:border-loki-negative [.loki-phone_&]:focus:border-loki-control-border",
    FIELD_SIZE[size],
    mono && "font-mono",
    bare && "min-h-0 px-4 py-3 border-0 border-b border-loki-border rounded-none bg-transparent [&:hover:not(:disabled)]:border-loki-border",
    inline &&
      "min-h-0 px-1 py-0.5 -mx-1 border-transparent bg-transparent [&:hover:not(:disabled)]:border-loki-control-border [&:hover:not(:disabled)]:bg-loki-well focus:border-loki-control-border focus:bg-loki-well",
    className,
  );
const inlineStyle = (inline: boolean | undefined, style: CSSProperties | undefined): CSSProperties | undefined =>
  inline ? { width: "calc(100% + 8px)", font: "inherit", lineHeight: "inherit", ...style } : style;

export type FieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, "size"> & FieldMods;
export const Field = forwardRef<HTMLInputElement, FieldProps>(function Field({ size, mono, bare, inline, className, style, ...rest }, ref) {
  if (rest.type === "search" && !inLan && !bare && !inline && size !== "touch")
    return (
      <div
        data-slot="input-group"
        role="group"
        className={cx(
          "group/input-group relative flex h-7 w-full min-w-0 items-center rounded-md border border-loki-border bg-loki-panel focus-within:border-loki-accent",
          className,
        )}
        style={style}
      >
        <div
          data-slot="input-group-addon"
          className="order-first flex h-auto cursor-text items-center justify-center gap-2 py-1 pl-3 text-sm font-semibold text-muted-foreground select-none"
        >
          <SearchIcon aria-hidden className="size-3.5" />
        </div>
        <input
          ref={ref}
          data-slot="input-group-control"
          className={cx(
            "h-8 w-full min-w-0 flex-1 border-0 bg-transparent px-2 py-1 text-sm placeholder:text-muted-foreground disabled:pointer-events-none disabled:opacity-50",
            mono && "font-mono",
          )}
          {...rest}
        />
      </div>
    );
  return <input ref={ref} className={fieldClass({ size, mono, bare, inline }, className)} style={inlineStyle(inline, style)} {...rest} />;
});

export type TextAreaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & FieldMods;
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea({ size, mono, bare, inline, className, style, ...rest }, ref) {
  return (
    <textarea
      ref={ref}
      className={cx(fieldClass({ size, mono, bare, inline }, className), "resize-none overflow-y-auto")}
      style={inlineStyle(inline, style)}
      {...rest}
    />
  );
});

export interface RowProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  selected?: boolean;
  dense?: boolean;
  touch?: boolean;
  flush?: boolean;
}

export const Row = forwardRef<HTMLButtonElement, RowProps>(function Row({ selected, dense, touch, flush, className, type = "button", ...rest }, ref) {
  return (
    <button
      ref={ref}
      type={type}
      data-selected={selected || undefined}
      className={cx(
        "flex items-center gap-2 w-full box-border text-left px-2 py-1 border border-transparent bg-transparent text-loki-fg cursor-pointer transition-colors hover:bg-loki-hover aria-[selected=true]:bg-loki-selection aria-[checked=true]:bg-loki-selection data-[selected]:bg-loki-selection aria-[current]:bg-loki-selection",
        dense ? "rounded-md" : "rounded-lg",
        touch && "min-h-11",
        flush && "rounded-none items-start [&+&]:border-t-loki-border",
        className,
      )}
      {...rest}
    />
  );
});

export interface SheetProps {
  label: string;
  onClose?: () => void;
  width?: number | string;
  height?: number | string;
  top?: string;
  placement?: "top" | "bottom" | "right";
  scroll?: boolean;
  zIndex?: number;
  escape?: boolean;
  clear?: boolean;
  className?: string;
  style?: CSSProperties;
  cardProps?: HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, unknown>;
  children: ReactNode;
}

export function Sheet(props: SheetProps) {
  return props.placement === "bottom" ? <BottomSheet {...props} /> : <DialogSheet {...props} />;
}

export function SheetHeader({ title, note, onClose }: { title: ReactNode; note?: ReactNode; onClose?: () => void }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-loki-border px-5 py-3">
      <div className="grid min-w-0 gap-1">
        <h2 className="m-0 text-base font-bold text-loki-fg">{title}</h2>
        {note && <Meta wrap>{note}</Meta>}
      </div>
      {onClose && (
        <IconButton label="Close" size={32} onClick={onClose}>
          <XIcon className="size-4" aria-hidden />
        </IconButton>
      )}
    </div>
  );
}

export function SheetFooter({ error, children }: { error?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-loki-border px-5 py-3">
      {error && (
        <Meta role="alert" negative wrap className="mr-auto">
          {error}
        </Meta>
      )}
      {children}
    </div>
  );
}

export function sheetCloses(reason: string, { canClose, escape }: { canClose: boolean; escape: boolean }): boolean {
  if (!canClose) return false;
  return reason !== "escape-key" || escape;
}

function DialogSheet({
  label,
  onClose,
  width = 560,
  height,
  top,
  placement = "top",
  scroll,
  zIndex = LAYER.modal,
  escape = !!onClose,
  clear = false,
  className,
  style,
  cardProps,
  children,
}: SheetProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [grows] = useState(() => lastInput() === "pointer");
  const sidePeek = placement === "right";
  const viewportStyle = sidePeek ? { zIndex, padding: 0 } : { zIndex, paddingTop: top ?? "6vh", ...(top ? ({ "--sheet-top": top } as CSSProperties) : null) };
  return (
    <Dialog
      open
      disablePointerDismissal={!onClose}
      onOpenChange={(open, details) => {
        if (!open && onClose && sheetCloses(details.reason, { canClose: true, escape })) onClose();
      }}
    >
      <DialogPortal>
        <DialogOverlay
          className={cx("loki-sheet-veil fixed inset-0", clear ? "bg-transparent [animation:none]" : "bg-loki-veil")}
          data-grow={grows || undefined}
          style={{ zIndex }}
        />
        <DialogViewport
          className={cx(
            sidePeek ? "fixed inset-0 box-border flex justify-end p-0" : "box-border grid place-items-start justify-center",
            !sidePeek && scroll && "overflow-y-auto [&>.loki-sheet-card]:max-h-none [&>.loki-sheet-card]:overflow-visible [&>.loki-sheet-card]:mb-12",
          )}
          style={viewportStyle}
        >
          <DialogPopup
            ref={cardRef}
            aria-modal="true"
            aria-label={label}
            initialFocus={() => (cardRef.current && firstControl(cardRef.current)) ?? true}
            data-grow={grows || undefined}
            className={cx(
              "loki-sheet loki-sheet-card surface shadow-sheet border box-border flex flex-col overflow-hidden",
              sidePeek ? "h-full rounded-none border-y-0 border-r-0 border-l-loki-border" : "rounded-xl",
              className,
            )}
            style={{
              width,
              maxWidth: sidePeek ? "100%" : "calc(100% - 48px)",
              maxHeight: sidePeek || height !== undefined ? "none" : "84vh",
              ...(height !== undefined ? { height } : null),
              ...style,
            }}
            {...cardProps}
          >
            {children}
          </DialogPopup>
        </DialogViewport>
      </DialogPortal>
    </Dialog>
  );
}

export interface PopoverProps extends Omit<HTMLAttributes<HTMLDivElement>, "role"> {
  trigger: ReactElement<ButtonHTMLAttributes<HTMLButtonElement>>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role: "dialog" | "menu";
  "aria-label": string;
  anchor?: "left" | "right";
  side?: "below" | "above";
  width?: number;
  initialFocus?: () => HTMLElement | null | undefined;
  touch?: boolean;
  ref?: Ref<HTMLDivElement>;
}

function BottomSheet({ label, onClose, zIndex = LAYER.modal, escape = !!onClose, className, style, cardProps, children }: SheetProps) {
  const opener = useRef<Element | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const veilRef = useRef<HTMLDivElement>(null);
  const shell = typeof document !== "undefined" ? document.querySelector<HTMLElement>(".loki-phone-shell") : null;
  useSheetMotion(veilRef, cardRef, onClose, !!shell);
  useEffect(() => {
    opener.current = document.activeElement;
    const card = cardRef.current;
    // Outside (HTML): focus scrolls what it lands on into view; on the phone that scrolled the whole shell up under the
    // rising sheet and back, so the sheet seemed to open twice.
    if (card && !card.contains(document.activeElement)) (firstControl(card) ?? card).focus({ preventScroll: true });
    return () => {
      const el = opener.current;
      if (el instanceof HTMLElement && document.contains(el)) el.focus({ preventScroll: true });
    };
  }, []);
  const sheet: ReactNode = (
    <div
      ref={veilRef}
      className="loki-veil loki-veil--bottom absolute inset-0 box-border bg-loki-veil flex flex-col justify-end pt-0"
      data-sheet
      data-grow
      style={{ zIndex }}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose?.();
      }}
      onKeyDown={(e) => {
        if (escape && onClose && e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        } else if (e.key === "Tab" && !e.defaultPrevented) {
          const card = cardRef.current;
          if (!card) return;
          const stops = [...card.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
            (el) => !el.hasAttribute("disabled") && el.tabIndex >= 0 && el.getClientRects().length > 0,
          );
          if (stops.length === 0) return;
          const first = stops[0];
          const last = stops[stops.length - 1];
          const active = document.activeElement;
          if (e.shiftKey && (active === first || active === card)) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && active === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }}
    >
      <div
        ref={cardRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        data-grow
        className={cx(
          "loki-sheet loki-sheet-card loki-sheet-card--bottom surface shadow-sheet border border-b-0 border-x-0 box-border w-full max-w-none flex flex-col rounded-t-xl rounded-b-none overflow-hidden",
          className,
        )}
        style={{ maxHeight: "92vh", ...style }}
        {...cardProps}
      >
        {children}
      </div>
    </div>
  );
  return shell ? createPortal(sheet, shell) : sheet;
}

function PopoverPanel({
  panelRef,
  onClose,
  initialFocus,
  onKeyDown,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { panelRef?: Ref<HTMLDivElement>; onClose: () => void; initialFocus?: () => HTMLElement | null | undefined }) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef({ onClose, initialFocus });
  useEffect(() => {
    latest.current = { onClose, initialFocus };
  });
  useEffect(() => {
    const node = ref.current;
    const wrapper = node?.parentElement ?? null;
    latest.current.initialFocus?.()?.focus({ preventScroll: true });
    const away = (e: PointerEvent) => {
      if (e.target instanceof Node && !wrapper?.contains(e.target)) latest.current.onClose();
    };
    window.addEventListener("pointerdown", away, true);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      const a = document.activeElement;
      if (!a || a === document.body || node?.contains(a)) wrapper?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div
      ref={(el) => {
        ref.current = el;
        assignRef(panelRef, el);
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.defaultPrevented || e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
      {...rest}
    />
  );
}

export function Popover({
  trigger,
  open,
  onOpenChange,
  anchor = "left",
  side = "below",
  width = 320,
  initialFocus,
  touch,
  ref,
  className,
  style,
  ...rest
}: PopoverProps) {
  const grows = open && lastInput() === "pointer";
  if (inLan || touch)
    return (
      <>
        {cloneElement(trigger, {
          "aria-haspopup": rest.role,
          "aria-expanded": open,
          onClick: (e: MouseEvent<HTMLButtonElement>) => {
            trigger.props.onClick?.(e);
            onOpenChange(!open);
          },
        })}
        {open && (
          <PopoverPanel
            panelRef={ref}
            onClose={() => onOpenChange(false)}
            initialFocus={initialFocus}
            className={cx("loki-popover surface shadow-float border box-border absolute z-20 rounded-lg overflow-hidden", className)}
            data-grow={grows || undefined}
            style={{
              maxWidth: "calc(100% - 16px)",
              ...(side === "above" ? { top: "auto", bottom: "calc(100% + 6px)" } : { top: 30 }),
              [anchor]: 8,
              width,
              transformOrigin: `${side === "above" ? "bottom" : "top"} ${anchor}`,
              ...style,
            }}
            {...rest}
          />
        )}
      </>
    );
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={(next) => onOpenChange(next)}>
      <PopoverPrimitive.Trigger render={trigger} aria-haspopup={rest.role} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner
          side={side === "above" ? "top" : "bottom"}
          align={anchor === "right" ? "end" : "start"}
          sideOffset={6}
          className="isolate z-toast"
        >
          <PopoverPrimitive.Popup
            ref={ref}
            data-slot="popover-content"
            initialFocus={initialFocus ? () => initialFocus() ?? true : true}
            className={cx(
              "loki-popover static max-w-none surface border flex w-72 origin-(--transform-origin) flex-col gap-0 rounded-lg overflow-hidden p-0 text-sm text-popover-foreground shadow-float outline-hidden duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
              !grows && "data-open:animate-none",
              className,
            )}
            style={{ width, ...style }}
            {...rest}
          />
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

export function Kbd({ children, className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span aria-hidden className={cx("ml-1 rounded-sm border border-loki-border px-1 font-mono text-xs font-normal text-loki-muted", className)} {...rest}>
      {children}
    </span>
  );
}

export function Meta({ brass, negative, wrap, className, ...rest }: HTMLAttributes<HTMLSpanElement> & { brass?: boolean; negative?: boolean; wrap?: boolean }) {
  return <span className={cx("loki-meta", brass && "text-loki-accent!", negative && "loki-meta--negative", wrap && "loki-meta--wrap", className)} {...rest} />;
}

export function Title({ page, className, ...rest }: HTMLAttributes<HTMLDivElement> & { page?: boolean }) {
  return <div className={cx("loki-title", page && "loki-title--page", className)} {...rest} />;
}

export function Dot({
  size = 6,
  color,
  ring,
  pulse,
  halo,
  className,
  style,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & {
  size?: number;
  color: string;
  ring?: boolean;
  pulse?: boolean;
  halo?: boolean;
}) {
  return (
    <span
      className={cx("inline-block flex-none box-border rounded-full", pulse && "loki-pulse", halo && "outline outline-1 outline-loki-panel", className)}
      style={{ width: size, height: size, background: ring ? "transparent" : color, border: `1px solid ${color}`, ...style }}
      {...rest}
    />
  );
}

export function Empty({ title, children, card, className, ...rest }: HTMLAttributes<HTMLDivElement> & { title: ReactNode; card?: boolean }) {
  return (
    <div
      className={cx(
        "mx-auto text-center text-loki-muted",
        card ? "max-w-none rounded-lg border border-loki-border bg-loki-panel p-6" : "max-w-md",
        "[&_button]:mt-3 [&_p]:mt-2 [&_p]:mb-0 [&_p]:text-sm [&_p]:leading-relaxed",
        className,
      )}
      {...rest}
    >
      <Title className="text-base leading-tight font-semibold text-loki-fg">{title}</Title>
      {children}
    </div>
  );
}

const bannerLeave = (el: HTMLElement) =>
  el.closest(".loki-phone")
    ? [
        { opacity: 1, transform: "none" },
        { opacity: 0, transform: "translateY(-100%)" },
      ]
    : null;

export function Banner({ tone = "var(--loki-negative)", children, className, ...rest }: HTMLAttributes<HTMLDivElement> & { tone?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLeave(ref, bannerLeave, 220);
  return (
    <div
      ref={ref}
      role="status"
      data-banner=""
      className={cx("flex-none flex items-center gap-2 px-3 py-2 bg-loki-panel-header border-b border-loki-border text-loki-muted text-xs", className)}
      {...rest}
    >
      <Dot color={tone} />
      <span className="min-w-0">{children}</span>
    </div>
  );
}

export function Notices() {
  return (
    <Toaster
      className="loki-notices"
      position="top-right"
      offset={{ top: 48, right: 16 }}
      visibleToasts={3}
      duration={4000}
      style={{ zIndex: LAYER.toast }}
      toastOptions={{ className: "loki-notice", classNames: { actionButton: "loki-notice-action", cancelButton: "loki-notice-cancel" } }}
    />
  );
}

export const notify = toast;

export function Switch({
  on,
  onToggle,
  label,
  small = false,
  hideLabel = false,
  disabled = false,
}: {
  on: boolean;
  onToggle: () => void;
  label: string;
  small?: boolean;
  hideLabel?: boolean;
  disabled?: boolean;
}) {
  return (
    <label
      className={cx(
        "inline-flex items-center gap-2",
        disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
        small ? "text-xs" : "text-sm",
        on ? "text-foreground" : "text-muted-foreground",
      )}
    >
      <SwitchPrimitive.Root
        data-slot="switch"
        data-size={small ? "sm" : "default"}
        checked={on}
        disabled={disabled}
        onCheckedChange={() => onToggle()}
        aria-label={hideLabel ? label : undefined}
        className="peer group/switch relative inline-flex shrink-0 items-center rounded-full border border-transparent transition-colors after:absolute after:-inset-x-3 after:-inset-y-2 data-[size=default]:h-4 data-[size=default]:w-7 data-[size=sm]:h-3 data-[size=sm]:w-5 data-checked:bg-primary data-unchecked:bg-input data-disabled:cursor-not-allowed data-disabled:opacity-50"
      >
        <SwitchPrimitive.Thumb
          data-slot="switch-thumb"
          className="pointer-events-none block rounded-full bg-loki-on-affirm shadow-low transition-transform group-data-[size=default]/switch:size-3.5 group-data-[size=sm]/switch:size-2.5 group-data-[size=default]/switch:data-checked:translate-x-3 group-data-[size=sm]/switch:data-checked:translate-x-2 data-unchecked:translate-x-0"
        />
      </SwitchPrimitive.Root>
      {!hideLabel && label}
    </label>
  );
}

export function Checkbox({
  checked,
  onChange,
  label,
  className,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <label className={cx("inline-flex cursor-pointer items-center gap-2 select-none", className)}>
      <span className="relative inline-flex size-4 flex-none items-center justify-center">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-label={label} className="peer sr-only" />
        <span
          aria-hidden
          className="grid size-4 place-items-center rounded-sm border border-loki-border bg-loki-well text-loki-on-affirm transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-loki-accent peer-checked:border-loki-accent peer-checked:bg-loki-accent"
        >
          {checked && <CheckIcon className="size-3" />}
        </span>
      </span>
      {children}
    </label>
  );
}

export const countText = (n: number): string => (n > 99 ? "99+" : String(n));

export function rowStatus({
  unread,
  badge,
  badgeNoun = "waiting",
  live,
  note,
}: {
  unread?: boolean;
  badge?: number | null;
  badgeNoun?: string;
  live?: boolean;
  note?: string;
}): string {
  return [note || (unread && "unread"), badge != null && badge > 0 && `${countText(badge)} ${badgeNoun}`, live && "working"].filter(Boolean).join(", ");
}

export function ListIcon({ name }: { name: IconName }) {
  return (
    <span aria-hidden className="inline-grid size-5 flex-none place-items-center text-inherit">
      <Icon name={name} size={16} />
    </span>
  );
}

export interface ListRowProps {
  lead?: ReactNode;
  title: ReactNode;
  preview?: ReactNode;
  time?: string | null;
  badge?: number | null;
  badgeNoun?: string;
  unread?: boolean;
  note?: string;
  live?: boolean;
  liveAtEnd?: boolean;
  current?: boolean;
  dim?: boolean;
  flags?: ReactNode;
  label?: string;
  onOpen: () => void;
  onPrefetch?: () => void;
  onMenu?: (e: MouseEvent<HTMLButtonElement>) => void;
  actions?: ReactNode;
  launch?: string;
  rowId?: string;
  tabIndex?: number;
  onKeyDown?: (e: KeyboardEvent<HTMLButtonElement>) => void;
}

export const LIST_CLS = "m-0 list-none p-0";
export const LIST_ITEM_CLS = "loki-list-item group/item relative data-[dim]:opacity-60";
export const LIST_ROW_CLS =
  "loki-list-row box-border flex min-h-7 w-full cursor-pointer select-none items-center gap-2 rounded-md border-0 bg-transparent px-3 py-1 text-left font-sans text-sm leading-snug text-loki-fg transition-colors hover:bg-loki-hover hover:text-loki-fg";
export const LIST_ROW_COPY = "flex min-w-0 flex-1 flex-col";
export const LIST_ROW_TITLE = "flex min-w-0 items-center gap-1";
export const LIST_ROW_NAME = "min-w-0 truncate";
export const LIST_ROW_PREVIEW = "loki-list-row-preview truncate text-xs font-normal text-loki-muted";
export const LIST_ROW_TIME = "loki-list-row-time ml-auto flex-none pl-1 text-xs font-normal text-loki-muted";
export const LIST_BADGE_CLS = "loki-list-badge min-w-0 flex-none bg-transparent p-0 text-center text-xs font-normal leading-snug text-loki-muted tabular-nums";
export const PANE_LINE_CLS = "flex min-h-11 items-center gap-2 py-1 pr-3 pl-4";
export const PANE_TRAILING_CLS = "flex items-center gap-2 justify-self-end";

export function ListRow({
  lead,
  title,
  preview,
  time,
  badge,
  badgeNoun,
  unread = false,
  note,
  live = false,
  liveAtEnd = false,
  current = false,
  dim = false,
  flags,
  label,
  onOpen,
  onPrefetch,
  onMenu,
  actions,
  launch,
  rowId,
  tabIndex,
  onKeyDown,
}: ListRowProps) {
  const count = badge != null && badge > 0 ? badge : null;
  const status = rowStatus({ unread, badge: count, badgeNoun, live, note });
  const [shown, setShown] = useState(count);
  const [pops, setPops] = useState(0);
  if (shown !== count) {
    setShown(count);
    if (count !== null && (shown === null || count > shown)) setPops((n) => n + 1);
  }
  const liveDot =
    live && !liveAtEnd ? (
      <span aria-hidden className={cx("loki-list-row-live", !!lead && "absolute -right-0.5 -bottom-0.5 outline-2 outline-loki-panel")} />
    ) : null;
  const showTime = count === null && !(live && liveAtEnd) && !!time;
  return (
    <li className={LIST_ITEM_CLS} data-dim={dim || undefined} data-current={current || undefined}>
      <button
        type="button"
        className={cx(LIST_ROW_CLS, unread && "font-semibold")}
        aria-current={current ? "page" : undefined}
        aria-label={label}
        tabIndex={tabIndex}
        data-launch={launch}
        data-row={rowId}
        onClick={onOpen}
        onPointerEnter={onPrefetch}
        onFocus={onPrefetch}
        onKeyDown={onKeyDown}
        onContextMenu={
          onMenu
            ? (e) => {
                e.preventDefault();
                onMenu(e);
              }
            : undefined
        }
      >
        {lead ? (
          <span className="relative inline-flex flex-none">
            {lead}
            {liveDot}
          </span>
        ) : (
          liveDot
        )}
        <span className={LIST_ROW_COPY}>
          <span className={LIST_ROW_TITLE}>
            <span className={LIST_ROW_NAME}>{title}</span>
            {flags}
            {showTime && <span className={LIST_ROW_TIME}>{time}</span>}
          </span>
          {preview && <span className={LIST_ROW_PREVIEW}>{preview}</span>}
        </span>
        {status && <span className="sr-only">{status}</span>}
        {count !== null ? (
          <span key={pops} className={LIST_BADGE_CLS} data-pop={pops > 0 || undefined} aria-hidden title={`${countText(count)} ${badgeNoun ?? "waiting"}`}>
            {countText(count)}
          </span>
        ) : live && liveAtEnd ? (
          <span aria-hidden className="loki-list-row-live mx-1" title="Working" />
        ) : null}
      </button>
      {actions && (
        <span className="loki-list-row-actions pointer-events-none absolute top-1/2 right-1 flex -translate-y-1/2 gap-1 rounded-md bg-loki-hover opacity-0 transition-opacity group-hover/item:pointer-events-auto group-hover/item:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100">
          {actions}
        </span>
      )}
    </li>
  );
}

export function ListSection({
  title,
  icon,
  face,
  count,
  aside,
  open = true,
  onToggle,
  actions,
  children,
}: {
  title: string;
  icon?: IconName;
  face?: ReactNode;
  count?: number | null;
  aside?: ReactNode;
  open?: boolean;
  onToggle?: () => void;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const inner = (
    <>
      {onToggle && <Icon name="chevron-right" size={12} className={cx("transition-transform duration-120", open ? "rotate-90" : "rotate-0")} />}
      {face ?? (icon && <Icon name={icon} size={14} />)}
      <span className="min-w-0 truncate">{title}</span>
      {count != null && count > 0 && <span className="text-xs font-normal text-loki-muted">{countText(count)}</span>}
    </>
  );
  const toggleCls = "flex items-center gap-1 w-full box-border py-1 px-2 border-0 rounded-md bg-transparent text-loki-muted text-xs font-semibold text-left";
  return (
    <section className="m-0 mb-2" aria-label={title}>
      <div className="group/sec flex items-center gap-1 min-h-7 pr-1">
        <h2 className="m-0 min-w-0 flex-1 text-inherit font-normal">
          {onToggle ? (
            <button type="button" className={`${toggleCls} cursor-pointer hover:bg-loki-hover hover:text-loki-fg`} aria-expanded={open} onClick={onToggle}>
              {inner}
            </button>
          ) : (
            <span className={toggleCls}>{inner}</span>
          )}
        </h2>
        {aside && <span className="inline-flex flex-none items-center gap-1 text-xs text-loki-muted">{aside}</span>}
        {actions && <span className="flex flex-none gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/sec:opacity-100">{actions}</span>}
      </div>
      {open && children && <ul className={LIST_CLS}>{children}</ul>}
    </section>
  );
}

export interface TabStatus {
  glyph: ReactNode;
  words: string;
}

export interface Tab<T extends string = string> {
  id: T;
  label: string;
  icon?: IconName;
  count?: number | null;
  status?: TabStatus | null;
}

export function TabRow<T extends string>({
  label,
  tabs,
  current,
  onChange,
  panelId,
}: {
  label: string;
  tabs: ReadonlyArray<Tab<T>>;
  current: T;
  onChange: (id: T) => void;
  panelId?: (id: T) => string;
}) {
  const described = useId();
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation="horizontal"
      value={current}
      onValueChange={(value: unknown) => {
        const next = tabs.find((t) => t.id === value);
        if (next) onChange(next.id);
      }}
      className="contents group/tabs"
    >
      <TabsPrimitive.List
        data-slot="tabs-list"
        aria-label={label}
        activateOnFocus
        className="loki-tabs group/tabs-list inline-flex h-auto w-fit items-center justify-center gap-1 rounded-none bg-transparent p-0 text-muted-foreground"
      >
        {tabs.map((t) => (
          <TabsPrimitive.Tab
            key={t.id}
            data-slot="tabs-trigger"
            value={t.id}
            aria-controls={panelId?.(t.id)}
            title={t.status?.words}
            aria-describedby={t.status ? `${described}-${t.id}` : undefined}
            className="loki-tab relative inline-flex h-full flex-none items-center justify-center gap-2 rounded-none border-0 border-b-2 border-transparent px-2 py-1 text-sm font-semibold whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground data-active:border-loki-fg data-active:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          >
            {t.icon && <Icon name={t.icon} size={14} />}
            {t.label}
            {t.status?.glyph}
            {t.count != null && t.count > 0 && <span className="text-xs font-normal text-loki-muted">{countText(t.count)}</span>}
            {t.status && (
              <span id={`${described}-${t.id}`} hidden>
                {t.status.words}
              </span>
            )}
          </TabsPrimitive.Tab>
        ))}
      </TabsPrimitive.List>
    </TabsPrimitive.Root>
  );
}

export interface PaneHeaderProps<T extends string = string> {
  title: ReactNode;
  lead?: ReactNode;
  aside?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  tabs?: ReadonlyArray<Tab<T>>;
  tab?: T;
  onTab?: (id: T) => void;
  tabsLabel?: string;
  panelId?: (id: T) => string;
  titleId?: string;
  line?: ReactNode;
  trailing?: ReactNode;
}

export function LeadRoom() {
  return <span aria-hidden className="loki-lead-room" />;
}

export function PaneHeader<T extends string>({
  title,
  lead,
  aside,
  subtitle,
  actions,
  tabs,
  tab,
  onTab,
  tabsLabel = "Views",
  panelId,
  titleId,
  line,
  trailing,
}: PaneHeaderProps<T>) {
  const listToggle = useListToggle();
  return (
    <header className="loki-pane-header" data-drag-region="">
      <div className={PANE_LINE_CLS} style={{ gridArea: "line" }}>
        <LeadRoom />
        {listToggle && !listToggle.shown && (
          <IconButton size={32} label="Show List" title={`Show List (${listToggle.shortcut})`} onClick={listToggle.toggle}>
            <PanelLeftOpenIcon size={16} aria-hidden />
          </IconButton>
        )}
        {line ?? (
          <>
            {lead && <span className="inline-flex flex-none text-loki-fg">{lead}</span>}
            <h1 id={titleId} className="m-0 min-w-0 truncate text-base font-bold text-loki-fg">
              {title}
            </h1>
            {aside && <span className="loki-meta min-w-0">{aside}</span>}
            {actions && <span className="ml-auto flex flex-none items-center gap-1">{actions}</span>}
          </>
        )}
      </div>
      {subtitle && (
        <div data-pane-sub="" className="truncate pr-3 pb-2 pl-5 text-xs text-loki-muted" style={{ gridArea: "sub" }}>
          {subtitle}
        </div>
      )}
      {tabs && tab !== undefined && onTab && <TabRow label={tabsLabel} tabs={tabs} current={tab} onChange={onTab} panelId={panelId} />}
      <div className={PANE_TRAILING_CLS} style={{ gridArea: "tools" }}>
        {trailing}
      </div>
    </header>
  );
}

export function EmptyPane({
  icon,
  title,
  dragTop = false,
  children,
  className,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { icon?: IconName; title: ReactNode; dragTop?: boolean }) {
  return (
    <div className={cx("relative grid min-h-0 flex-1 place-items-center box-border px-6 py-8", className)} {...rest}>
      {dragTop && <div data-drag-region="" aria-hidden className="absolute inset-x-0 top-0 h-7" />}
      <div className="mx-auto max-w-md text-center text-loki-muted [&_button]:mt-3 [&_p]:mt-2 [&_p]:mb-0 [&_p]:text-sm [&_p]:leading-relaxed">
        {icon && (
          <div className="mx-auto mb-3 grid size-10 place-items-center rounded-lg border border-loki-border bg-loki-panel text-loki-muted">
            <Icon name={icon} size={20} />
          </div>
        )}
        <Title className="text-base leading-tight font-semibold text-loki-fg">{title}</Title>
        {children}
      </div>
    </div>
  );
}

export { PropertyGrid, PropertyRow } from "./property-grid";
