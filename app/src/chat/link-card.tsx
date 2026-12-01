import { useState } from "react";
import { LINK_DURATIONS, durationWords, linkAnswers, type LinkAsk, type LinkDirection, type LinkDuration } from "../../../core/chat-links.ts";
import { Button, Chip, Dot, sentence } from "../components";

const nameOf = (end: { title: string | null }) => end.title || "an untitled chat";

export function LinkCard(props: { requestId: string; ask: LinkAsk; onAnswer: (answers: Record<string, string>) => void; touch?: boolean }) {
  return <LinkCardFor key={props.requestId} {...props} />;
}

function LinkCardFor({ ask, onAnswer }: { ask: LinkAsk; onAnswer: (answers: Record<string, string>) => void }) {
  const [direction, setDirection] = useState<LinkDirection>("one_way");
  const [picked, setDuration] = useState<LinkDuration | null>(null);
  const duration = picked ?? ask.duration;
  const answer = (allow: boolean) => onAnswer(linkAnswers({ allow, direction, duration }));
  const to = `${nameOf(ask.to)}${ask.to.agent_name ? ` (${ask.to.agent_name}${ask.to.mac ? ` on ${ask.to.mac}` : ""})` : ""}`;
  const pick = <T extends string>(label: string, value: T, current: T, set: (v: T) => void, words: string) => (
    <Chip key={value} role="radio" aria-checked={value === current} active={value === current} onClick={() => set(value)} aria-label={`${label}: ${words}`}>
      <Dot size={8} color={value === current ? "var(--loki-accent)" : "var(--loki-muted)"} ring={value !== current} aria-hidden />
      {sentence(words)}
    </Chip>
  );
  return (
    <div
      data-link
      className="grid flex-none gap-2 overflow-y-auto border-t border-loki-accent bg-loki-brass-soft px-5 py-2 in-[.loki-phone]:mx-3 in-[.loki-phone]:mt-2 in-[.loki-phone]:p-3 in-[.loki-phone]:border in-[.loki-phone]:border-loki-border in-[.loki-phone]:rounded-xl in-[.loki-phone]:bg-loki-panel"
      style={{ maxHeight: "38%" }}
    >
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="loki-label text-loki-accent in-[.loki-phone]:text-loki-fg">Wants to message another chat</span>
        <span className="font-sans text-sm font-semibold text-loki-fg in-[.loki-phone]:font-bold">{to}</span>
      </div>
      <pre
        className="m-0 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-loki-border bg-loki-well p-3 text-xs text-loki-fg in-[.loki-phone]:max-h-[15vh]"
        style={{ maxHeight: 140 }}
      >
        {ask.text}
      </pre>
      <div className="grid gap-2">
        <div role="radiogroup" aria-label="Direction" className="flex flex-wrap items-center gap-2">
          <span className="loki-label">Direction</span>
          {pick("direction", "one_way", direction, setDirection, "one way")}
          {pick("direction", "both_ways", direction, setDirection, "both ways")}
        </div>
        <div role="radiogroup" aria-label="For" className="flex flex-wrap items-center gap-2">
          <span className="loki-label">For</span>
          {LINK_DURATIONS.map((d) => pick("for", d, duration, setDuration, durationWords(d)))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex-1" />
        <Button size="sm" onClick={() => answer(false)}>
          Deny
        </Button>
        <Button size="sm" tone="positive" className="in-[.loki-phone]:min-h-11 in-[.loki-phone]:px-4" onClick={() => answer(true)}>
          Allow
        </Button>
      </div>
    </div>
  );
}
