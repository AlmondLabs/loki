import { Collapsible } from "@base-ui/react/collapsible";
import { BrainIcon, ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { Streamdown } from "streamdown";
import type { TranscriptRow } from "../../../core/attention/transcript.ts";

export function thoughtOf(rows: readonly TranscriptRow[]): { text: string; seconds: number | undefined } | null {
  const thought = rows.filter((r) => r.thought);
  if (!thought.length) return null;
  const timed = thought.every((r) => r.thought_ms !== undefined);
  const ms = thought.reduce((n, r) => n + (r.thought_ms ?? 0), 0);
  return { text: thought.map((r) => r.thought).join("\n\n"), seconds: timed ? Math.max(1, Math.round(ms / 1000)) : undefined };
}

export const thoughtWords = (seconds: number | undefined): string =>
  seconds === undefined ? "Thought" : `Thought for ${seconds} ${seconds === 1 ? "second" : "seconds"}`;

export function Thought({ rows }: { rows: readonly TranscriptRow[] }) {
  const [open, setOpen] = useState(false);
  const t = thoughtOf(rows);
  if (!t) return null;
  return (
    <Collapsible.Root data-thought open={open} onOpenChange={setOpen} className="not-prose mb-2">
      <Collapsible.Trigger className="flex w-full items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
        <BrainIcon className="size-4" />
        <span>{thoughtWords(t.seconds)}</span>
        <ChevronDownIcon className={`size-4 transition-transform ${open ? "rotate-180" : "rotate-0"}`} />
      </Collapsible.Trigger>
      <Collapsible.Panel className="mt-2 text-xs text-muted-foreground outline-hidden">
        <Streamdown className="size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">{t.text}</Streamdown>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
