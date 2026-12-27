import {
  forwardRef,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type ForwardedRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { ArrowUpIcon, FileIcon, MicIcon, PlusIcon, SquareIcon, XIcon } from "lucide-react";
import type { TranscriptRow } from "../../../core/attention/transcript.ts";
import { isFileAttachment, type Attachment, type ImageAttachment } from "../../../core/attention/content.ts";
import { messageOf } from "../../../core/errors.ts";
import { Dot, sentence } from "../components";
import { Button as UIButton } from "@/ui/button";
import { cmdHeld } from "../shell/keymap";
import { discardUpload, droppedFiles, fileSize, imageFromBlob, isInlineImage, uploadFile } from "../chat/attachments";
import { dictateTitle, useDictation } from "../chat/use-dictation";

const NO_IMAGES: Attachment[] = [];
const join = (a: string, b: string) => (a && b ? `${a.replace(/\s+$/, "")} ${b}` : a || b);
const bindRef = (ref: ForwardedRef<HTMLTextAreaElement>) => (el: HTMLTextAreaElement | null) => {
  if (typeof ref === "function") ref(el);
  else if (ref) ref.current = el;
};

export interface MessageBoxProps {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  onEscape?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
  images?: Attachment[];
  onImages?: (images: Attachment[]) => void;
  placeholder?: string;
  disabled?: boolean;
  touch?: boolean;
  tools?: ReactNode;
  endTools?: ReactNode;
  canSend: boolean;
  sendLabel: string;
  sendTitle?: string;
  onStop?: () => void;
  stopping?: boolean;
  folded?: boolean;
  tall?: boolean;
  "aria-describedby"?: string;
  "aria-controls"?: string;
  "aria-activedescendant"?: string;
  "aria-expanded"?: boolean;
}

export function useMessageBox(
  { value, onChange, onSubmit, onKeyDown, onEscape, images = NO_IMAGES, onImages, placeholder }: MessageBoxProps,
  ref: ForwardedRef<HTMLTextAreaElement>,
) {
  const setRef = bindRef(ref);
  const imagesRef = useRef(images);
  useLayoutEffect(() => {
    imagesRef.current = images;
  }, [images]);
  const uploadCount = useRef(0);
  const [uploads, setUploads] = useState<Array<{ id: string; name: string; share: number; error?: string }>>([]);
  const upload = (file: File) => {
    const id = `up-${++uploadCount.current}`;
    setUploads((u) => [...u, { id, name: file.name || "file", share: 0 }]);
    uploadFile(file, (share) => setUploads((u) => u.map((x) => (x.id === id ? { ...x, share } : x))))
      .then((done) => {
        setUploads((u) => u.filter((x) => x.id !== id));
        onImages?.([...imagesRef.current, done]);
      })
      .catch((err: unknown) => setUploads((u) => u.map((x) => (x.id === id ? { ...x, error: messageOf(err) } : x))));
  };
  const addFiles = async (picked: { images: Blob[]; files: File[] }) => {
    if (!onImages) return;
    for (const f of picked.files) upload(f);
    if (!picked.images.length) return;
    const added = await Promise.all(picked.images.map((b) => imageFromBlob(b).catch(() => null)));
    picked.images.forEach((b, i) => {
      if (!added[i] && b instanceof File) upload(b);
    });
    onImages([...imagesRef.current, ...added.filter((a): a is ImageAttachment => !!a)]);
  };
  const remove = (a: Attachment) => {
    onImages?.(imagesRef.current.filter((i) => i.id !== a.id));
    if (isFileAttachment(a)) discardUpload(a.path);
  };
  const uploading = uploads.some((u) => !u.error);
  const failedUpload = uploads.find((u) => u.error);
  const inner = useRef<HTMLTextAreaElement | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);

  const base = useRef(value);
  const [interim, setInterim] = useState("");
  const interimRef = useRef("");
  const discarding = useRef(false);
  const dictation = useDictation({
    onInterim: (text) => {
      if (discarding.current || (!text && !interimRef.current)) return;
      interimRef.current = text;
      setInterim(text);
      onChange(join(base.current, text));
    },
    onFinal: (text) => {
      if (discarding.current) return;
      base.current = join(base.current, text);
      interimRef.current = "";
      setInterim("");
      onChange(base.current);
    },
  });
  const startDictation = () => {
    base.current = value;
    dictation.toggle();
    inner.current?.focus();
  };
  const send = () => {
    if (uploading) return;
    if (dictation.listening || dictation.pending) {
      discarding.current = true;
      base.current = "";
      interimRef.current = "";
      setInterim("");
      dictation.stop();
    }
    onSubmit();
  };
  useEffect(() => {
    if (!dictation.listening) {
      base.current = value;
      discarding.current = false;
    }
  }, [value, dictation.listening]);

  // Outside (WebKit): measured before paint with box minHeight held so the thread above never twitches per keystroke.
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    if (!value) {
      el.style.height = "";
      return;
    }
    const box = el.parentElement;
    const held = box?.style.minHeight ?? "";
    if (box) box.style.minHeight = `${box.offsetHeight}px`;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 6 * 20 + 12)}px`;
    if (box) box.style.minHeight = held;
  }, [value]);

  const listening = dictation.listening;
  const field = {
    ref: (el: HTMLTextAreaElement | null) => {
      inner.current = el;
      setRef(el);
    },
    value,
    placeholder: listening ? "listening… pause to finish, enter to send" : dictation.pending ? "waiting for the microphone…" : placeholder,
    "aria-describedby": dictation.error ? "loki-dictation-error" : undefined,
    onChange: (e: ChangeEvent<HTMLTextAreaElement>) => {
      const v = e.target.value;
      base.current = v;
      setInterim("");
      onChange(v);
    },
    onPaste: (e: ClipboardEvent<HTMLTextAreaElement>) => {
      const picked = droppedFiles(e.clipboardData);
      if (onImages && (picked.images.length || picked.files.length)) {
        e.preventDefault();
        void addFiles(picked);
      }
    },
    onDragOver: (e: DragEvent<HTMLTextAreaElement>) => {
      if (onImages && Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault();
    },
    onDrop: (e: DragEvent<HTMLTextAreaElement>) => {
      const picked = droppedFiles(e.dataTransfer);
      if (onImages && (picked.images.length || picked.files.length)) {
        e.preventDefault();
        void addFiles(picked);
      }
    },
    onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (onKeyDown?.(e)) return;
      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        send();
      } else if (e.key === "Escape" && onEscape) {
        onEscape();
      } else if (e.key.toLowerCase() === "d" && cmdHeld(e) && !e.altKey && !e.shiftKey && dictation.supported) {
        e.preventDefault();
        startDictation();
      }
    },
  };
  const onPicked = (e: ChangeEvent<HTMLInputElement>) => {
    const all = Array.from(e.target.files ?? []);
    e.target.value = "";
    void addFiles({ images: all.filter(isInlineImage), files: all.filter((f) => !isInlineImage(f)) });
  };
  return {
    images,
    uploads,
    dismissUpload: (id: string) => setUploads((x) => x.filter((y) => y.id !== id)),
    uploading,
    failedUpload,
    remove,
    picker,
    dictation,
    listening,
    interim,
    startDictation,
    send,
    field,
    onPicked,
  };
}

export interface ComposerProps extends MessageBoxProps {
  queued?: readonly TranscriptRow[];
  onCancelQueued?: (text: string) => void;
  annotations?: ReactNode;
  extras?: ReactNode;
}

export const Composer = forwardRef<HTMLTextAreaElement, ComposerProps>(function Composer(props, ref) {
  const box = useMessageBox(props, ref);
  return <MessagesBox {...props} box={box} />;
});

function RoundAction({
  kind,
  label,
  title,
  disabled,
  pressed,
  touch,
  onClick,
  children,
}: {
  kind?: "send" | "stop" | "dictate";
  label: string;
  title?: string;
  disabled?: boolean;
  pressed?: boolean;
  touch?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`loki-composer-round grid cursor-pointer place-items-center border-0 bg-transparent p-0 text-loki-muted [&:hover:not(:disabled)]:bg-loki-hover [&:hover:not(:disabled)]:text-loki-fg disabled:cursor-default disabled:opacity-35 data-[kind=send]:bg-loki-affirm data-[kind=send]:text-loki-on-affirm data-[kind=stop]:bg-loki-fg data-[kind=stop]:text-loki-bg data-[kind=dictate]:aria-[pressed=true]:text-loki-accent [&_svg]:size-4 [&_svg]:stroke-2 ${
        touch ? "relative size-11 flex-none rounded-md" : "relative size-8 flex-none rounded-md"
      }`}
      data-kind={kind}
      aria-label={label}
      aria-pressed={pressed}
      title={title}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function MessagesBox({
  box,
  queued = [],
  onCancelQueued,
  annotations,
  onFocus,
  onBlur,
  onImages,
  disabled,
  touch = false,
  tools,
  endTools,
  canSend,
  sendLabel,
  sendTitle,
  onStop,
  stopping = false,
  folded = false,
  tall = false,
  extras,
  ...props
}: ComposerProps & { box: ReturnType<typeof useMessageBox> }) {
  const { uploading, picker, dictation, listening, interim, startDictation, send, field, onPicked } = box;
  const stop = onStop && !canSend;
  const sendReady = canSend && !uploading;
  const stopBtn = stop ? (
    <RoundAction
      kind="stop"
      label={stopping ? "Stopping" : "Stop"}
      title={stopping ? "Stopping…" : "Stop the Agent's Turn"}
      disabled={stopping}
      touch={touch}
      onClick={onStop}
    >
      <SquareIcon aria-hidden />
    </RoundAction>
  ) : null;
  const dictateBtn = dictation.supported ? (
    <RoundAction
      kind="dictate"
      label={listening ? "Stop Dictating" : "Dictate"}
      pressed={listening}
      title={listening ? "Stop Dictating" : sentence(dictateTitle())}
      disabled={disabled}
      touch={touch}
      onClick={startDictation}
    >
      <MicIcon aria-hidden />
      {listening && <Dot pulse size={6} color="var(--loki-accent)" aria-hidden style={{ position: "absolute", top: 3, right: 3 }} />}
    </RoundAction>
  ) : null;
  const sendBtn = (
    <RoundAction
      kind={sendReady ? "send" : undefined}
      label={uploading ? "Uploading…" : sendLabel}
      title={sendTitle ? sentence(sendTitle) : sendLabel}
      disabled={disabled || !sendReady}
      touch={touch}
      onClick={send}
    >
      <ArrowUpIcon aria-hidden />
    </RoundAction>
  );
  const attachBtn = onImages ? (
    <button
      type="button"
      className={`loki-composer-round grid flex-none cursor-pointer place-items-center border-0 bg-transparent p-0 text-loki-muted disabled:cursor-default [&:hover:not(:disabled)]:bg-loki-hover [&:hover:not(:disabled)]:text-loki-fg [&_svg]:size-4 [&_svg]:stroke-2 ${
        touch ? "size-11 rounded-full" : "size-8 rounded-md"
      }`}
      aria-label="Attach Files"
      title="Attach Files"
      disabled={disabled}
      onClick={() => picker.current?.click()}
    >
      <PlusIcon aria-hidden />
    </button>
  ) : null;
  return (
    <div data-composer="messages" className={tall ? "mx-auto flex w-full max-w-3xl flex-col gap-2" : "mx-auto flex w-full max-w-3xl flex-col gap-2 pb-3"}>
      {extras && <div className="flex justify-end">{extras}</div>}
      {annotations}
      <QueuedList queued={queued} onCancelQueued={onCancelQueued} touch={touch} />
      <div
        data-slot="input-group"
        role="group"
        data-listening={listening || undefined}
        data-folded={folded || undefined}
        className="loki-composer-capsule group/input-group relative flex h-auto w-full min-w-0 flex-1 flex-col items-stretch rounded-xl border border-loki-surface-edge bg-loki-surface p-2 shadow-panel"
      >
        {!folded && <Attachments box={box} touch={touch} />}
        <div className="flex items-end">
          <textarea
            data-slot="input-group-control"
            rows={tall ? 2 : 1}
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
            {...field}
            aria-describedby={props["aria-describedby"] ?? field["aria-describedby"]}
            aria-controls={props["aria-controls"]}
            aria-activedescendant={props["aria-activedescendant"]}
            aria-expanded={props["aria-expanded"]}
            className={`loki-composer-field flex field-sizing-content max-h-36 ${
              tall ? "min-h-16" : "min-h-8"
            } w-full min-w-0 flex-1 resize-none border-0 bg-transparent px-2 py-1 text-sm shadow-none ring-0 placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50`}
          />
          {folded && stopBtn && (
            <span data-composer-end="" className="flex flex-none p-1">
              {stopBtn}
            </span>
          )}
        </div>
        {!folded && (
          <div data-composer-bar="" className="flex min-w-0 items-center gap-1 px-1 pt-1">
            {attachBtn}
            {tools}
            <span data-composer-end="" className="ml-auto flex flex-none items-center gap-1">
              {endTools}
              {dictateBtn}
              {stopBtn ?? sendBtn}
            </span>
          </div>
        )}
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

function QueuedList({ queued, onCancelQueued, touch = false }: { queued: readonly TranscriptRow[]; onCancelQueued?: (text: string) => void; touch?: boolean }) {
  if (queued.length === 0) return null;
  return (
    <div aria-label="Queued messages" className="flex flex-col gap-2 rounded-lg border border-border bg-card px-1 py-1 shadow-low">
      <div className="mt-2 -mb-1 max-h-40 overflow-y-auto overflow-x-hidden pr-4">
        <ul>
          {queued.map((row, k) => (
            <li key={`${k}-${row.text}`} className="group flex flex-row items-center gap-2 rounded-md px-3 py-1 text-sm hover:bg-muted">
              <span className="mt-0.5 inline-block size-2.5 rounded-full border border-muted-foreground/50" />
              <span className="line-clamp-1 grow break-words text-muted-foreground">{row.text}</span>
              <span className="shrink-0 text-xs text-muted-foreground">Sends when this turn ends</span>
              {onCancelQueued && (
                <div className="flex gap-1">
                  <UIButton
                    type="button"
                    size={touch ? "icon-touch" : "icon-sm"}
                    variant="ghost"
                    aria-label={`Take back "${row.text}"`}
                    title="Take Back"
                    className="relative rounded-md text-muted-foreground opacity-40 transition-opacity after:absolute after:-inset-1 hover:bg-muted-foreground/10 hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
                    onClick={() => onCancelQueued(row.text)}
                  >
                    <XIcon />
                  </UIButton>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function RemoveIconButton({ label, onClick, touch = false, className = "" }: { label: string; onClick: () => void; touch?: boolean; className?: string }) {
  return (
    <UIButton
      type="button"
      size={touch ? "icon-sm" : "icon-xs"}
      variant="ghost"
      aria-label={label}
      onClick={onClick}
      className={`relative rounded-sm p-0 shadow-none [&>svg:not([class*='size-'])]:size-3.5 ${touch ? "after:absolute after:-inset-2" : "after:absolute after:-inset-1"} ${className}`}
    >
      <XIcon />
    </UIButton>
  );
}

function Attachments({ box, touch = false }: { box: ReturnType<typeof useMessageBox>; touch?: boolean }) {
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
                <RemoveIconButton label={`Remove ${a.name}`} onClick={() => remove(a)} touch={touch} />
              </span>
            ) : (
              <span key={a.id} className="relative inline-block">
                <img src={a.url} alt="" className="block h-14 max-w-30 rounded-sm border object-cover" />
                <RemoveIconButton label="Remove Image" onClick={() => remove(a)} touch={touch} className="absolute -top-2 -right-2 rounded-md border bg-card" />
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
              {u.error && <RemoveIconButton label={`Remove ${u.name}`} onClick={() => box.dismissUpload(u.id)} touch={touch} />}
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
