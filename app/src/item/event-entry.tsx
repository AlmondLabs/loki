import { useContext, useState, type ComponentProps, type ReactNode } from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import { BookmarkIcon, ChevronRightIcon, CircleDotIcon, CornerUpLeftIcon, RefreshCwIcon } from "lucide-react";
import type { TranscriptRow } from "../../../core/attention/transcript.ts";
import { COMPACTED_TEXT } from "../../../core/attention/thread.ts";
import { Button } from "@/ui/button";
import { cn } from "@/lib/utils";
import { clockLabel } from "../shared/thread";
import { EventDetail } from "./work";
import { Marker, MarkerContent, MarkerIcon, SubagentEventRow, kindedEvent, OpenChat, SUGGESTED, suggestedSource } from "../chat/transcript";

export function TraceLine({ status, className, children }: { status?: "running" | "error" | "pending"; className?: string; children: ReactNode }) {
  return (
    <span
      data-slot="trace-line"
      data-status={status}
      className={cn(
        "flex w-fit max-w-full min-w-0 items-center gap-2 text-sm text-muted-foreground in-[a,button]:cursor-pointer in-[a:hover,button:hover]:text-foreground data-[status=running]:*:data-[slot=trace-title]:shimmer",
        className,
      )}
    >
      {children}
    </span>
  );
}

export function TraceTitle({ children }: { children: ReactNode }) {
  return (
    <span data-slot="trace-title" className="min-w-0 truncate motion-reduce:shimmer-none">
      {children}
    </span>
  );
}

export function Trace({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="trace"
      className={cn(
        "flex w-full min-w-0 flex-col gap-2 *:has-[>[data-slot=trace-line]]:flex *:has-[>[data-slot=trace-line]]:w-fit *:has-[>[data-slot=trace-line]]:max-w-full *:has-[>[data-slot=trace-line]]:min-w-0 *:has-[>[data-slot=trace-line]]:rounded-md *:has-[>[data-slot=trace-line]]:text-left",
        className,
      )}
      {...props}
    />
  );
}

export function DayMarker({ label }: { label: string }) {
  return (
    <Marker variant="default" role="separator" aria-label={label} data-day-marker="" className="justify-center py-1 text-xs font-normal text-loki-muted">
      <MarkerContent>{label}</MarkerContent>
    </Marker>
  );
}

export function NewMarker({ day }: { day: string | null }) {
  return (
    <Marker
      variant="separator"
      role="separator"
      aria-label={day ? `New since you last looked, ${day}` : "New since you last looked"}
      className="text-xs font-semibold text-loki-accent before:bg-loki-border after:bg-loki-border"
    >
      <MarkerContent className="rounded-md bg-loki-accent-soft px-2 py-0.5 text-xs font-semibold text-loki-accent">
        {day ? `${day} · New` : "New"}
      </MarkerContent>
    </Marker>
  );
}

export function ChangeEntry({ who, text, at }: { who: string | null; text: string; at: string }) {
  const time = clockLabel(at);
  return (
    <Marker data-row="event">
      <MarkerIcon>
        <CircleDotIcon />
      </MarkerIcon>
      <MarkerContent>
        {who && <span className="font-semibold text-foreground">{who} </span>}
        {text}
        {time && <time dateTime={at}> · {time}</time>}
      </MarkerContent>
    </Marker>
  );
}

export function EventEntry({ row: m, arrived }: { row: TranscriptRow; arrived: boolean }) {
  const openChat = useContext(OpenChat);
  const [open, setOpen] = useState(false);
  const kinded = kindedEvent(m, arrived || undefined);
  if (kinded) return kinded;
  if (m.subagent_chat) return <SubagentEventRow row={m} arrived={arrived || undefined} />;
  if (m.text === SUGGESTED) {
    const from = suggestedSource(m);
    const go = openChat && from ? () => openChat(from.agent_id, from.conversation_id) : undefined;
    return (
      <Marker
        data-row="event"
        data-arrived={arrived || undefined}
        render={go ? <button type="button" onClick={go} title="Open the chat it came from" /> : undefined}
      >
        <MarkerIcon>
          <CornerUpLeftIcon />
        </MarkerIcon>
        <MarkerContent>
          {SUGGESTED}
          {m.summary && <span className="text-muted-foreground"> · {m.summary}</span>}
        </MarkerContent>
      </Marker>
    );
  }
  const title = (
    <>
      {m.text}
      {m.summary && <span className="text-muted-foreground"> · {m.summary}</span>}
    </>
  );
  if (m.text === COMPACTED_TEXT)
    return (
      <div data-row="event" data-checkpoint data-arrived={arrived || undefined} className="flex flex-col gap-2">
        <div className="flex items-center gap-1 overflow-hidden text-xs text-muted-foreground">
          <BookmarkIcon className="size-4 shrink-0" />
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="text-muted-foreground"
            disabled={!m.detail && m.row === undefined}
          >
            {m.text}
          </Button>
          <span role="separator" className="h-px flex-1 bg-border" />
        </div>
        {open && <EventDetail row={m} />}
      </div>
    );
  if (!m.detail && m.row === undefined)
    return (
      <Marker data-row="event" data-arrived={arrived || undefined}>
        <MarkerIcon>
          <RefreshCwIcon />
        </MarkerIcon>
        <MarkerContent>{title}</MarkerContent>
      </Marker>
    );
  return (
    <Trace data-row="event" data-arrived={arrived || undefined}>
      <Collapsible.Root open={open} onOpenChange={setOpen} className="flex w-full min-w-0 flex-col">
        <Collapsible.Trigger className="group/trace-collapsible-trigger flex w-fit max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-md text-left text-muted-foreground hover:text-foreground">
          <TraceLine>
            <TraceTitle>{title}</TraceTitle>
          </TraceLine>
          <span
            aria-hidden
            className="-ml-1 flex size-4 shrink-0 items-center justify-center transition-transform group-aria-expanded/trace-collapsible-trigger:rotate-90"
          >
            <ChevronRightIcon className="size-4" />
          </span>
        </Collapsible.Trigger>
        <Collapsible.Panel className="min-w-0 overflow-hidden">
          <div className="mt-2 mb-1 ml-2 min-w-0 border-l pr-1 pl-4 leading-relaxed wrap-break-word text-muted-foreground">
            {open && <EventDetail row={m} />}
          </div>
        </Collapsible.Panel>
      </Collapsible.Root>
    </Trace>
  );
}
