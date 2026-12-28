import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { PendingApproval } from "../../../core/attention/model.ts";
import { offersAlways } from "../../../core/attention/model.ts";
import { formatInput } from "../../../core/attention/format.ts";
import type { ReplyOutcome } from "../../../core/attention/chat-store.ts";
import type { Runtime } from "../../../core/attention/protocol.ts";
import type { TranscriptRow } from "../../../core/attention/transcript.ts";
import type { ChatFace } from "../../../core/attention/use-attention.ts";
import type { ReplyAttachment, ReplyMention, ReplyPersonChoice, ReplyProposal } from "../../../core/frame-types.ts";
import type { ReplyAction, ReplyDecideOptions } from "../../../core/frames.ts";
import { repliesOf } from "../../../core/harness.ts";
import { addressOf } from "../../../core/mail-header.ts";
import { Button } from "@/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { Input } from "@/ui/input";
import { cn } from "@/lib/utils";
import { fileSize } from "../chat/attachments";
import { MentionMarks, MentionText } from "../workspace/mention-field";
import { useMentions, type MentionSource } from "../workspace/mentions";
import { revealFile, revealLabel, useReplyCard, useSentReplies, type DecideReply, type ReplyCard } from "../workspace/use-reply-card";
import { inDesktop } from "../workspace/env";
import { sentence } from "../components";

export interface ReplySource {
  conversation: (agentId: string, conversationId: string) => Pick<ChatFace, "replyProposals">;
  replies: {
    decide: (rt: Runtime, proposalId: string, action: ReplyAction, opts?: ReplyDecideOptions) => Promise<ReplyOutcome>;
    findPeople?: (rt: Runtime, proposalId: string, query: string) => Promise<{ people: ReplyPersonChoice[]; notice: string | null } | string>;
  };
}

export type FindReplyPeople = (query: string) => Promise<{ people: ReplyPersonChoice[]; notice: string | null } | string>;

export function replyPeopleSource(find: FindReplyPeople, pick: (m: ReplyMention) => void): MentionSource {
  return {
    later: async (query) => {
      const r = await find(query);
      if (typeof r === "string") throw new Error(r);
      return {
        notice: r.notice,
        list: r.people.map((c) => {
          const { detail, ...mention } = c;
          return {
            key: c.id ?? c.address ?? c.display,
            label: c.display,
            sub: c.not_member ? "Not in this conversation" : detail,
            insert: c.display,
            onPick: () => pick(mention),
          };
        }),
      };
    },
  };
}

export function useReplyMentions(
  card: Pick<ReplyCard, "text" | "setText" | "mentions" | "pick">,
  find: FindReplyPeople | null,
  off: boolean,
  ref: RefObject<HTMLTextAreaElement | null>,
) {
  const source = find && !off ? replyPeopleSource(find, card.pick) : null;
  const picker = useMentions({ text: card.text, setText: card.setText, source, ref });
  return {
    list: picker.list,
    marks: <MentionMarks text={card.text} mentions={card.mentions} field={ref} />,
    onKeyDown: picker.onKeyDown,
    onCaret: picker.onCaret,
    field: picker.field,
  };
}

export function mentionNotes(p: Pick<ReplyProposal, "provider" | "to" | "cc" | "place">, mentions: readonly ReplyMention[]): string[] {
  if (p.provider === "gmail") {
    const on = new Set([...p.to, ...p.cc].map(addressOf));
    return mentions.flatMap((m) => (m.address && !on.has(m.address.toLowerCase()) ? [`Adds ${m.display} (${m.address}) to cc.`] : []));
  }
  if (p.provider === "slack") {
    const where = (p.place ?? "this conversation").replace(/^the thread in /, "");
    return mentions.filter((m) => m.not_member).map((m) => `${m.display} is not in ${where} and will not be notified.`);
  }
  return [];
}

export interface ReplyProposalsProps {
  source: Partial<ReplySource>;
  rt: Runtime;
  blocked?: string | null;
  touch?: boolean;
  reveal?: ((path: string) => void) | null;
}

export const REPLY_WORDS: Record<ReplyProposal["provider"], { kicker: string }> = {
  gmail: { kicker: "reply" },
  slack: { kicker: "reply" },
  jira: { kicker: "comment" },
};

