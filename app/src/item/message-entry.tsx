import { memo, useContext, useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CheckIcon, CopyIcon, FileIcon } from "lucide-react";
import { Streamdown } from "streamdown";
import type { FileRef, TranscriptRow } from "../../../core/attention/transcript.ts";
import type { SlackReaction } from "../../../core/frame-types.ts";
import { Button } from "@/ui/button";
import { cn } from "@/lib/utils";
import { chatImageUrl, inDesktop } from "../workspace/env";
import { revealItemInDir } from "../shell/desktop";
import { clockLabel } from "../shared/thread";
import { fileSize } from "../chat/attachments";
import { OpenDocument } from "../chat/document-context";
import { lokiUrlTransform, MARKDOWN_COMPONENTS, STREAMDOWN_REHYPE_PLUGINS } from "../chat/markdown-image";
import { MessageHold, shownText } from "../chat/transcript";
import { ContentParts } from "./content-parts";
import type { ItemEntry, ItemSource } from "./item-view";
import { emojiTitle, Reactions } from "./reactions";

const HOLD_MS = 500;
const HOLD_SLOP = 8;

function useMessageHold(row: TranscriptRow) {
  const onHold = useContext(MessageHold);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const from = useRef({ x: 0, y: 0 });
  if (!onHold || !row.text) return {};
  const end = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  return {
    "data-hold": "",
    onPointerDown: (e: PointerEvent) => {
      if (e.pointerType === "mouse" || (e.target as Element).closest("button, a, summary, input, textarea")) return;
      end();
      from.current = { x: e.clientX, y: e.clientY };
      timer.current = setTimeout(() => {
        timer.current = null;
        onHold(row);
      }, HOLD_MS);
    },
    onPointerMove: (e: PointerEvent) => {
      if (timer.current && Math.hypot(e.clientX - from.current.x, e.clientY - from.current.y) > HOLD_SLOP) end();
    },
    onPointerUp: end,
    onPointerCancel: end,
    onPointerLeave: end,
    // Outside (Android): a long press arrives as a context menu, as a right-click does; it opens the message's actions.
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      end();
      onHold(row);
    },
  };
}

const REMARK_PLUGINS = [remarkGfm];

export function MessageEntry({
  entry: m,
  source,
  when,
  detail = null,
  line = null,
  onReact,
  first = true,
  undoable = true,
  children,
}: {
  entry: Extract<ItemEntry, { kind: "message" }>;
  source: ItemSource;
  when?: string | null;
  detail?: string | null;
  line?: string | null;
  onReact?: (r: SlackReaction) => void;
  first?: boolean;
  undoable?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      data-row="person"
      data-mentions={m.mentions_you || undefined}
      className={cn(ENTRY_GRID, m.in_thread && "pl-6", m.mentions_you && "border-l-2 border-loki-attention pl-2")}
    >
      {first ? <Face who={m.who} src={m.avatar} /> : <span aria-hidden />}
      <div className="flex min-w-0 flex-col gap-1">
        {first && (
          <div className="flex min-w-0 flex-col">
            <EntryHead who={m.who} detail={detail} when={when === undefined ? clockLabel(m.at) : when} at={m.at} />
            {line && <EntryLine text={line} />}
          </div>
        )}
        <ContentParts parts={m.parts} source={source} title={`${m.who}'s message`} />
        <Reactions reactions={m.reactions} onToggle={onReact} title={source === "gmail" ? emojiTitle : undefined} undoable={undoable} />
        {children}
      </div>
    </div>
  );
}

export function FoldedEntry({
  who,
  avatar = null,
  when,
  at,
  line,
  onOpen,
  children,
}: {
  who: string;
  avatar?: string | null;
  when: string | null;
  at: string;
  line: string;
  onOpen: () => void;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      data-row="folded"
      aria-expanded={false}
      onClick={onOpen}
      className={cn(ENTRY_GRID, "w-full cursor-pointer rounded-md px-2 py-1 text-left hover:bg-muted")}
    >
      <Face who={who} src={avatar} />
      <span className="flex min-w-0 flex-col">
        <EntryHead who={who} when={when} at={at} />
        <span className="flex min-w-0 items-baseline gap-2">
          <EntryLine text={line} />
          {children}
        </span>
      </span>
    </button>
  );
}

