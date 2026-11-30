import { forwardRef, type ReactNode } from "react";
import { ArrowUpIcon, FileIcon, MicIcon, PlusIcon, SquareIcon, XIcon } from "lucide-react";
import type { TranscriptRow } from "../../../core/attention/transcript.ts";
import { isFileAttachment } from "../../../core/attention/content.ts";
import { Button } from "@/ui/button";
import { useMessageBox, type MessageBoxProps } from "../chat/chat-input";
import { dictateTitle } from "../chat/use-dictation";
import { fileSize } from "../chat/attachments";
import { sentence } from "../components";

export interface ComposerProps extends MessageBoxProps {
  queued?: readonly TranscriptRow[];
  onCancelQueued?: (text: string) => void;
  extras?: ReactNode;
}

export const Composer = forwardRef<HTMLTextAreaElement, ComposerProps>(function Composer(props, ref) {
  const box = useMessageBox(props, ref);
  return <MessagesBox {...props} box={box} />;
});

function MessagesBox({
  box,
  queued = [],
  onCancelQueued,
  onFocus,
  onBlur,
  onImages,
  disabled,
  canSend,
  sendLabel,
  sendTitle,
  onStop,
  stopping = false,
  extras,
  ...props
}: ComposerProps & { box: ReturnType<typeof useMessageBox> }) {
  const { uploading, picker, dictation, listening, interim, startDictation, send, field, onPicked } = box;
  const stop = onStop && !canSend;
  return (
    <div data-composer="messages" className="mx-auto flex w-full max-w-3xl flex-col gap-2 pb-3">
      {extras && <div className="flex justify-end">{extras}</div>}
      <QueuedList queued={queued} onCancelQueued={onCancelQueued} />
      <div className="flex items-end gap-2">
        {onImages && (
          <button
            type="button"
            className="loki-composer-plus"
            aria-label="Attach Files"
            title="Attach Files"
            disabled={disabled}
            onClick={() => picker.current?.click()}
          >
            <PlusIcon aria-hidden />
          </button>
        )}
        <div
          data-slot="input-group"
          role="group"
          data-listening={listening || undefined}
          className="loki-composer-capsule group/input-group relative flex h-auto w-full min-w-0 flex-1 flex-col items-stretch rounded-lg border border-input bg-card"
        >
          <Attachments box={box} />
          <div className="flex items-end">
            <textarea
              data-slot="input-group-control"
              rows={1}
              name="message"
              // Outside (macOS): iCloud Passwords ignores autocomplete=off but skips a textarea that calls itself a search
              // field; `type` is inert on a textarea, so it costs nothing and stops the password popup on a chat box.
              {...({ type: "search" } as object)}
              autoComplete="off"
              autoCorrect="on"
              spellCheck
              data-1p-ignore
              data-lpignore="true"
              data-bwignore
              data-form-type="other"
              disabled={disabled}
              onFocus={onFocus}
              onBlur={onBlur}
              aria-controls={props["aria-controls"]}
              aria-activedescendant={props["aria-activedescendant"]}
              aria-expanded={props["aria-expanded"]}
              className="loki-composer-field flex field-sizing-content max-h-36 min-h-8 w-full min-w-0 flex-1 resize-none border-0 bg-transparent px-2 py-2 text-sm shadow-none ring-0 placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
              {...field}
            />
            <span className="loki-composer-act">
              {stop ? (
                <button
                  type="button"
                  className="loki-composer-round"
                  data-kind="stop"
                  aria-label={stopping ? "Stopping" : "Stop"}
                  title={stopping ? "Stopping…" : "Stop the Agent's Turn"}
                  disabled={stopping}
                  onClick={onStop}
                >
                  <SquareIcon aria-hidden />
                </button>
              ) : canSend ? (
                <button
                  type="button"
                  className="loki-composer-round"
                  data-kind="send"
                  aria-label={uploading ? "Uploading…" : sendLabel}
                  title={sendTitle ? sentence(sendTitle) : sendLabel}
                  disabled={disabled || uploading}
                  onClick={send}
                >
                  <ArrowUpIcon aria-hidden />
                </button>
              ) : (
                dictation.supported && (
                  <button
                    type="button"
                    className="loki-composer-round"
                    data-kind="dictate"
                    aria-label={listening ? "Stop Dictating" : "Dictate"}
                    aria-pressed={listening}
                    title={listening ? "Stop Dictating" : sentence(dictateTitle())}
                    disabled={disabled}
                    onClick={startDictation}
                  >
                    <MicIcon aria-hidden />
                  </button>
                )
              )}
            </span>
          </div>
        </div>
      </div>
      {onImages && <input ref={picker} type="file" multiple hidden onChange={onPicked} />}
      {dictation.error && (
        <span id="loki-dictation-error" role="status" className="text-xs text-destructive">
          {dictation.error}
        </span>
      )}
      {interim && (
        <span className="sr-only" aria-live="polite">
          {interim}
        </span>
      )}
    </div>
  );
}