export const kickerOf = (p: Pick<ReplyProposal, "provider" | "kind">): string =>
  p.kind === "email" ? "new email" : p.kind === "dm" ? "new DM" : p.kind === "ticket" ? "new ticket" : REPLY_WORDS[p.provider].kicker;

export function sendNote(p: Pick<ReplyProposal, "provider" | "attachments" | "kind">): string {
  if (p.kind === "email") return "Sends a new email from your account with your signature, held 10 seconds so you can undo";
  if (p.kind === "dm") return "Opens the DM and sends from your account, held 10 seconds so you can undo";
  if (p.kind === "ticket") return "Creates the ticket in Jira from your account, held 10 seconds so you can undo";
  switch (p.provider) {
    case "gmail":
      return "Sends from your account with your signature, held 10 seconds so you can undo";
    case "slack":
      return "Sends from your account, held 10 seconds so you can undo";
    case "jira":
      return p.attachments?.length
        ? "Posts on the ticket from your account with its files attached, held 10 seconds so you can undo"
        : "Posts on the ticket from your account, held 10 seconds so you can undo";
  }
}

export const STILL_GOES = "Undo needs your Mac: the reply still goes when its 10 seconds are up.";

export function recipientsText(p: Pick<ReplyProposal, "provider" | "to" | "cc" | "place" | "people_added" | "people_removed">): string {
  switch (p.provider) {
    case "slack":
      return `in ${p.place ?? "that conversation"}`;
    case "jira":
      return p.place?.startsWith("a new ") ? `as ${p.place}` : `on ${p.place ?? "the ticket"}`;
    case "gmail": {
      const added = new Set((p.people_added ?? []).map(addressOf));
      const named = (people: string[]) => people.map((x) => (added.has(addressOf(x)) ? `${x} (added)` : x)).join(", ");
      const gone = (p.people_removed ?? []).map((x) => `${x} (removed)`).join(", ");
      return [p.to.length ? `to ${named(p.to)}` : "", p.cc.length ? `cc ${named(p.cc)}` : "", gone].filter(Boolean).join(" · ") || "to no one";
    }
  }
}

const SUBJECT_MAX = 100;

export function quotedSubject(p: Pick<ReplyProposal, "subject" | "kind">): string {
  const line = p.subject.replace(/\s+/g, " ").trim();
  if (!line) return p.kind === "dm" ? "a new DM" : "a thread";
  return `“${line.length > SUBJECT_MAX ? `${line.slice(0, SUBJECT_MAX - 1)}…` : line}”`;
}

function heardByWords(h: NonNullable<ReplyProposal["heard_by"]>): string {
  const people =
    h.assignee && h.assignee === h.reporter
      ? [`${h.assignee} (assignee and reporter)`]
      : [h.assignee ? `${h.assignee} (assignee)` : "", h.reporter ? `${h.reporter} (reporter)` : ""].filter(Boolean);
  if (h.watchers > 0) people.push(h.watchers === 1 ? "1 watcher" : `${String(h.watchers)} watchers`);
  if (people.length === 0) return "Jira usually tells no one of this comment.";
  const last = people.pop() ?? "";
  return `Jira usually tells ${people.length ? `${people.join(", ")} and ${last}` : last}.`;
}

export function destinationNotes(p: Pick<ReplyProposal, "provider" | "in_flow" | "shared_outside" | "heard_by" | "ticket">): string[] {
  const notes: string[] = [];
  if (p.ticket) {
    const t = p.ticket;
    if (t.parent) notes.push(`Under ${t.parent}.`);
    notes.push(t.assignee ? `Assigned to ${t.assignee.display}.` : "Assigned to no one.");
    if (t.priority) notes.push(`Priority ${t.priority.name}.`);
    if (t.labels.length) notes.push(`Labels ${t.labels.join(", ")}.`);
  }
  if (p.in_flow === false) notes.push(p.provider === "jira" ? "This ticket has no card in Flow." : "This thread has no card in Flow.");
  if (p.shared_outside) notes.push("This conversation is shared with people outside your workspace.");
  if (p.heard_by) {
    notes.push(heardByWords(p.heard_by));
    if (p.heard_by.customer_sees) notes.push("The customer sees this comment.");
  }
  return notes;
}

