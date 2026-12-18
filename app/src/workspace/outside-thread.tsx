import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { OutsideFacts } from "../../../core/frame-types.ts";
import { ItemMailThread, itemSlackRow } from "../item/outside-rows";
import { Meta } from "../components";
import { scrollWithin } from "../shared/scroll-within";
import { JiraTicket } from "./jira-ticket";
import { OpenOutsideAttachment, type OutsideAttachmentPick } from "./outside-attachment-context";
import { OutsideAttachmentViewer, collectCardAttachments } from "./outside-attachment-viewer";
import { SlackThread } from "./slack-thread";
import type { ThreadState } from "./use-outside-thread";

export function OutsideLines({ facts, touch = false }: { facts: OutsideFacts; touch?: boolean }) {
  const seen = new Map<string, number>();
  return (
    <div className="flex flex-col" style={{ gap: touch ? "var(--phone-space-3)" : 12 }}>
      {facts.lines.map((line) => {
        const count = (seen.get(line) ?? 0) + 1;
        seen.set(line, count);
        return (
          <p
            key={`${line}\u0000${String(count)}`}
            style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: touch ? "var(--phone-text-body)" : "var(--text-sm)" }}
          >
            {line}
          </p>
        );
      })}
    </div>
  );
}

const NO_ADDRESSES: readonly string[] = [];

export function OutsideThread({
  facts,
  state,
  touch = false,
  own = NO_ADDRESSES,
}: {
  facts: OutsideFacts;
  state: ThreadState;
  touch?: boolean;
  own?: readonly string[];
}) {
  const end = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<{ card: string; pick: OutsideAttachmentPick } | null>(null);
  const card = `${facts.account_id}:${facts.thread_id}`;
  const newest = state.kind === "read" ? (state.messages.at(-1)?.id ?? "") : "";
  useEffect(() => {
    const el = end.current;
    if (!newest || !el) return;
    const box = el.closest<HTMLElement>("[data-thread-scroll]");
    if (box) scrollWithin(box, el, "end");
    else el.scrollIntoView({ block: "end" });
  }, [newest]);

  const readMessages = state.kind === "read" ? state.messages : null;
  const readTicket = state.kind === "read" ? (state.ticket ?? null) : null;
  const allAttachments = useMemo(() => (readMessages ? collectCardAttachments(readMessages, readTicket) : []), [readMessages, readTicket]);

  const prepare = state.kind === "read" ? state.prepareAttachment : undefined;
  const openPick = prepare ? (pick: OutsideAttachmentPick) => setOpened({ card, pick }) : null;
  const currentPick = opened?.card === card && prepare ? opened.pick : null;

  return (
    <OpenOutsideAttachment.Provider value={openPick}>
      <OutsideThreadBody facts={facts} state={state} touch={touch} own={own} end={end} />
      {currentPick && prepare && (
        <OutsideAttachmentViewer
          provider={facts.provider}
          pick={currentPick}
          all={allAttachments}
          prepare={prepare}
          onSelect={(next) => setOpened({ card, pick: next })}
          onClose={() => setOpened(null)}
          touch={touch}
        />
      )}
    </OpenOutsideAttachment.Provider>
  );
}

function OutsideThreadBody({
  facts,
  state,
  touch,
  own,
  end,
}: {
  facts: OutsideFacts;
  state: ThreadState;
  touch: boolean;
  own: readonly string[];
  end: RefObject<HTMLDivElement | null>;
}) {
  if (facts.provider === "jira" && state.kind === "read" && state.ticket) {
    return (
      <JiraTicket ticket={state.ticket} touch={touch}>
        <SlackRows facts={facts} state={state} stays touch={touch} />
      </JiraTicket>
    );
  }
  if (state.kind !== "read" || state.messages.length === 0) return <ThreadStandIn facts={facts} state={state} touch={touch} />;
  if (facts.provider === "gmail") {
    return (
      <>
        <ItemMailThread messages={state.messages} own={own} newest={facts.newest_message_id} {...(state.reacting ? { reacting: state.reacting } : {})} />
        <div ref={end} />
      </>
    );
  }
  return (
    <>
      <SlackRows facts={facts} state={state} touch={touch} />
      {touch && <div ref={end} />}
    </>
  );
}

function SlackRows({
  facts,
  state,
  stays = false,
  touch = false,
}: {
  facts: OutsideFacts;
  state: Extract<ThreadState, { kind: "read" }>;
  stays?: boolean;
  touch?: boolean;
}) {
  return (
    <SlackThread
      messages={state.messages}
      newest={facts.newest_message_id}
      window={state.window ?? null}
      controls={state.controls ?? null}
      jira={facts.provider === "jira"}
      stays={stays}
      touch={touch}
      row={itemSlackRow(facts.provider)}
    />
  );
}

function ThreadStandIn({ facts, state, touch }: { facts: OutsideFacts; state: ThreadState; touch: boolean }) {
  const failed = state.kind === "failed" ? state.message : null;
  const said = failed !== null && !!facts.disconnected;
  return (
    <div className="flex flex-col" style={{ gap: touch ? "var(--phone-space-3)" : 12 }}>
      {!said && (
        <Meta wrap negative={failed !== null}>
          {failed !== null ? `Could not read the whole thread: ${failed}` : "Reading the whole thread…"}
        </Meta>
      )}
      <OutsideLines facts={facts} touch={touch} />
    </div>
  );
}