const ENTRY_GRID = "grid grid-cols-[2rem_minmax(0,1fr)] gap-x-2";

function EntryHead({ who, detail = null, when, at }: { who: string; detail?: string | null; when: string | null; at: string }) {
  const t = at ? new Date(at) : null;
  const full = t && !Number.isNaN(t.getTime()) ? t.toLocaleString() : undefined;
  return (
    <span className="flex min-w-0 items-baseline gap-2 text-xs text-muted-foreground">
      <span className="loki-truncate text-sm font-semibold text-foreground">{who}</span>
      {detail && <span className="loki-truncate flex-1 basis-0">{detail}</span>}
      {when && (
        <time dateTime={at} title={full} className="ml-auto shrink-0">
          {when}
        </time>
      )}
    </span>
  );
}

function EntryLine({ text }: { text: string }) {
  return (
    <span title={text} className="loki-truncate block flex-1 text-xs text-muted-foreground">
      {text}
    </span>
  );
}

function Face({ who, src }: { who: string; src: string | null }) {
  if (src) return <img src={src} alt="" className="size-8 rounded-md object-cover" />;
  return (
    <span aria-hidden className="grid size-8 place-items-center rounded-md border border-border bg-accent text-xs font-semibold text-muted-foreground">
      {who.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

const AssistantMarkdown = memo(
  ({ text, animating }: { text: string; animating: boolean }) => (
    <Streamdown
      className="loki-md size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
      isAnimating={animating}
      animated
      rehypePlugins={STREAMDOWN_REHYPE_PLUGINS}
      components={MARKDOWN_COMPONENTS}
    >
      {text}
    </Streamdown>
  ),
  (prev, next) => prev.text === next.text && prev.animating === next.animating,
);

export const ChatMessage = memo(function ChatMessage({
  row: m,
  last,
  streaming,
  arrived,
  onCancelQueued,
  messageKey,
}: {
  row: TranscriptRow;
  last: boolean;
  streaming: boolean;
  arrived: boolean;
  onCancelQueued?: (row: TranscriptRow) => void;
  messageKey?: string;
}) {
  const time = clockLabel(m.at);
  const text = shownText(m);
  const writing = last && streaming;
  const copyable = !!text && !writing;
  const hold = useMessageHold(m);
  if (m.role === "user")
    return (
      <div
        data-row="user"
        data-queued={m.queued ? "true" : undefined}
        data-arrived={arrived || undefined}
        className="group/row is-user group flex w-full flex-col gap-1"
        {...hold}
      >
        <div
          title={time ?? undefined}
          className={cn(
            "flex w-full min-w-0 flex-col gap-2 overflow-hidden rounded-lg border border-loki-border bg-loki-panel px-4 py-3 text-sm text-foreground",
            m.queued && "border-dashed border-loki-accent",
          )}
        >
          <div className="flex items-center justify-between gap-2 text-xs text-loki-muted">
            <span className="inline-flex items-center gap-2">
              <span aria-hidden className="grid size-4 flex-none place-items-center rounded-sm bg-loki-fg text-xs leading-none font-bold text-loki-bg">
                Y
              </span>
              <span className="font-semibold text-loki-fg">You</span>
            </span>
            <span className="inline-flex items-center gap-2">
              {time && <span>{time}</span>}
              {copyable && <CopyAsMarkdown text={text} />}
            </span>
          </div>
          <UserContent row={m} />
        </div>
        {m.queued && (
          <div className="flex items-center justify-end gap-1 text-xs text-muted-foreground">
            <Button variant="link" size="xs" onClick={() => onCancelQueued?.(m)} disabled={!onCancelQueued} className="h-auto px-0">
              Queued · sends when this turn ends{onCancelQueued ? " · Take Back" : ""}
            </Button>
          </div>
        )}
      </div>
    );
  return (
    <div
      data-row={m.role}
      data-arrived={arrived || undefined}
      className="group/row is-assistant group relative flex w-full max-w-full flex-col gap-2"
      {...hold}
    >
      <div
        className="flex w-fit max-w-full min-w-0 flex-col gap-2 overflow-hidden text-sm text-foreground"
        data-annotate-key={!writing && text && messageKey ? messageKey : undefined}
      >
        <AssistantMarkdown text={text} animating={writing} />
      </div>
      {copyable && (
        <div title={time ?? undefined} className="absolute top-0 left-full ml-1 flex items-center gap-1">
          <CopyAsMarkdown text={text} />
        </div>
      )}
    </div>
  );
});

function CopyAsMarkdown({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {}
  };
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={copied ? "Copied" : "Copy as Markdown"}
      title={copied ? "Copied" : "Copy as Markdown"}
      onClick={() => void copy()}
      className="text-muted-foreground opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 data-[copied=true]:opacity-100"
      data-copied={copied ? "true" : undefined}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  );
}

const UserMarkdown = memo(function UserMarkdown({ text }: { text: string }) {
  return (
    <div className="loki-md">
      <Markdown remarkPlugins={REMARK_PLUGINS} urlTransform={lokiUrlTransform} components={MARKDOWN_COMPONENTS}>
        {text}
      </Markdown>
    </div>
  );
});

function UserContent({ row: m }: { row: TranscriptRow }) {
  return (
    <div className="flex flex-col gap-2">
      {m.images && m.images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {m.images.map((src, k) => (
            <img key={k} src={chatImageUrl(src)} alt="" className="block max-h-40 max-w-56 rounded-sm border border-border" />
          ))}
        </div>
      )}
      {m.files && m.files.length > 0 && (
        <div
          data-slot="attachment-group"
          className="flex min-w-0 scroll-fade-x snap-x snap-mandatory scroll-px-1 scrollbar-none gap-3 overflow-x-auto overscroll-x-contain py-1"
        >
          {m.files.map((f) => (
            <FileAttachment key={f.path} file={f} />
          ))}
        </div>
      )}
      {m.text && <UserMarkdown text={m.text} />}
    </div>
  );
}

function FileAttachment({ file }: { file: FileRef }) {
  const openDocument = useContext(OpenDocument);
  const openOrReveal = () => {
    if (openDocument) openDocument({ path: file.path, label: file.name });
    else void revealItemInDir(file.path).catch((err: unknown) => console.warn("loki: reveal file", err));
  };
  return (
    <div
      data-slot="attachment"
      data-size="sm"
      data-orientation="horizontal"
      title={file.path}
      className="group/attachment relative flex w-fit max-w-full min-w-40 flex-none shrink-0 snap-start items-center gap-2 rounded-xl border bg-card px-2 py-1 text-xs text-card-foreground focus-within:ring-1 focus-within:ring-ring/50 has-[>a,>button]:hover:bg-muted/50"
    >
      <div
        data-slot="attachment-media"
        className="relative flex aspect-square w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-foreground [&_svg]:size-4"
      >
        <FileIcon />
      </div>
      <div data-slot="attachment-content" className="max-w-full min-w-0 flex-1 leading-tight">
        <span data-slot="attachment-title" className="block max-w-full min-w-0 truncate font-semibold">
          {file.name}
        </span>
        {file.size !== undefined && (
          <span data-slot="attachment-description" className="mt-0.5 block max-w-full min-w-0 truncate text-xs text-muted-foreground">
            {fileSize(file.size)}
          </span>
        )}
      </div>
      {(openDocument !== null || inDesktop) && (
        <button
          type="button"
          className="absolute inset-0 z-10 cursor-pointer"
          aria-label={openDocument ? `Open ${file.name}` : `Show ${file.name} in its folder`}
          onClick={openOrReveal}
        />
      )}
    </div>
  );
}