export const peopleChanged = (p: Pick<ReplyProposal, "people_added" | "people_removed">): boolean =>
  (p.people_added?.length ?? 0) + (p.people_removed?.length ?? 0) > 0;

export const sentText = (p: ReplyProposal): string => `Sent ${recipientsText(p)}`;

export const fileText = (f: Pick<ReplyAttachment, "name" | "size">): string => `${f.name} (${fileSize(f.size)})`;

export function lastReplies(rows: readonly TranscriptRow[] | undefined): string[] | null {
  const last = rows?.at(-1);
  return last?.role === "assistant" ? repliesOf(last.text) : null;
}

export function replyKey(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }, options: readonly string[]): string | null {
  if (e.metaKey || e.ctrlKey || e.altKey || !/^[1-4]$/.test(e.key)) return null;
  return options[Number(e.key) - 1] ?? null;
}

export function replyKeyDown(options: readonly string[], onPick: (text: string) => void) {
  return (e: KeyboardEvent<HTMLElement>) => {
    const option = replyKey(e, options);
    if (!option) return;
    e.preventDefault();
    onPick(option);
  };
}

export type ProposalKind = "approval" | "question" | "reply";

export function ProposalFrame({
  kind,
  label,
  where,
  children,
  className,
}: {
  kind: ProposalKind;
  label?: string;
  where?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      data-proposal={kind}
      aria-label={kind === "approval" ? "Needs your approval" : kind === "question" ? "A question for you" : "A reply waiting for you"}
      className={cn("flex flex-col gap-2 rounded-lg border bg-card p-3 text-sm", kind === "reply" && "border-loki-border bg-loki-panel", className)}
    >
      <header className="flex min-w-0 items-center gap-2 text-xs">
        {kind !== "reply" && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-loki-attention" />}
        <span className={cn("font-semibold", kind === "reply" ? "text-ring" : "text-foreground")}>{label ?? kind}</span>
        {where && <span className="loki-truncate text-muted-foreground">{where}</span>}
      </header>
      {children}
    </section>
  );
}

const inputLine = (input: unknown): string =>
  formatInput(input)
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l && l !== "{" && l !== "[") ?? "";

function destructiveFirstCall(input: unknown): string | null {
  if (!input || typeof input !== "object" || !("first_call" in input)) return null;
  const fc = (input as { first_call?: unknown }).first_call;
  if (!fc || typeof fc !== "object") return null;
  const info = fc as { destructive?: unknown; tool?: unknown };
  if (info.destructive !== true) return null;
  return typeof info.tool === "string" && info.tool.trim() ? info.tool.trim() : "a tool";
}

type ApprovalOption = NonNullable<PendingApproval["options"]>[number];

function optionButtonMeta(
  opt: ApprovalOption,
  destructive: boolean,
): { behavior: "allow" | "deny" | "always"; variant: "ghost" | "secondary" | "destructive" | "default" } {
  if (opt.kind.startsWith("reject")) return { behavior: "deny", variant: "ghost" };
  if (opt.kind === "allow_always") return { behavior: "always", variant: "secondary" };
  return { behavior: "allow", variant: destructive ? "destructive" : "default" };
}

