import { useState, type ChangeEvent, type KeyboardEvent, type ReactNode, type SyntheticEvent } from "react";
import { SendIcon } from "lucide-react";
import { Button } from "@/ui/button";
import { cn } from "@/lib/utils";
import { sentence } from "../components";

export interface ReplyField {
  ref: (el: HTMLTextAreaElement | null) => void;
  value: string;
  disabled: boolean;
  placeholder: string;
  "aria-label": string;
  onChange: (e: ChangeEvent<HTMLTextAreaElement>) => void;
  onSelect: (e: SyntheticEvent<HTMLTextAreaElement>) => void;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  onFocus: () => void;
  onBlur: () => void;
}

export function ItemReplyBox({
  isMail,
  target,
  mentions,
  field,
  signature,
  quote,
  send,
  discard,
  undo = null,
  note = null,
  error,
  actions,
  touch = false,
  folded = false,
}: {
  isMail: boolean;
  target: ReactNode;
  mentions: ReactNode;
  field: ReplyField;
  signature: { text: string; toggle: () => void } | null;
  quote: { text: string; forward: boolean } | null;
  send: { busy: boolean; disabled: boolean; title: string; keys: string; onSend: () => void };
  discard: { disabled: boolean; onDiscard: () => void } | null;
  undo?: { onUndo: () => void } | null;
  note?: string | null;
  error: string | null;
  actions: ReactNode;
  touch?: boolean;
  folded?: boolean;
}) {
  return (
    <div data-composer data-reply-box className="flex flex-col gap-2">
      <div
        data-slot="input-group"
        role="group"
        className="group/input-group relative flex h-auto w-full min-w-0 flex-col items-stretch rounded-xl border border-input bg-card"
      >
        {!folded && (
          <div data-target className="min-w-0 px-3 pt-2 text-xs text-muted-foreground">
            {typeof target === "string" ? WORDS.line(target) : target}
          </div>
        )}
        <div className="relative flex flex-col">
          {mentions}
          <textarea
            data-slot="input-group-control"
            rows={folded ? 1 : isMail ? 4 : 2}
            className={cn(
              "flex field-sizing-content max-h-48 w-full flex-1 resize-none border-0 bg-transparent px-3 text-sm shadow-none ring-0 placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
              folded ? "min-h-11 py-2" : "min-h-12 pt-2",
            )}
            {...field}
            placeholder={field.placeholder && WORDS.line(field.placeholder)}
          />
        </div>
        {!folded && <SignatureAndQuote signature={signature} quote={quote} disabled={field.disabled} touch={touch} />}
        {(!folded || send.busy) && (
          <div
            data-slot="input-group-addon"
            className="order-last flex h-auto w-full items-center justify-between gap-1 px-2 pb-2 text-sm font-semibold text-muted-foreground select-none"
          >
            <div className="flex min-w-0 flex-1 items-center gap-1">
              {discard && (
                <Button
                  size="sm"
                  variant="ghost"
                  className={cn("rounded-2xl", touch && "min-h-11")}
                  disabled={discard.disabled}
                  onClick={discard.onDiscard}
                  title={WORDS.line("clear the reply and its recipients")}
                >
                  {WORDS.discard}
                </Button>
              )}
              {undo && (
                <Button size="sm" variant="ghost" className={cn("rounded-2xl", touch && "min-h-11")} onClick={undo.onUndo}>
                  {WORDS.undo}
                </Button>
              )}
              {note && <span className="min-w-0 flex-1 text-xs font-normal text-muted-foreground">{note}</span>}
            </div>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="icon-sm"
                variant="default"
                className={cn("rounded-2xl shadow-none", touch && "min-h-11 min-w-11")}
                aria-label={send.busy ? WORDS.sending : WORDS.send}
                title={touch ? undefined : WORDS.sendTitle(send.title, send.keys)}
                disabled={send.disabled}
                onClick={send.onSend}
              >
                <SendIcon className="size-4" />
              </Button>
            </div>
          </div>
        )}
      </div>
      {error && (
        <p role="alert" className="m-0 text-xs text-destructive">
          {error}
        </p>
      )}
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

interface ReplyWords {
  line: (s: string) => string;
  noSignature: string;
  removeSignature: string;
  addSignature: string;
  showQuote: string;
  discard: string;
  undo: string;
  send: string;
  sending: string;
  sendTitle: (title: string, keys: string) => string;
}

const WORDS: ReplyWords = {
  line: sentence,
  noSignature: "No signature",
  removeSignature: "Remove",
  addSignature: "Add Signature",
  showQuote: "Show the Quoted Mail",
  discard: "Discard",
  undo: "Undo",
  send: "Send",
  sending: "Sending…",
  sendTitle: (title, keys) => `${sentence(title)} (${keys})`,
};

function SignatureAndQuote({
  signature,
  quote,
  disabled,
  touch = false,
}: {
  signature: { text: string; toggle: () => void } | null;
  quote: { text: string; forward: boolean } | null;
  disabled?: boolean;
  touch?: boolean;
}) {
  const [quoteOpen, setQuoteOpen] = useState(false);
  if (signature === null && quote === null) return null;
  return (
    <div className="flex flex-col gap-1 px-3 text-xs text-muted-foreground">
      {signature && (
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 whitespace-pre-wrap">{signature.text ? `-- \n${signature.text}` : WORDS.noSignature}</span>
          <Button size="xs" variant="ghost" className={touch ? "min-h-11" : undefined} disabled={disabled} onClick={signature.toggle}>
            {signature.text ? WORDS.removeSignature : WORDS.addSignature}
          </Button>
        </div>
      )}
      {quote && (
        <>
          <Button
            size="xs"
            variant="ghost"
            className={cn("self-start", touch && "min-h-11")}
            aria-expanded={quoteOpen}
            aria-label={WORDS.showQuote}
            title={
              touch
                ? undefined
                : WORDS.line(quote.forward ? "the mail goes under your note, with its files" : "the mail you answer goes quoted under your reply")
            }
            onClick={() => setQuoteOpen(!quoteOpen)}
          >
            •••
          </Button>
          {quoteOpen && <div className="border-l-2 border-border pl-3 whitespace-pre-wrap">{quote.text}</div>}
        </>
      )}
    </div>
  );
}
