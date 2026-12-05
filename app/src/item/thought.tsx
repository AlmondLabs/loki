import { Collapsible } from "@base-ui/react/collapsible";
import { BrainIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { LokiMarkdown } from "../chat/markdown";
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
      <Collapsible.Trigger className="flex w-fit items-center gap-2 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-loki-hover hover:text-foreground">
        <ChevronRightIcon className={`size-3.5 transition-transform ${open ? "rotate-90" : "rotate-0"}`} />
        <BrainIcon className="size-3.5" />
        <span>{thoughtWords(t.seconds)}</span>
      </Collapsible.Trigger>
      <Collapsible.Panel className="mt-1 ml-2 border-l border-loki-border pl-4 text-xs text-muted-foreground outline-hidden">
        <LokiMarkdown mode="streaming" className="size-full">
          {t.text}
        </LokiMarkdown>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
