import { useCallback, useEffect, useState } from "react";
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
  blobUrl: string | null;
  textContent: string | null;
  tooBigForText: boolean;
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
  const kind = viewerKindOf(pick.mime_type, pick.name);
  const isImageLightbox = kind === "image";
  const width = touch ? undefined : isImageLightbox ? "min(1040px, 92vw)" : "min(820px, 60vw)";
  const height = touch ? undefined : isImageLightbox ? "88vh" : "100vh";
  const placement = touch ? "bottom" : isImageLightbox ? "top" : "right";

  return (
    <Sheet label={pick.name} onClose={onClose} placement={placement} width={width} height={height} style={touch ? { height: "88vh" } : undefined}>
      <OutsideAttachmentViewerContent key={`${pick.attachment_id}:${pick.message_id ?? ""}:${pick.part ?? ""}`} {...props} />
    </Sheet>
  );
}

const isAborted = (signal: AbortSignal): boolean => signal.aborted;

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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [payload, setPayload] = useState<LoadedPayload | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [mdMode, setMdMode] = useState<MarkdownMode>("preview");
  const [copied, setCopied] = useState(false);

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
    const controller = new AbortController();
    let madeBlob: string | null = null;

    void (async () => {
      try {
        const res = await prepare({
          attachment_id: pick.attachment_id,
          message_id: pick.message_id ?? null,
          part: pick.part ?? null,
          name: pick.name,
        });
        if (isAborted(controller.signal)) return;
        if (typeof res === "string") {
          setError(res);
          setLoading(false);
          return;
        }
        const kind = viewerKindOf(res.mime_type, res.name);
        if (kind === "other" && inDesktop && platform === "macos" && res.local_path) {
          try {
            const ql = await previewFile(res.local_path, res.name);
            if (isAborted(controller.signal)) return;
            if (ql.supported) {
              onClose();
              return;
            }
          } catch {}
        }
        let blobUrl: string | null = null;
        let textContent: string | null = null;
        let tooBigForText = false;
        if (kind === "pdf") {
          const r = await fetch(outsideFileUrl(res.key), { signal: controller.signal });
          if (!r.ok) throw new Error(`Could not load PDF (${String(r.status)})`);
          const blob = await r.blob();
          if (isAborted(controller.signal)) return;
          madeBlob = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
          blobUrl = madeBlob;
        } else if (kind === "markdown" || kind === "text") {
          if (res.size > TEXT_VIEW_MAX_BYTES) {
            tooBigForText = true;
          } else {
            const r = await fetch(outsideFileUrl(res.key), { signal: controller.signal });
            if (!r.ok) throw new Error(`Could not load file (${String(r.status)})`);
            textContent = await r.text();
            if (isAborted(controller.signal)) return;
          }
        }
        setPayload({ prepared: res, kind, blobUrl, textContent, tooBigForText });
        setLoading(false);
      } catch (err) {
        if (isAborted(controller.signal)) return;
        setError(messageOf(err));
        setLoading(false);
      }
    })();

    return () => {
      controller.abort();
      if (madeBlob) URL.revokeObjectURL(madeBlob);
    };
  }, [pick.attachment_id, pick.message_id, pick.part, pick.name, prepare, onClose]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(t);
  }, [copied]);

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
  const localPath = inDesktop ? (prepared?.local_path ?? null) : null;
  const providerLabel = PROVIDER_LABEL[provider];

  const handleQuickLook = () => {
    if (!localPath) return;
    setActionError(null);
    void previewFile(localPath, title).catch((err: unknown) => setActionError(messageOf(err)));
  };

  const handleOpenInApp = () => {
    if (!localPath) return;
    setActionError(null);
    void openLocalFile(localPath).catch((err: unknown) => setActionError(messageOf(err)));
  };

  const handleSaveAs = () => {
    if (!localPath) return;
    setActionError(null);
    void saveLocalFile(localPath, title).catch((err: unknown) => setActionError(messageOf(err)));
  };

  const handleCopy = async () => {
    if (payload?.textContent == null) return;
    try {
      await navigator.clipboard.writeText(payload.textContent);
      setCopied(true);
    } catch {}
  };

  const actions = (
    <div className="flex flex-wrap items-center gap-2">
      {kind === "image" && prepared && (
        <IconButton label={zoomed ? "Fit to Window" : "Actual Size"} size={touch ? 36 : 28} onClick={() => setZoomed((z) => !z)}>
          {zoomed ? <ZoomOutIcon className="size-4" aria-hidden /> : <ZoomInIcon className="size-4" aria-hidden />}
        </IconButton>
      )}
      {kind === "markdown" && payload?.textContent != null && <TabRow label="Markdown view" tabs={MARKDOWN_TABS} current={mdMode} onChange={setMdMode} />}
      {(kind === "markdown" || kind === "text") && payload?.textContent != null && (
        <IconButton label={copied ? "Copied" : "Copy"} size={touch ? 36 : 28} onClick={() => void handleCopy()}>
          {copied ? <CheckIcon className="size-4 text-loki-positive" aria-hidden /> : <CopyIcon className="size-4" aria-hidden />}
        </IconButton>
      )}
      {localPath && platform === "macos" && (
        <Button size={touch ? "touch" : "sm"} onClick={handleQuickLook}>
          <EyeIcon className="size-3.5" aria-hidden />
          Quick Look
        </Button>
      )}
      {localPath && (
        <Button size={touch ? "touch" : "sm"} onClick={handleOpenInApp}>
          Open in App
        </Button>
      )}
      {localPath ? (
        <Button size={touch ? "touch" : "sm"} onClick={handleSaveAs}>
          <DownloadIcon className="size-3.5" aria-hidden />
          Save As
        </Button>
      ) : (
        prepared && (
          <a
            href={outsideFileUrl(prepared.key, { download: true })}
            download={title}
            className="inline-flex items-center gap-1 rounded-md border border-loki-control-border px-2 py-1 text-xs font-semibold text-loki-fg no-underline hover:bg-loki-hover"
          >
            <DownloadIcon className="size-3.5" aria-hidden />
            Download
          </a>
        )
      )}
      {pick.link && (
        <Button size={touch ? "touch" : "sm"} bare onClick={() => openExternal(pick.link ?? "")}>
          <ExternalLinkIcon className="size-3.5" aria-hidden />
          {`Open in ${providerLabel}`}
        </Button>
      )}
    </div>
  );

  const noteParts = [sizeValue !== null ? fileSize(sizeValue) : null, prepared?.mime_type ?? pick.mime_type ?? null].filter(Boolean);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SheetHeader
        title={
          <span className="flex items-center gap-2">
            {all.length > 1 && index >= 0 && (
              <span className="flex flex-none items-center gap-1">
                <IconButton label="Previous" size={touch ? 36 : 24} disabled={!canPrev} onClick={goPrev}>
                  <ChevronLeftIcon className="size-4" aria-hidden />
                </IconButton>
                <IconButton label="Next" size={touch ? 36 : 24} disabled={!canNext} onClick={goNext}>
                  <ChevronRightIcon className="size-4" aria-hidden />
                </IconButton>
              </span>
            )}
            <span className="loki-truncate">{title}</span>
          </span>
        }
        note={noteParts.length ? noteParts.join(" · ") : undefined}
        onClose={onClose}
      />
      <div className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-loki-border px-5 py-2">
        {actions}
        {actionError && (
          <Meta negative wrap>
            {actionError}
          </Meta>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-loki-bg p-4">
        {loading && (
          <div className="flex h-full items-center justify-center py-8">
            <Meta>Loading attachment…</Meta>
          </div>
        )}
        {!loading && error && (
          <div className="mx-auto flex max-w-xl flex-col items-start gap-3 py-6">
            <Meta negative wrap>
              {error}
            </Meta>
            {pick.link && (
              <Button size={touch ? "touch" : "sm"} onClick={() => openExternal(pick.link ?? "")}>
                {`Open in ${providerLabel}`}
              </Button>
            )}
          </div>
        )}
        {!loading && !error && payload && (
          <AttachmentBody payload={payload} zoomed={zoomed} mdMode={mdMode} onToggleZoom={() => setZoomed((z) => !z)} touch={touch} />
        )}
      </div>
    </div>
  );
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
  const { prepared, kind, blobUrl, textContent, tooBigForText } = payload;
  const url = outsideFileUrl(prepared.key);
  switch (kind) {
    case "image":
      return (
        <div className={zoomed ? "flex min-h-full items-start justify-center" : "flex h-full items-center justify-center"}>
          <img
            src={url}
            alt={prepared.name}
            onClick={onToggleZoom}
            className={
              zoomed
                ? "max-w-none cursor-zoom-out rounded-md border border-loki-border"
                : "max-h-full max-w-full cursor-zoom-in rounded-md border border-loki-border object-contain"
            }
          />
        </div>
      );
    case "pdf":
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
          {blobUrl && <iframe title={prepared.name} src={blobUrl} className="min-h-96 w-full flex-1 rounded-md border border-loki-border bg-loki-panel" />}
        </div>
      );
    case "markdown":
    case "text":
      if (tooBigForText) {
        return (
          <div className="mx-auto flex max-w-xl flex-col items-start gap-2 py-6">
            <Meta wrap>This file is too large to display inline ({fileSize(prepared.size)}). Use Open in App or Save As above.</Meta>
          </div>
        );
      }
      if (kind === "markdown" && mdMode === "preview") {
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
    case "audio":
      return (
        <div className="flex h-full items-center justify-center p-4">
          <audio controls src={url} className="w-full max-w-lg" />
        </div>
      );
    case "video":
      return (
        <div className="flex h-full items-center justify-center">
          <video controls src={url} className="max-h-full max-w-full rounded-md border border-loki-border" />
        </div>
      );
    case "other":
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
}