function ApprovalButtons({
  approval,
  onApprove,
  onConfirmAlways,
  hints,
  touch,
  destructiveTool,
}: {
  approval: PendingApproval;
  onApprove: (behavior: "allow" | "deny" | "always", optionId?: string) => void;
  onConfirmAlways: () => void;
  hints?: { approve?: string; deny?: string };
  touch: boolean;
  destructiveTool: string | null;
}) {
  const tip = (word: string, key: string | undefined) => (key ? `${word} (${key})` : word);
  const touchCls = touch ? "min-h-11 rounded-xl px-4" : "rounded-md";
  if (approval.options?.length) {
    return (
      <div className={cn("flex items-center gap-2", touch && "w-full flex-wrap justify-end")}>
        {approval.options.map((opt) => {
          const { behavior, variant } = optionButtonMeta(opt, destructiveTool !== null);
          return (
            <Button
              key={opt.id}
              size="sm"
              variant={variant}
              className={touchCls}
              onClick={() => onApprove(behavior, opt.id)}
              data-action={behavior === "allow" ? "approve" : behavior}
              data-option-id={opt.id}
            >
              {opt.label}
            </Button>
          );
        })}
      </div>
    );
  }
  return (
    <div className={cn("flex items-center gap-2", touch && "w-full flex-wrap justify-end")}>
      <Button size="sm" variant="ghost" className={touchCls} onClick={() => onApprove("deny")} data-action="deny" title={tip("Deny", hints?.deny)}>
        Deny
      </Button>
      {offersAlways(approval) && (
        <Button
          size="sm"
          variant="secondary"
          className={touchCls}
          onClick={onConfirmAlways}
          title="Allow this tool from now on, in every chat (Preferences › Chat takes it back)"
          data-action="always"
        >
          Always Allow…
        </Button>
      )}
      <Button
        size="sm"
        variant={destructiveTool ? "destructive" : "default"}
        className={touchCls}
        onClick={() => onApprove("allow")}
        data-action="approve"
        title={tip("Allow", hints?.approve)}
      >
        Allow
      </Button>
    </div>
  );
}

