import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  EyeIcon,
  FileIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import type { AccountProvider, JiraCardTicket, OutsideMessage, PreparedOutsideFile } from "../../../core/frame-types.ts";
import { messageOf } from "../../../core/errors.ts";
import { LokiMarkdown } from "../chat/markdown";
import { Button, IconButton, Meta, Sheet, SheetHeader, TabRow, type Tab } from "../components";
import { inDesktop, openExternal, outsideFileUrl, platform } from "./env";
import { openLocalFile, previewFile, saveLocalFile } from "../shell/desktop";
import { fileSize } from "./mail-thread";
import type { OutsideAttachmentPick } from "./outside-attachment-context";

export type OutsideViewerKind = "image" | "pdf" | "markdown" | "text" | "audio" | "video" | "other";

const IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/jpg", "image/pjpeg", "image/gif", "image/webp", "image/avif", "image/bmp"]);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp"]);
const MARKDOWN_EXTENSIONS = new Set([".md", ".mdx", ".markdown"]);
const TEXT_MIME_TYPES = new Set([
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/javascript",
  "application/typescript",
  "image/svg+xml",
]);
const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".log",
  ".csv",
  ".tsv",
  ".json",
  ".yml",
  ".yaml",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".rs",
  ".sh",
  ".bash",
  ".zsh",
  ".sql",
  ".css",
  ".scss",
  ".html",
  ".htm",
  ".xml",
  ".svg",
  ".env",
  ".toml",
  ".ini",
  ".conf",
  ".diff",
  ".patch",
]);

const TEXT_VIEW_MAX_BYTES = 2 * 1024 * 1024;

type MarkdownMode = "preview" | "source";
const MARKDOWN_TABS: ReadonlyArray<Tab<MarkdownMode>> = [
  { id: "preview", label: "Preview" },
  { id: "source", label: "Source" },
];

const PROVIDER_LABEL: Record<AccountProvider, string> = {
  gmail: "Gmail",
  slack: "Slack",
  jira: "Jira",
};

function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

export function viewerKindOf(mimeType: string | null | undefined, name: string): OutsideViewerKind {
  const mime = (mimeType ?? "").split(";")[0].trim().toLowerCase();
  const ext = extOf(name);
  if (IMAGE_MIME_TYPES.has(mime) || (!mime && IMAGE_EXTENSIONS.has(ext))) return "image";
  if (mime === "application/pdf" || ext === ".pdf") return "pdf";
  if (mime === "text/markdown" || mime === "text/x-markdown" || MARKDOWN_EXTENSIONS.has(ext)) return "markdown";
  if (mime.startsWith("text/") || TEXT_MIME_TYPES.has(mime) || TEXT_EXTENSIONS.has(ext)) return "text";
  if (mime.startsWith("audio/") || ext === ".mp3" || ext === ".wav" || ext === ".m4a" || ext === ".ogg") return "audio";
  if (mime.startsWith("video/") || ext === ".mp4" || ext === ".mov" || ext === ".webm") return "video";
  return "other";
}

