import type { ReactNode } from "react";
import { cx } from "../components/parts";
import type { ItemProperty } from "./item-view";

export const CARD_TOOLBAR_CLS =
  "loki-card-toolbar relative flex min-h-11 items-center gap-3 border-b border-loki-border bg-loki-bg py-1 pr-3 pl-4 [&>.loki-toolbar-title]:flex-1";

export function ToolbarTitle({
  title,
  breadcrumb,
  facts,
  extra,
  titleAs: Title = "h2",
  onOpen,
  openTitle,
  menu,
}: {
  title: string;
  breadcrumb?: ReactNode;
  facts: readonly ItemProperty[];
  extra?: ReactNode;
  titleAs?: "h1" | "h2";
  onOpen?: () => void;
  openTitle?: string;
  menu?: ReactNode;
}) {
  return (
    <div className="loki-toolbar-title mt-0.5 flex min-w-0 flex-col self-center" style={{ gap: 1 }}>
      <Title className="m-0 flex min-w-0 items-center gap-1 truncate text-sm font-semibold text-loki-fg" title={onOpen ? undefined : title}>
        {breadcrumb && <span className="inline-flex flex-none items-center gap-1 font-normal text-loki-muted">{breadcrumb}</span>}
        {menu ??
          (onOpen ? (
            <button
              type="button"
              className="max-w-full cursor-default truncate border-0 bg-transparent p-0 text-left text-inherit hover:underline"
              title={openTitle ?? title}
              onClick={onOpen}
            >
              {title}
            </button>
          ) : (
            <span className="min-w-0 truncate">{title}</span>
          ))}
      </Title>
      {(facts.length > 0 || extra) && (
        <p className="m-0 truncate text-xs text-loki-muted [&_.loki-chat-links]:ml-2 [&_.loki-chat-links]:inline-flex [&_.loki-chat-links]:align-bottom [&_.loki-chat-strips]:ml-2 [&_.loki-chat-strips]:inline-flex [&_.loki-chat-strips]:flex-nowrap [&_.loki-chat-strips]:align-bottom [&_.loki-chat-strips_.loki-chat-links]:ml-0 [&_.loki-chip]:min-h-0 [&_.loki-chip]:border-0 [&_.loki-chip]:p-0 [&_.loki-chip]:text-xs [&_.loki-chip]:font-normal">
          {facts.map((p, i) => (
            <span key={`${p.key}-${i}`}>
              {i > 0 && " · "}
              {p.tone === "attention" && <span aria-hidden className="mr-1 inline-block size-1.5 rounded-full bg-loki-attention align-middle" />}
              {p.label}
            </span>
          ))}
          {extra}
        </p>
      )}
    </div>
  );
}

export interface ToolbarMove {
  label: string;
  icon?: ReactNode;
  run: () => void;
  title?: string;
  disabled?: boolean;
  prominent?: boolean;
}

export function ToolbarGroup({ label, moves }: { label: string; moves: readonly ToolbarMove[] }) {
  return (
    <span className="inline-flex h-7 items-center gap-0.5" role="group" aria-label={label}>
      {moves.map((m) => (
        <button
          key={m.label}
          type="button"
          data-prominent={m.prominent || undefined}
          className={cx(
            "grid h-7 cursor-default place-items-center rounded-md border-0 p-0 disabled:opacity-35 [&_svg]:size-4 [&_svg]:stroke-[1.75]",
            !m.icon && "w-auto px-2 font-sans text-xs font-semibold text-loki-accent",
            m.prominent ? "bg-loki-affirm text-loki-on-affirm" : "bg-transparent text-loki-muted hover:text-loki-fg [&:hover:not(:disabled)]:bg-loki-hover",
          )}
          style={m.icon ? { width: 28 } : undefined}
          aria-label={m.label}
          title={m.title ?? m.label}
          disabled={m.disabled}
          onClick={m.run}
        >
          {m.icon ?? m.label}
        </button>
      ))}
    </span>
  );
}