function QueuedList({ queued, onCancelQueued }: { queued: readonly TranscriptRow[]; onCancelQueued?: (text: string) => void }) {
  if (queued.length === 0) return null;
  return (
    <div aria-label="Queued messages" className="flex flex-col gap-2 rounded-lg border border-border bg-card px-1 py-1 shadow-low">
      <div className="mt-2 -mb-1 max-h-40 overflow-y-auto pr-4">
        <ul>
          {queued.map((row, k) => (
            <li key={`${k}-${row.text}`} className="group flex flex-row items-center gap-2 rounded-md px-3 py-1 text-sm hover:bg-muted">
              <span className="mt-0.5 inline-block size-2.5 rounded-full border border-muted-foreground/50" />
              <span className="line-clamp-1 grow break-words text-muted-foreground">{row.text}</span>
              <span className="shrink-0 text-xs text-muted-foreground">Sends when this turn ends</span>
              {onCancelQueued && (
                <div className="flex gap-1">
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={`Take back "${row.text}"`}
                    title="Take Back"
                    className="size-auto rounded p-1 text-muted-foreground opacity-40 transition-opacity hover:bg-muted-foreground/10 hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
                    onClick={() => onCancelQueued(row.text)}
                  >
                    <XIcon />
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function RemoveIconButton({ label, onClick, className = "" }: { label: string; onClick: () => void; className?: string }) {
  return (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost"
      aria-label={label}
      onClick={onClick}
      className={`size-6 rounded-sm p-0 shadow-none [&>svg:not([class*='size-'])]:size-3.5 ${className}`}
    >
      <XIcon />
    </Button>
  );
}

function Attachments({ box }: { box: ReturnType<typeof useMessageBox> }) {
  const { images, uploads, failedUpload, remove } = box;
  return (
    <>
      {(images.length > 0 || uploads.length > 0) && (
        <div data-attachments className="flex flex-wrap gap-2 px-3 pt-2">
          {images.map((a) =>
            isFileAttachment(a) ? (
              <span key={a.id} title={a.path} className="inline-flex items-center gap-2 rounded-md border px-2 py-1 text-xs">
                <FileIcon className="size-4 text-muted-foreground" aria-hidden />
                <span className="loki-truncate max-w-40">{a.name}</span>
                <span className="text-muted-foreground">{fileSize(a.size)}</span>
                <RemoveIconButton label={`Remove ${a.name}`} onClick={() => remove(a)} />
              </span>
            ) : (
              <span key={a.id} className="relative inline-block">
                <img src={a.url} alt="" className="block h-14 max-w-30 rounded-sm border object-cover" />
                <RemoveIconButton label="Remove Image" onClick={() => remove(a)} className="absolute -top-2 -right-2 rounded-full border bg-card" />
              </span>
            ),
          )}
          {uploads.map((u) => (
            <span
              key={u.id}
              title={u.error}
              data-failed={u.error ? true : undefined}
              className="inline-flex items-center gap-2 rounded-md border px-2 py-1 text-xs"
            >
              <FileIcon className="size-4 text-muted-foreground" aria-hidden />
              <span className="loki-truncate max-w-40">{u.name}</span>
              <span className={u.error ? "text-destructive" : "text-muted-foreground"}>{u.error ? "Failed" : `${Math.round(u.share * 100)}%`}</span>
              {u.error && <RemoveIconButton label={`Remove ${u.name}`} onClick={() => box.dismissUpload(u.id)} />}
            </span>
          ))}
        </div>
      )}
      {failedUpload && (
        <span role="status" className="px-3 pt-2 text-xs text-destructive">
          {failedUpload.name}: {failedUpload.error}
        </span>
      )}
    </>
  );
}