export function ApprovalProposal({
  approval,
  onApprove,
  hints,
  who,
  touch = false,
}: {
  approval: PendingApproval;
  onApprove: (behavior: "allow" | "deny" | "always", optionId?: string) => void;
  hints?: { approve?: string; deny?: string };
  who?: string;
  touch?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const line = inputLine(approval.input);
  const destructiveTool = destructiveFirstCall(approval.input);
  const buttons = (
    <ApprovalButtons
      approval={approval}
      onApprove={onApprove}
      onConfirmAlways={() => setConfirming(true)}
      hints={hints}
      touch={touch}
      destructiveTool={destructiveTool}
    />
  );
  return (
    <section data-proposal="approval" aria-label={`${who ?? "the agent"} needs your approval`} className="flex flex-col gap-2 px-4 py-3 text-sm">
      <div className={cn("flex min-w-0 items-center gap-3", touch && "flex-wrap")}>
        <span aria-hidden className={cn("size-2 shrink-0 rounded-full", destructiveTool ? "bg-loki-negative" : "bg-loki-attention")} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="font-semibold text-foreground">
            Allow {who ?? "the agent"} to run “{approval.toolName}”?
          </span>
          {destructiveTool && <span className="text-xs font-semibold text-loki-negative">Destructive action: {destructiveTool}</span>}
          {line && (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
              className="loki-truncate cursor-pointer text-left text-xs text-muted-foreground hover:text-foreground"
              title={open ? "Hide the input" : "Show the whole input"}
            >
              {line}
            </button>
          )}
        </div>
        {!touch && buttons}
      </div>
      {touch && buttons}
      {open && <pre className="m-0 max-h-48 overflow-auto rounded-md bg-muted px-3 py-2 text-xs">{formatInput(approval.input)}</pre>}
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Always allow “{approval.toolName}”?</DialogTitle>
            <DialogDescription>Every agent can then run it without asking, in every chat, from now on. Preferences › Chat takes it back.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)} data-action="always-cancel">
              Cancel
            </Button>
            <Button
              onClick={() => {
                setConfirming(false);
                onApprove("always");
              }}
              data-action="always-confirm"
            >
              Always Allow
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

export function QuestionProposal({ children, where, hideHeader = false }: { children: ReactNode; where?: string; hideHeader?: boolean }) {
  return (
    <section
      data-proposal="question"
      aria-label="A question for you"
      className="flex flex-col gap-3 rounded-xl border border-loki-border bg-loki-panel px-4 py-3 text-sm"
    >
      {!hideHeader && (
        <header className="flex min-w-0 items-center gap-2 text-xs text-loki-muted">
          <span className="loki-truncate">{where ?? "Question"}</span>
        </header>
      )}
      {children}
    </section>
  );
}

const stopPointer = (e: { stopPropagation: () => void }) => e.stopPropagation();

export function ReplyProposals({ source, rt, blocked = null, touch = false, reveal = inDesktop ? revealFile : null }: ReplyProposalsProps) {
  const decide = source.replies?.decide;
  const findPeople = source.replies?.findPeople;
  const proposals = source.conversation?.(rt.agent_id, rt.conversation_id).replyProposals ?? NONE;
  const sent = useSentReplies(proposals);
  if (!decide || proposals.length + sent.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-2"
      onPointerDown={touch ? stopPointer : undefined}
      onPointerMove={touch ? stopPointer : undefined}
      onPointerUp={touch ? stopPointer : undefined}
    >
      {proposals.map((p) => (
        <ReplyProposalView
          key={p.id}
          proposal={p}
          touch={touch}
          blocked={blocked}
          reveal={touch ? null : reveal}
          onDecide={(action, opts) => decide(rt, p.id, action, opts)}
          find={findPeople ? (q) => findPeople(rt, p.id, q) : null}
        />
      ))}
      {sent.map((p) => (
        <ProposalFrame
          key={p.id}
          kind="reply"
          label={sentence(kickerOf(p))}
          where={
            <>
              {quotedSubject(p)} · {p.account_label}
            </>
          }
        >
          <p role="status" data-sent className="m-0 text-xs text-muted-foreground">
            {sentText(p)}
          </p>
        </ProposalFrame>
      ))}
    </div>
  );
}

const NONE: ReplyProposal[] = [];

function ReplyFiles({
  files,
  kept,
  attached,
  disabled,
  reveal,
  onToggle,
  touch = false,
}: {
  files: readonly ReplyAttachment[];
  kept: readonly ReplyAttachment[];
  attached: readonly string[];
  disabled: boolean;
  reveal: ((path: string) => void) | null;
  onToggle: (name: string) => void;
  touch?: boolean;
}) {
  if (files.length === 0) return null;
  const btnCls = touch ? "min-h-11" : undefined;
  return (
    <ul aria-label="Files" data-attachments className="m-0 flex list-none flex-col gap-1 p-0 text-xs text-muted-foreground">
      {files.map((f) => {
        const on = kept.includes(f);
        return (
          <li key={f.name} data-file={f.name} className="flex flex-wrap items-center gap-2">
            <span className={cn(!on && "line-through")}>{fileText(f)}</span>
            {attached.includes(f.name) ? (
              <span>Already on the ticket</span>
            ) : (
              <>
                {!on && <span>Taken off</span>}
                {reveal && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className={btnCls}
                    onClick={() => reveal(f.path)}
                    data-action="reveal"
                    aria-label={`${revealLabel()}: ${f.name}`}
                  >
                    {revealLabel()}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className={btnCls}
                  disabled={disabled}
                  onClick={() => onToggle(f.name)}
                  data-action={on ? "remove-file" : "keep-file"}
                  aria-label={on ? `Remove ${f.name}` : `Put Back ${f.name}`}
                >
                  {on ? "Remove" : "Put Back"}
                </Button>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ReplyNotes({ sending, reason, blocked }: { sending: boolean; reason: string | null; blocked: string | null }) {
  return (
    <>
      {sending && (
        <p role="status" className="m-0 text-xs text-muted-foreground">
          Sending…
        </p>
      )}
      {reason && (
        <p role="alert" className="m-0 text-xs text-destructive">
          {reason}
        </p>
      )}
      {blocked && <p className="m-0 text-xs text-muted-foreground">{sending ? STILL_GOES : blocked}</p>}
    </>
  );
}

export function ReplyProposalView({
  proposal: p,
  blocked,
  touch = false,
  reveal = null,
  onDecide,
  find = null,
}: {
  proposal: ReplyProposal;
  blocked: string | null;
  touch?: boolean;
  reveal?: ((path: string) => void) | null;
  onDecide: DecideReply;
  find?: FindReplyPeople | null;
}) {
  const { undoRef, ...card } = useReplyCard(p, onDecide);
  const [editing, setEditing] = useState(false);
  const off = card.busy || card.sending || !!blocked;
  const field = useRef<HTMLTextAreaElement | null>(null);
  const mentions = useReplyMentions(card, find, off, field);
  const keys = (e: KeyboardEvent) => e.stopPropagation();
  const touchCls = touch ? "min-h-11" : undefined;
  return (
    <ProposalFrame
      kind="reply"
      label={sentence(kickerOf(p))}
      where={
        <>
          {quotedSubject(p)} · {p.account_label} · {recipientsText(p)}
        </>
      }
    >
      <div data-reply={p.id} className="flex flex-col gap-2">
        {[...destinationNotes(p), ...mentionNotes(p, card.mentions)].map((note) => (
          <p key={note} className="m-0 text-xs text-muted-foreground" data-destination-note>
            {note}
          </p>
        ))}
        {peopleChanged(p) && (
          <p className="m-0 text-xs" data-people="changed">
            {sentence(recipientsText(p))}
          </p>
        )}
        {editing && p.kind === "ticket" && (
          <Input value={card.title} disabled={off} onChange={(e) => card.setTitle(e.target.value)} onKeyDown={keys} aria-label="Ticket title" />
        )}
        {editing ? (
          <div className="relative">
            {mentions.list}
            <textarea
              data-slot="textarea"
              ref={field}
              value={card.text}
              rows={touch ? 5 : 4}
              disabled={off}
              onChange={(e) => {
                card.setText(e.target.value);
                mentions.onCaret(e.target);
              }}
              onSelect={(e) => mentions.onCaret(e.currentTarget)}
              onBlur={() => mentions.onCaret(null)}
              onKeyDown={(e) => {
                if (!mentions.onKeyDown(e)) keys(e);
              }}
              aria-label="Reply text"
              className="flex field-sizing-content min-h-16 w-full rounded-lg border border-input bg-transparent px-2 py-2 text-sm placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50"
              {...mentions.field}
            />
            {mentions.marks}
          </div>
        ) : (
          <blockquote className="m-0 border-l-2 border-border pl-3 whitespace-pre-wrap">
            <MentionText text={card.text} mentions={card.mentions} />
          </blockquote>
        )}
        <ReplyFiles
          files={p.attachments ?? []}
          kept={card.kept}
          attached={p.attached ?? []}
          disabled={off}
          reveal={reveal}
          onToggle={card.toggleFile}
          touch={touch}
        />
        <ReplyNotes sending={card.sending} reason={card.reason} blocked={blocked} />
        <div className="flex flex-wrap items-center gap-2">
          {card.sending ? (
            <Button ref={undoRef} size="sm" variant="outline" className={touchCls} disabled={card.busy || !!blocked} onClick={card.undo} data-action="undo">
              Undo
            </Button>
          ) : (
            <>
              <Button
                size="sm"
                className={touchCls}
                disabled={off || !(p.kind === "ticket" ? card.title : card.text).trim()}
                onClick={card.send}
                data-action="approve"
              >
                Send
              </Button>
              {!editing && (
                <Button size="sm" variant="outline" className={touchCls} disabled={off} onClick={() => setEditing(true)} data-action="edit">
                  Edit
                </Button>
              )}
              <Button size="sm" variant="ghost" className={touchCls} disabled={off} onClick={card.reject} data-action="reject">
                Reject
              </Button>
              <span className="text-xs text-muted-foreground">{sendNote(p)}</span>
            </>
          )}
        </div>
      </div>
    </ProposalFrame>
  );
}

export function QuickReplyChips({ options, onPick, touch = false }: { options: readonly string[]; onPick: (text: string) => void; touch?: boolean }) {
  return (
    <div
      role="group"
      aria-label="Quick replies"
      className="w-full overflow-x-auto overflow-y-hidden no-scrollbar whitespace-nowrap py-1"
      onKeyDown={touch ? undefined : replyKeyDown(options, onPick)}
    >
      <div className="flex w-max flex-nowrap items-center gap-2">
        {options.map((option, i) => (
          <Button
            key={option}
            type="button"
            size="sm"
            variant="outline"
            title={touch ? `Send “${option}”` : `Send “${option}” (${i + 1})`}
            onClick={() => onPick(option)}
            className={cn("cursor-pointer px-3", touch ? "min-h-11 rounded-xl" : "rounded-md")}
          >
            {option}
          </Button>
        ))}
      </div>
    </div>
  );
}
