import { useEffect, useEffectEvent, useRef, useState } from "react";
import { CheckIcon, CopyIcon, DownloadIcon, ExternalLinkIcon, EyeIcon, FileIcon, FolderOpenIcon, ZoomInIcon, ZoomOutIcon } from "lucide-react";
import { messageOf } from "../../../core/errors.ts";
import { Button, IconButton, Meta, TabRow, type Tab } from "../components";
import { openLocalFile, previewFile, revealItemInDir, saveLocalFile } from "../shell/desktop";
import { inDesktop, openExternal, outsideFileUrl, platform } from "../workspace/env";
import { fileSize } from "./attachments";
import { LokiMarkdown } from "./markdown";

export type FilePreviewKind = "image" | "pdf" | "markdown" | "text" | "audio" | "video" | "other";

export type MarkdownMode = "preview" | "source";

export const MARKDOWN_TABS: ReadonlyArray<Tab<MarkdownMode>> = [
  { id: "preview", label: "Preview" },
  { id: "source", label: "Source" },
];

export const TEXT_VIEW_MAX_BYTES = 2 * 1024 * 1024;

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

function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

export function viewerKindOf(mimeType: string | null | undefined, name: string): FilePreviewKind {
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

export function ImagePreview({ name, url, zoomed, onToggleZoom }: { name: string; url: string; zoomed: boolean; onToggleZoom: () => void }) {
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

function PdfFrame({ name, pdfBytes }: { name: string; pdfBytes: Blob }) {
  const iframeRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    const blobUrl = URL.createObjectURL(pdfBytes);
    iframe.src = blobUrl;
    return () => {
      iframe.removeAttribute("src");
      URL.revokeObjectURL(blobUrl);
    };
  }, [pdfBytes]);

  return (
    /* Chromium/Electron's built-in PDF viewer refuses to render inside a sandboxed iframe; pdfBytes is forced to application/pdf and /outside-files serves default-src 'none'. */
    <iframe ref={iframeRef} title={name} className="min-h-96 w-full flex-1 rounded-md border border-loki-border bg-loki-panel" />
  );
}

export function PdfPreview({ name, url, touch = false }: { name: string; url: string; touch?: boolean }) {
  const [state, setState] = useState<{ loading: boolean; error: string | null; pdfBytes: Blob | null }>({
    loading: true,
    error: null,
    pdfBytes: null,
  });

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    void fetch(url, { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`Could not load PDF (${String(r.status)})`);
        return r.blob();
      })
      .then((blob) => {
        if (!cancelled) setState({ loading: false, error: null, pdfBytes: new Blob([blob], { type: "application/pdf" }) });
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ loading: false, error: messageOf(err), pdfBytes: null });
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [url]);

  return (
    <div data-pdf-preview="true" className="flex h-full flex-col gap-3">
      {touch && (
        <div className="flex flex-none items-center justify-between gap-2 rounded-lg border border-loki-border bg-loki-panel px-3 py-2">
          <Meta>If the PDF does not scroll cleanly here, open it directly.</Meta>
          <a href={url} target="_blank" rel="noopener noreferrer" className="flex-none text-xs font-semibold text-loki-accent no-underline">
            Open PDF
          </a>
        </div>
      )}
      {state.loading && (
        <div className="flex h-full items-center justify-center py-8">
          <Meta>Loading PDF…</Meta>
        </div>
      )}
      {!state.loading && state.error && (
        <div className="mx-auto flex max-w-xl flex-col items-start gap-2 py-6">
          <Meta negative wrap>
            {state.error}
          </Meta>
        </div>
      )}
      {!state.loading && !state.error && state.pdfBytes && <PdfFrame name={name} pdfBytes={state.pdfBytes} />}
    </div>
  );
}

export function AudioPreview({ url }: { url: string }) {
  return (
    <div className="flex h-full items-center justify-center p-4">
      <audio controls src={url} className="w-full max-w-lg" />
    </div>
  );
}

export function VideoPreview({ url }: { url: string }) {
  return (
    <div className="flex h-full items-center justify-center">
      <video controls src={url} className="max-h-full max-w-full rounded-md border border-loki-border" />
    </div>
  );
}

export function TextPreview({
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
        <Meta wrap>This file is too large to display inline ({fileSize(size)}). Use the actions above to open or save it.</Meta>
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

export function RemoteTextPreview({
  url,
  size,
  isMarkdown,
  mdMode,
  onLoaded,
}: {
  url: string;
  size: number;
  isMarkdown: boolean;
  mdMode: MarkdownMode;
  onLoaded?: (text: string) => void;
}) {
  const tooBig = size > TEXT_VIEW_MAX_BYTES;
  const [state, setState] = useState<{ loading: boolean; error: string | null; text: string | null }>({
    loading: !tooBig,
    error: null,
    text: null,
  });

  const notifyLoaded = useEffectEvent((text: string) => {
    onLoaded?.(text);
  });

  useEffect(() => {
    if (tooBig) return;
    let cancelled = false;
    const controller = new AbortController();

    void fetch(url, { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`Could not load file (${String(r.status)})`);
        return r.text();
      })
      .then((text) => {
        if (cancelled) return;
        setState({ loading: false, error: null, text });
        notifyLoaded(text);
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ loading: false, error: messageOf(err), text: null });
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [url, tooBig]);

  if (tooBig) return <TextPreview size={size} isMarkdown={isMarkdown} mdMode={mdMode} textContent={null} tooBig />;
  if (state.loading) {
    return (
      <div className="flex h-full items-center justify-center py-8">
        <Meta>Loading file…</Meta>
      </div>
    );
  }
  if (state.error) {
    return (
      <div className="mx-auto flex max-w-xl flex-col items-start gap-2 py-6">
        <Meta negative wrap>
          {state.error}
        </Meta>
      </div>
    );
  }
  return <TextPreview size={size} isMarkdown={isMarkdown} mdMode={mdMode} textContent={state.text} tooBig={false} />;
}

export function OtherPreview({ name, size, mimeType }: { name: string; size: number; mimeType: string }) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 py-8 text-center">
      <div className="flex size-12 items-center justify-center rounded-xl border border-loki-border bg-loki-panel text-loki-muted">
        <FileIcon className="size-6" aria-hidden />
      </div>
      <div className="text-sm font-semibold text-loki-fg">{name}</div>
      <Meta wrap>{`${fileSize(size)} · ${mimeType}. Preview isn't available inline for this format; use the actions above to open or save it.`}</Meta>
    </div>
  );
}