export function collectCardAttachments(messages: readonly OutsideMessage[], ticket?: JiraCardTicket | null): OutsideAttachmentPick[] {
  const list: OutsideAttachmentPick[] = [];
  const seen = new Set<string>();
  const add = (pick: OutsideAttachmentPick) => {
    const key = `${pick.message_id ?? ""}\0${pick.attachment_id}\0${pick.part ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push(pick);
  };
  for (const f of ticket?.attachments ?? []) {
    if (!f.gone && f.id) add({ attachment_id: f.id, name: f.name, mime_type: f.mime_type, size: f.size, link: f.link });
  }
  for (const m of messages) {
    for (const f of m.files ?? []) {
      if (f.id) add({ attachment_id: f.id, message_id: m.id, part: f.part, name: f.name, mime_type: f.mime_type, size: f.size });
    }
    for (const f of m.slack_files ?? []) {
      if (!f.gone && f.id) add({ attachment_id: f.id, message_id: m.id, name: f.name, mime_type: f.mime_type, size: f.size, link: f.link });
    }
  }
  return list;
}

export function attachmentSame(a: OutsideAttachmentPick, b: OutsideAttachmentPick): boolean {
  return a.attachment_id === b.attachment_id && (a.message_id ?? null) === (b.message_id ?? null) && (a.part ?? null) === (b.part ?? null);
}

export type PrepareAttachmentFn = (input: {
  attachment_id: string;
  message_id?: string | null;
  part?: string | null;
  name?: string | null;
}) => Promise<PreparedOutsideFile | string>;

interface LoadedPayload {
  prepared: PreparedOutsideFile;
  kind: OutsideViewerKind;
  pdfBytes: Blob | null;
  textContent: string | null;
  tooBigForText: boolean;
}

type FetchOutcome =
  | { kind: "error"; message: string }
  | { kind: "quicklooked" }
  | { kind: "ready"; prepared: PreparedOutsideFile; viewerKind: OutsideViewerKind; pdfBytes: Blob | null; textContent: string | null; tooBigForText: boolean };

async function loadAttachmentData(pick: OutsideAttachmentPick, prepare: PrepareAttachmentFn, signal: AbortSignal): Promise<FetchOutcome> {
  const res = await prepare({
    attachment_id: pick.attachment_id,
    message_id: pick.message_id ?? null,
    part: pick.part ?? null,
    name: pick.name,
  });
  if (typeof res === "string") return { kind: "error", message: res };

  const viewerKind = viewerKindOf(res.mime_type, res.name);
  if (viewerKind === "other" && inDesktop && platform === "macos" && res.local_path) {
    try {
      const ql = await previewFile(res.local_path, res.name);
      if (ql.supported) return { kind: "quicklooked" };
    } catch {}
  }

  let pdfBytes: Blob | null = null;
  let textContent: string | null = null;
  let tooBigForText = false;
  if (viewerKind === "pdf") {
    const r = await fetch(outsideFileUrl(res.key), { signal });
    if (!r.ok) throw new Error(`Could not load PDF (${String(r.status)})`);
    pdfBytes = new Blob([await r.blob()], { type: "application/pdf" });
  } else if (viewerKind === "markdown" || viewerKind === "text") {
    if (res.size > TEXT_VIEW_MAX_BYTES) {
      tooBigForText = true;
    } else {
      const r = await fetch(outsideFileUrl(res.key), { signal });
      if (!r.ok) throw new Error(`Could not load file (${String(r.status)})`);
      textContent = await r.text();
    }
  }
  return { kind: "ready", prepared: res, viewerKind, pdfBytes, textContent, tooBigForText };
}

function useOutsideAttachment(pick: OutsideAttachmentPick, prepare: PrepareAttachmentFn, onClose: () => void) {
  const [state, setState] = useState<{ loading: boolean; error: string | null; payload: LoadedPayload | null }>({
    loading: true,
    error: null,
    payload: null,
  });

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    void loadAttachmentData(pick, prepare, controller.signal)
      .then((outcome) => {
        if (cancelled) return;
        if (outcome.kind === "error") {
          setState({ loading: false, error: outcome.message, payload: null });
          return;
        }
        if (outcome.kind === "quicklooked") {
          onClose();
          return;
        }
        setState({
          loading: false,
          error: null,
          payload: {
            prepared: outcome.prepared,
            kind: outcome.viewerKind,
            pdfBytes: outcome.pdfBytes,
            textContent: outcome.textContent,
            tooBigForText: outcome.tooBigForText,
          },
        });
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ loading: false, error: messageOf(err), payload: null });
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [pick, prepare, onClose]);

  return state;
}

export function OutsideAttachmentViewer(props: {
  provider: AccountProvider;
  pick: OutsideAttachmentPick;
  all: readonly OutsideAttachmentPick[];
  prepare: PrepareAttachmentFn;
  onSelect: (next: OutsideAttachmentPick) => void;
  onClose: () => void;
  touch?: boolean;
}) {
  const { pick, touch = false, onClose } = props;
  const isImageLightbox = viewerKindOf(pick.mime_type, pick.name) === "image";
  const width = touch ? undefined : isImageLightbox ? "min(1040px, 92vw)" : "min(820px, 60vw)";
  const height = touch ? undefined : isImageLightbox ? "88vh" : "100vh";
  const placement = touch ? "bottom" : isImageLightbox ? "top" : "right";

  return (
    <Sheet label={pick.name} onClose={onClose} placement={placement} width={width} height={height} style={touch ? { height: "88vh" } : undefined}>
      <OutsideAttachmentViewerContent key={`${pick.attachment_id}:${pick.message_id ?? ""}:${pick.part ?? ""}`} {...props} />
    </Sheet>
  );
}

function OutsideAttachmentViewerContent({
  provider,
  pick,
  all,
  prepare,
  onSelect,
  onClose,
  touch = false,
}: {
  provider: AccountProvider;
  pick: OutsideAttachmentPick;
  all: readonly OutsideAttachmentPick[];
  prepare: PrepareAttachmentFn;
  onSelect: (next: OutsideAttachmentPick) => void;
  onClose: () => void;
  touch?: boolean;
}) {
  const { loading, error, payload } = useOutsideAttachment(pick, prepare, onClose);
  const [actionError, setActionError] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [mdMode, setMdMode] = useState<MarkdownMode>("preview");

  const index = all.findIndex((x) => attachmentSame(x, pick));
  const canPrev = index > 0;
  const canNext = index >= 0 && index < all.length - 1;
  const goPrev = useCallback(() => {
    if (canPrev) onSelect(all[index - 1]);
  }, [all, canPrev, index, onSelect]);
  const goNext = useCallback(() => {
    if (canNext) onSelect(all[index + 1]);
  }, [all, canNext, index, onSelect]);

  useEffect(() => {
    if (payload?.kind !== "image") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [payload?.kind, goPrev, goNext]);

  const prepared = payload?.prepared ?? null;
  const kind = payload?.kind ?? viewerKindOf(pick.mime_type, pick.name);
  const title = prepared?.name ?? pick.name;
  const sizeValue = prepared?.size ?? pick.size ?? null;
  const note = [sizeValue !== null ? fileSize(sizeValue) : null, prepared?.mime_type ?? pick.mime_type ?? null].filter(Boolean).join(" · ");

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SheetHeader
        title={
          <ViewerTitle title={title} showNav={all.length > 1 && index >= 0} canPrev={canPrev} canNext={canNext} onPrev={goPrev} onNext={goNext} touch={touch} />
        }
        note={note || undefined}
        onClose={onClose}
      />
      <div className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-loki-border px-5 py-2">
        <ViewerActions
          provider={provider}
          kind={kind}
          title={title}
          prepared={prepared}
          textContent={payload?.textContent ?? null}
          link={pick.link}
          zoomed={zoomed}
          mdMode={mdMode}
          touch={touch}
          onToggleZoom={() => setZoomed((z) => !z)}
          onMdMode={setMdMode}
          onError={setActionError}
        />
        {actionError && (
          <Meta negative wrap>
            {actionError}
          </Meta>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-loki-bg p-4">
        <ViewerStage
          loading={loading}
          error={error}
          payload={payload}
          providerLabel={PROVIDER_LABEL[provider]}
          link={pick.link}
          zoomed={zoomed}
          mdMode={mdMode}
          onToggleZoom={() => setZoomed((z) => !z)}
          touch={touch}
        />
      </div>
    </div>
  );
}

function ViewerTitle({
  title,
  showNav,
  canPrev,
  canNext,
  onPrev,
  onNext,
  touch,
}: {
  title: string;
  showNav: boolean;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  touch: boolean;
}) {
  return (
    <span className="flex items-center gap-2">
      {showNav && (
        <span className="flex flex-none items-center gap-1">
          <IconButton label="Previous" size={touch ? 36 : 24} disabled={!canPrev} onClick={onPrev}>
            <ChevronLeftIcon className="size-4" aria-hidden />
          </IconButton>
          <IconButton label="Next" size={touch ? 36 : 24} disabled={!canNext} onClick={onNext}>
            <ChevronRightIcon className="size-4" aria-hidden />
          </IconButton>
        </span>
      )}
      <span className="loki-truncate">{title}</span>
    </span>
  );
}

function ViewerActions({
  provider,
  kind,
  title,
  prepared,
  textContent,
  link,
  zoomed,
  mdMode,
  touch,
  onToggleZoom,
  onMdMode,
  onError,
}: {
  provider: AccountProvider;
  kind: OutsideViewerKind;
  title: string;
  prepared: PreparedOutsideFile | null;
  textContent: string | null;
  link?: string | null;
  zoomed: boolean;
  mdMode: MarkdownMode;
  touch: boolean;
  onToggleZoom: () => void;
  onMdMode: (next: MarkdownMode) => void;
  onError: (msg: string | null) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ViewerFormatControls
        kind={kind}
        prepared={prepared}
        textContent={textContent}
        zoomed={zoomed}
        mdMode={mdMode}
        touch={touch}
        onToggleZoom={onToggleZoom}
        onMdMode={onMdMode}
      />
      <ViewerFileControls provider={provider} title={title} prepared={prepared} link={link} touch={touch} onError={onError} />
    </div>
  );
}

function ViewerFormatControls({
  kind,
  prepared,
  textContent,
  zoomed,
  mdMode,
  touch,
  onToggleZoom,
  onMdMode,
}: {
  kind: OutsideViewerKind;
  prepared: PreparedOutsideFile | null;
  textContent: string | null;
  zoomed: boolean;
  mdMode: MarkdownMode;
  touch: boolean;
  onToggleZoom: () => void;
  onMdMode: (next: MarkdownMode) => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(t);
  }, [copied]);

  const copyText = async () => {
    if (textContent === null) return;
    try {
      await navigator.clipboard.writeText(textContent);
      setCopied(true);
    } catch {}
  };

  const showCopy = (kind === "markdown" || kind === "text") && textContent !== null;
  return (
    <>
      {kind === "image" && prepared && (
        <IconButton label={zoomed ? "Fit to Window" : "Actual Size"} size={touch ? 36 : 28} onClick={onToggleZoom}>
          {zoomed ? <ZoomOutIcon className="size-4" aria-hidden /> : <ZoomInIcon className="size-4" aria-hidden />}
        </IconButton>
      )}
      {kind === "markdown" && textContent !== null && <TabRow label="Markdown view" tabs={MARKDOWN_TABS} current={mdMode} onChange={onMdMode} />}
      {showCopy && (
        <IconButton label={copied ? "Copied" : "Copy"} size={touch ? 36 : 28} onClick={() => void copyText()}>
          {copied ? <CheckIcon className="size-4 text-loki-positive" aria-hidden /> : <CopyIcon className="size-4" aria-hidden />}
        </IconButton>
      )}
    </>
  );
}

function ViewerFileControls({
  provider,
  title,
  prepared,
  link,
  touch,
  onError,
}: {
  provider: AccountProvider;
  title: string;
  prepared: PreparedOutsideFile | null;
  link?: string | null;
  touch: boolean;
  onError: (msg: string | null) => void;
}) {
  const localPath = inDesktop ? (prepared?.local_path ?? null) : null;
  const runDesktop = (task: Promise<unknown>) => {
    onError(null);
    void task.catch((err: unknown) => onError(messageOf(err)));
  };

  return (
    <>
      {localPath && platform === "macos" && (
        <Button size={touch ? "touch" : "sm"} onClick={() => runDesktop(previewFile(localPath, title))}>
          <EyeIcon className="size-3.5" aria-hidden />
          Quick Look
        </Button>
      )}
      {localPath && (
        <Button size={touch ? "touch" : "sm"} onClick={() => runDesktop(openLocalFile(localPath))}>
          Open in App
        </Button>
      )}
      {localPath && (
        <Button size={touch ? "touch" : "sm"} onClick={() => runDesktop(saveLocalFile(localPath, title))}>
          <DownloadIcon className="size-3.5" aria-hidden />
          Save As
        </Button>
      )}
      {!localPath && prepared && (
        <a
          href={outsideFileUrl(prepared.key, { download: true })}
          download={title}
          className="inline-flex items-center gap-1 rounded-md border border-loki-control-border px-2 py-1 text-xs font-semibold text-loki-fg no-underline hover:bg-loki-hover"
        >
          <DownloadIcon className="size-3.5" aria-hidden />
          Download
        </a>
      )}
      {link && (
        <Button size={touch ? "touch" : "sm"} bare onClick={() => openExternal(link)}>
          <ExternalLinkIcon className="size-3.5" aria-hidden />
          {`Open in ${PROVIDER_LABEL[provider]}`}
        </Button>
      )}
    </>
  );
}

function ViewerStage({
  loading,
  error,
  payload,
  providerLabel,
  link,
  zoomed,
  mdMode,
  onToggleZoom,
  touch,
}: {
  loading: boolean;
  error: string | null;
  payload: LoadedPayload | null;
  providerLabel: string;
  link?: string | null;
  zoomed: boolean;
  mdMode: MarkdownMode;
  onToggleZoom: () => void;
  touch: boolean;
}) {
  if (loading) {
    return (
      <div className="flex h-full items-center justify-center py-8">
        <Meta>Loading attachment…</Meta>
      </div>
    );
  }
  if (error) {
    return (
      <div className="mx-auto flex max-w-xl flex-col items-start gap-3 py-6">
        <Meta negative wrap>
          {error}
        </Meta>
        {link && (
          <Button size={touch ? "touch" : "sm"} onClick={() => openExternal(link)}>
            {`Open in ${providerLabel}`}
          </Button>
        )}
      </div>
    );
  }
  if (!payload) return null;
  return <AttachmentBody payload={payload} zoomed={zoomed} mdMode={mdMode} onToggleZoom={onToggleZoom} touch={touch} />;
}

function AttachmentBody({
  payload,
  zoomed,
  mdMode,
  onToggleZoom,
  touch,
}: {
  payload: LoadedPayload;
  zoomed: boolean;
  mdMode: MarkdownMode;
  onToggleZoom: () => void;
  touch: boolean;
}) {
  const { prepared, kind, pdfBytes, textContent, tooBigForText } = payload;
  const url = outsideFileUrl(prepared.key);
  if (kind === "image") return <ImageBody name={prepared.name} url={url} zoomed={zoomed} onToggleZoom={onToggleZoom} />;
  if (kind === "pdf") return <PdfBody name={prepared.name} url={url} pdfBytes={pdfBytes} touch={touch} />;
  if (kind === "markdown" || kind === "text") {
    return <TextBody size={prepared.size} isMarkdown={kind === "markdown"} mdMode={mdMode} textContent={textContent} tooBig={tooBigForText} />;
  }
  if (kind === "audio") {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <audio controls src={url} className="w-full max-w-lg" />
      </div>
    );
  }
  if (kind === "video") {
    return (
      <div className="flex h-full items-center justify-center">
        <video controls src={url} className="max-h-full max-w-full rounded-md border border-loki-border" />
      </div>
    );
  }
  return <OtherBody prepared={prepared} />;
}

function ImageBody({ name, url, zoomed, onToggleZoom }: { name: string; url: string; zoomed: boolean; onToggleZoom: () => void }) {
  return (
    <div className={zoomed ? "flex min-h-full items-start justify-center" : "flex h-full items-center justify-center"}>
      <button
        type="button"
        onClick={onToggleZoom}
        aria-label={zoomed ? "Fit to Window" : "Actual Size"}
        className={zoomed ? "cursor-zoom-out border-none bg-transparent p-0" : "cursor-zoom-in border-none bg-transparent p-0"}
      >
        <img
          src={url}
          alt={name}
          className={
            zoomed ? "block max-w-none rounded-md border border-loki-border" : "block max-h-full max-w-full rounded-md border border-loki-border object-contain"
          }
        />
      </button>
    </div>
  );
}

function PdfBody({ name, url, pdfBytes, touch }: { name: string; url: string; pdfBytes: Blob | null; touch: boolean }) {
  const iframeRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe || !pdfBytes) return;
    const blobUrl = URL.createObjectURL(pdfBytes);
    iframe.src = blobUrl;
    return () => {
      iframe.removeAttribute("src");
      URL.revokeObjectURL(blobUrl);
    };
  }, [pdfBytes]);

  return (
    <div className="flex h-full flex-col gap-3">
      {touch && (
        <div className="flex flex-none items-center justify-between gap-2 rounded-lg border border-loki-border bg-loki-panel px-3 py-2">
          <Meta>If the PDF does not scroll cleanly here, open it directly.</Meta>
          <a href={url} target="_blank" rel="noopener noreferrer" className="flex-none text-xs font-semibold text-loki-accent no-underline">
            Open PDF
          </a>
        </div>
      )}
      {/* Chromium/Electron's built-in PDF viewer refuses to render inside a sandboxed iframe; pdfBytes is forced to application/pdf and /outside-files serves default-src 'none'; sandbox. */}
      {pdfBytes && <iframe ref={iframeRef} title={name} className="min-h-96 w-full flex-1 rounded-md border border-loki-border bg-loki-panel" />}
    </div>
  );
}

function TextBody({
  size,
  isMarkdown,
  mdMode,
  textContent,
  tooBig,
}: {
  size: number;
  isMarkdown: boolean;
  mdMode: MarkdownMode;
  textContent: string | null;
  tooBig: boolean;
}) {
  if (tooBig) {
    return (
      <div className="mx-auto flex max-w-xl flex-col items-start gap-2 py-6">
        <Meta wrap>This file is too large to display inline ({fileSize(size)}). Use Open in App or Save As above.</Meta>
      </div>
    );
  }
  if (isMarkdown && mdMode === "preview") {
    return (
      <div className="loki-md mx-auto max-w-3xl">
        <LokiMarkdown>{textContent ?? ""}</LokiMarkdown>
      </div>
    );
  }
  return (
    <pre className="loki-mono m-0 mx-auto max-w-4xl overflow-x-auto whitespace-pre-wrap wrap-anywhere rounded-lg border border-loki-border bg-loki-well p-4 text-xs leading-relaxed text-loki-fg">
      {textContent ?? ""}
    </pre>
  );
}

function OtherBody({ prepared }: { prepared: PreparedOutsideFile }) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 py-8 text-center">
      <div className="flex size-12 items-center justify-center rounded-xl border border-loki-border bg-loki-panel text-loki-muted">
        <FileIcon className="size-6" aria-hidden />
      </div>
      <div className="text-sm font-semibold text-loki-fg">{prepared.name}</div>
      <Meta wrap>
        {`${fileSize(prepared.size)} · ${prepared.mime_type}. Preview isn't available inline for this format; use the actions above to open or save it.`}
      </Meta>
    </div>
  );
}
