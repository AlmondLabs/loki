import { createContext, useContext, useId, useState, type ReactNode } from "react";
import type { TranscriptRow } from "../../../core/attention/transcript.ts";
import { commandFailed, commandRunning } from "../../../core/attention/thread.ts";
import { withoutReplies } from "../../../core/harness.ts";
import { Button } from "../components";
import { Icon, type IconName } from "../shared/icons";
import { threadId } from "./transcript-window";
import { EventDetail } from "../item/work";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cn } from "@/lib/utils";
import { BotIcon, LoaderCircleIcon } from "lucide-react";

const MARKER_CLS =
  "group/marker relative flex min-h-4 w-full items-center gap-2 text-left text-sm text-muted-foreground [&_svg:not([class*='size-'])]:size-4 [a]:underline [a]:underline-offset-3 [a]:hover:text-foreground";

export function Marker({ className, variant = "default", render, ...props }: useRender.ComponentProps<"div"> & { variant?: "default" | "separator" }) {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        className: cn(
          MARKER_CLS,
          variant === "separator" &&
            "before:mr-1 before:h-px before:min-w-0 before:flex-1 before:bg-border after:ml-1 after:h-px after:min-w-0 after:flex-1 after:bg-border",
          className,
        ),
      },
      props,
    ),
    render,
    state: { slot: "marker", variant },
  });
}

export function MarkerIcon({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="marker-icon" aria-hidden="true" className={cn("size-4 shrink-0 [&_svg:not([class*='size-'])]:size-4", className)} {...props} />;
}

export function MarkerContent({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="marker-content"
      className={cn(
        "min-w-0 wrap-break-word group-data-[variant=separator]/marker:shrink group-data-[variant=separator]/marker:text-center *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export type { TranscriptRow };

export interface Person {
  name: string;
  face?: string | null;
  avatar?: string | null;
}

export interface MessageLayout {
  people?: { user: Person; assistant: Person };
  dividerAt?: number | null;
  dividerDay?: string | null;
}

export const MessageHold = createContext<((row: TranscriptRow) => void) | null>(null);
export const OpenChat = createContext<((agentId: string, conversationId: string) => void) | null>(null);
export const OpenWorker = createContext<((subagentChat: string) => void) | null>(null);
export const SUGGESTED = "suggested in another chat";

export function suggestedSource(m: TranscriptRow): { agent_id: string; conversation_id: string } | null {
  const link = m.link;
  return link?.agent_id && link.conversation_id ? link : null;
}

export function SubagentEventRow({ row: m, arrived }: { row: TranscriptRow; arrived?: true }) {
  const open = useContext(OpenWorker);
  const subagentChat = m.subagent_chat;
  const go = open && subagentChat ? () => open(subagentChat) : undefined;
  return (
    <Marker data-row="event" data-arrived={arrived} render={go ? <button type="button" onClick={go} title="Open in Workers" /> : undefined}>
      <MarkerIcon>
        <BotIcon />
      </MarkerIcon>
      <MarkerContent className="truncate">
        {m.text}
        {m.summary && <span className="text-foreground"> · {m.summary}</span>}
      </MarkerContent>
    </Marker>
  );
}

const opens = (m: TranscriptRow): boolean => !!m.detail || m.row !== undefined;

export function DisclosureLine({ row: m, icon, arrived, more }: { row: TranscriptRow; icon: IconName; arrived?: true; more?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const words = (
    <>
      <MarkerIcon>
        <Icon name={icon} size={16} />
      </MarkerIcon>
      <MarkerContent className="truncate">
        {m.text}
        {m.summary && <span className="text-foreground"> · {m.summary}</span>}
      </MarkerContent>
    </>
  );
  if (!opens(m) && !more)
    return (
      <Marker data-row="event" data-arrived={arrived}>
        {words}
      </Marker>
    );
  return (
    <div data-row="event" data-arrived={arrived} className="flex flex-col gap-2">
      <Marker render={<button type="button" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)} />}>{words}</Marker>
      {open && (
        <div id={panel} className="flex flex-col items-start gap-2 pl-6">
          {opens(m) && <EventDetail row={m} />}
          {more}
        </div>
      )}
    </div>
  );
}

export function ChatMessageLine({ row: m, arrived }: { row: TranscriptRow; arrived?: true }) {
  const open = useContext(OpenChat);
  const from = m.link;
  const go = open && from ? () => open(from.agent_id, from.conversation_id) : null;
  return (
    <DisclosureLine
      row={m}
      icon="desk"
      arrived={arrived}
      more={
        go && (
          <Button size="sm" onClick={go}>
            Open Chat
          </Button>
        )
      }
    />
  );
}

export function MovedLine({ row: m }: { row: TranscriptRow }) {
  if (m.event === "switched") {
    const label = m.summary ? `${m.text}. ${m.summary}` : m.text;
    return (
      <div data-row="event" className="flex flex-col items-center gap-1">
        <Marker variant="separator" role="separator" aria-label={label} className="text-xs">
          <MarkerContent>{m.text}</MarkerContent>
        </Marker>
        {m.summary && <p className="m-0 max-w-full text-center text-xs wrap-break-word text-muted-foreground">{m.summary}</p>}
      </div>
    );
  }
  const words = m.summary ? `${m.text} · ${m.summary}` : m.text;
  return (
    <Marker variant="separator" role="separator" aria-label={words} data-row="event" className="text-xs">
      <MarkerContent>{words}</MarkerContent>
    </Marker>
  );
}

export function CommandRow({ row: m, arrived }: { row: TranscriptRow; arrived?: true }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const running = commandRunning(m);
  const failed = commandFailed(m);
  return (
    <div
      data-row="command"
      data-arrived={arrived}
      className="flex w-full flex-col items-start gap-1 rounded-lg border border-loki-border bg-loki-panel px-3 py-2"
    >
      <code className="loki-mono text-xs text-foreground">{m.text}</code>
      <div className={`flex items-center gap-2 text-xs ${failed ? "text-loki-negative" : "text-muted-foreground"}`}>
        {running && <LoaderCircleIcon aria-hidden className="size-3 animate-spin motion-reduce:animate-none" />}
        <span>{m.summary}</span>
        {opens(m) && (
          <Button bare size="sm" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
            {open ? "Hide Output" : "Show Output"}
          </Button>
        )}
      </div>
      {open && (
        <div id={panel} className="self-stretch">
          <EventDetail row={m} />
        </div>
      )}
    </div>
  );
}

export function kindedEvent(m: TranscriptRow, arrived?: true): ReactNode {
  switch (m.event) {
    case "subagent":
      return <SubagentEventRow row={m} arrived={arrived} />;
    case "command":
      return <CommandRow row={m} arrived={arrived} />;
    case "chat_message":
      return <ChatMessageLine row={m} arrived={arrived} />;
    case "moved":
    case "switched":
      return <MovedLine row={m} />;
    case undefined:
      return null;
  }
}

export function useArrivedFrom(rows: TranscriptRow[] | undefined): number {
  const id = rows ? threadId(rows) : null;
  const [opened, setOpened] = useState<{ id: string | null; count: number }>({ id, count: rows?.length ?? Infinity });
  if (opened.id !== id) setOpened({ id, count: rows?.length ?? Infinity });
  return opened.id === id ? opened.count : Infinity;
}

export function shownText(m: TranscriptRow): string {
  return m.role === "assistant" ? withoutReplies(m.text) : m.text;
}