export function StagedFilePreview({
  fileKey,
  name,
  mimeType,
  size,
  zoomed,
  mdMode,
  touch = false,
  onToggleZoom,
  onTextLoaded,
}: {
  fileKey: string;
  name: string;
  mimeType: string;
  size: number;
  zoomed: boolean;
  mdMode: MarkdownMode;
  touch?: boolean;
  onToggleZoom: () => void;
  onTextLoaded?: (text: string) => void;
}) {
  const kind = viewerKindOf(mimeType, name);
  const url = outsideFileUrl(fileKey);
  if (kind === "image") return <ImagePreview name={name} url={url} zoomed={zoomed} onToggleZoom={onToggleZoom} />;
  if (kind === "pdf") return <PdfPreview key={url} name={name} url={url} touch={touch} />;
  if (kind === "markdown" || kind === "text") {
    return <RemoteTextPreview key={url} url={url} size={size} isMarkdown={kind === "markdown"} mdMode={mdMode} onLoaded={onTextLoaded} />;
  }
  if (kind === "audio") return <AudioPreview url={url} />;
  if (kind === "video") return <VideoPreview url={url} />;
  return <OtherPreview name={name} size={size} mimeType={mimeType} />;
}

export function FileFormatControls({
  kind,
  hasFile,
  textContent,
  zoomed,
  mdMode,
  touch = false,
  onToggleZoom,
  onMdMode,
}: {
  kind: FilePreviewKind;
  hasFile: boolean;
  textContent: string | null;
  zoomed: boolean;
  mdMode: MarkdownMode;
  touch?: boolean;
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
      {kind === "image" && hasFile && (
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

function DesktopFileActions({
  localPath,
  title,
  allowSaveAs,
  size,
  onRun,
}: {
  localPath: string;
  title: string;
  allowSaveAs: boolean;
  size: "touch" | "sm";
  onRun: (task: Promise<unknown>) => void;
}) {
  return (
    <>
      {platform === "macos" && (
        <Button size={size} onClick={() => onRun(previewFile(localPath, title))}>
          <EyeIcon className="size-3.5" aria-hidden />
          Quick Look
        </Button>
      )}
      <Button size={size} onClick={() => onRun(openLocalFile(localPath))}>
        Open in App
      </Button>
      {allowSaveAs && (
        <Button size={size} onClick={() => onRun(saveLocalFile(localPath, title))}>
          <DownloadIcon className="size-3.5" aria-hidden />
          Save As
        </Button>
      )}
    </>
  );
}

export function FileActionControls({
  title,
  fileKey,
  stagedPath,
  allowSaveAs = false,
  showInFolderPath,
  externalLink,
  externalLabel,
  touch = false,
  onError,
}: {
  title: string;
  fileKey?: string | null;
  stagedPath?: string | null;
  allowSaveAs?: boolean;
  showInFolderPath?: string | null;
  externalLink?: string | null;
  externalLabel?: string;
  touch?: boolean;
  onError: (msg: string | null) => void;
}) {
  const localPath = inDesktop ? (stagedPath ?? null) : null;
  const buttonSize = touch ? "touch" : "sm";
  const runDesktop = (task: Promise<unknown>) => {
    onError(null);
    void task.catch((err: unknown) => onError(messageOf(err)));
  };

  return (
    <>
      {localPath && <DesktopFileActions localPath={localPath} title={title} allowSaveAs={allowSaveAs} size={buttonSize} onRun={runDesktop} />}
      {inDesktop && showInFolderPath && (
        <Button size={buttonSize} onClick={() => runDesktop(revealItemInDir(showInFolderPath))}>
          <FolderOpenIcon className="size-3.5" aria-hidden />
          Show in Folder
        </Button>
      )}
      {!localPath && fileKey && (
        <a
          href={outsideFileUrl(fileKey, { download: true })}
          download={title}
          className="inline-flex items-center gap-1 rounded-md border border-loki-control-border px-2 py-1 text-xs font-semibold text-loki-fg no-underline hover:bg-loki-hover"
        >
          <DownloadIcon className="size-3.5" aria-hidden />
          Download
        </a>
      )}
      {externalLink && externalLabel && (
        <Button size={buttonSize} bare onClick={() => openExternal(externalLink)}>
          <ExternalLinkIcon className="size-3.5" aria-hidden />
          {externalLabel}
        </Button>
      )}
    </>
  );
}
