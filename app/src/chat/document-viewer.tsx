import {
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, CopyIcon, FileTextIcon, FolderOpenIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { parseDocumentAnchor, parseDocumentHref, resolveRelativeDocumentLink, slugifyHeading, type DocumentAnchor } from "../../../core/document-links.ts";
import type { Replies } from "../../../core/frames.ts";
import { Button, IconButton, Meta, Sheet, TabRow, type Tab } from "../components";
import { stripFrontmatter } from "../shared/agent-model";
import { revealItemInDir } from "../shell/desktop";
import { inDesktop } from "../workspace/env";
import { fileSize } from "./attachments";
import { OpenDocument, type ChatFileResult, type DocumentTarget } from "./document-context";
import { lokiUrlTransform, MarkdownImage } from "./markdown-image";

type ViewMode = "preview" | "source";

const VIEW_TABS: ReadonlyArray<Tab<ViewMode>> = [
  { id: "preview", label: "Preview" },
  { id: "source", label: "Source" },
];

const REMARK_PLUGINS = [remarkGfm];

function textOfChildren(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(textOfChildren).join("");
  if (isValidElement<{ children?: ReactNode }>(children)) return textOfChildren(children.props.children);
  return "";
}

function makeHeading(Tag: "h1" | "h2" | "h3" | "h4" | "h5" | "h6") {
  return function Heading({ children, id, className }: HTMLAttributes<HTMLHeadingElement>) {
    const slug = id ?? slugifyHeading(textOfChildren(children));
    return (
      <Tag id={slug || undefined} className={className}>
        {children}
      </Tag>
    );
  };
}

function ViewerLink({ href, children, title, className }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const openDocument = useContext(OpenDocument);
  if (href && openDocument) {
    const parsed = parseDocumentHref(href);
    const trimmed = href.trim();
    if (parsed || trimmed.startsWith("#")) {
      return (
        <a
          href={href}
          data-doc-link="true"
          title={title ?? parsed?.path}
          className={parsed ? (className ? `inline-flex items-center gap-1 ${className}` : "inline-flex items-center gap-1") : className}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const label = typeof children === "string" ? children : null;
            openDocument(parsed ? { path: parsed.path, anchor: parsed.anchor, label } : { path: trimmed, anchor: trimmed.slice(1), label });
          }}
        >
          {parsed && <FileTextIcon className="size-3.5 flex-none" aria-hidden="true" />}
          {children}
        </a>
      );
    }
  }
  return (
    <a href={href} title={title} className={className} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

const VIEWER_COMPONENTS: Components = {
  img: MarkdownImage,
  a: ViewerLink,
  h1: makeHeading("h1"),
  h2: makeHeading("h2"),
  h3: makeHeading("h3"),
  h4: makeHeading("h4"),
  h5: makeHeading("h5"),
  h6: makeHeading("h6"),
};

export interface DocumentViewerSheetProps {
  agentId: string;
  conversationId: string;
  target: DocumentTarget;
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  onNavigate: (target: DocumentTarget) => void;
  onClose: () => void;
  readFile: (agentId: string, conversationId: string, path: string) => Promise<ChatFileResult>;
  refreshSignal?: number | string;
  touch?: boolean;
  initialResult?: ChatFileResult;
}

export function DocumentViewerSheet(props: DocumentViewerSheetProps) {
  const fallbackName = props.target.label?.trim() || props.target.path.split(/[\\/]/).pop() || "Document";
  return (
    <Sheet
      label={fallbackName}
      onClose={props.onClose}
      placement={props.touch ? "bottom" : "top"}
      width={props.touch ? undefined : "min(960px, calc(100vw - 64px))"}
      height={props.touch ? undefined : "86vh"}
      top={props.touch ? undefined : "5vh"}
      style={props.touch ? { height: "88vh" } : undefined}
    >
      <DocumentViewerContent key={`${props.agentId}:${props.conversationId}:${props.target.path}`} {...props} fallbackName={fallbackName} />
    </Sheet>
  );
}

interface LoadState {
  file: Replies["chat_file"] | null;
  error: string | null;
  loading: boolean;
}

function DocumentViewerContent({
  agentId,
  conversationId,
  target,
  fallbackName,
  canBack,
  canForward,
  onBack,
  onForward,
  onNavigate,
  onClose,
  readFile,
  refreshSignal = 0,
  touch = false,
  initialResult,
}: DocumentViewerSheetProps & { fallbackName: string }) {
  const [loaded, setLoaded] = useState<LoadState>(() =>
    initialResult
      ? initialResult.ok
        ? { file: initialResult.file, error: null, loading: false }
        : { file: null, error: initialResult.error, loading: false }
      : { file: null, error: null, loading: true },
  );
  const [reloadTick, setReloadTick] = useState(0);
  const [modeOverride, setModeOverride] = useState<ViewMode | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const loadedFileRef = useRef<Replies["chat_file"] | null>(loaded.file);

  useEffect(() => {
    if (initialResult) return;
    let cancelled = false;
    void readFile(agentId, conversationId, target.path).then((res) => {
      if (cancelled) return;
      const prevFile = loadedFileRef.current;
      if (res.ok) {
        const changed = prevFile !== null && (prevFile.content !== res.file.content || prevFile.mtime_ms !== res.file.mtime_ms);
        loadedFileRef.current = res.file;
        setLoaded({ file: res.file, error: null, loading: false });
        if (changed) setUpdatedAt(Date.now());
      } else if (!prevFile) {
        setLoaded({ file: null, error: res.error, loading: false });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [agentId, conversationId, target.path, reloadTick, refreshSignal, readFile, initialResult]);

  useEffect(() => {
    if (!updatedAt) return;
    const timer = setTimeout(() => setUpdatedAt(null), 4000);
    return () => clearTimeout(timer);
  }, [updatedAt]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(timer);
  }, [copied]);

  const file = loaded.file;
  const parsedAnchor: DocumentAnchor | null = useMemo(() => parseDocumentAnchor(target.anchor), [target.anchor]);
  const defaultMode: ViewMode = file?.kind === "markdown" ? (parsedAnchor?.kind === "lines" ? "source" : "preview") : "source";
  const mode: ViewMode = file?.kind === "markdown" ? (modeOverride ?? defaultMode) : "source";

  const scrollToHeading = useCallback((slug: string) => {
    const root = bodyRef.current;
    if (!root) return;
    const normalized = slugifyHeading(slug);
    const headings = Array.from(root.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"));
    const match = headings.find((el) => el.id === normalized || el.id === slug);
    match?.scrollIntoView({ block: "start" });
  }, []);

  useEffect(() => {
    const root = bodyRef.current;
    if (!root || !file || file.content === null || !parsedAnchor) return;
    if (parsedAnchor.kind === "lines" && mode === "source") {
      root.querySelector<HTMLElement>(`[data-line="${parsedAnchor.start}"]`)?.scrollIntoView({ block: "center" });
    } else if (parsedAnchor.kind === "heading" && mode === "preview") {
      scrollToHeading(parsedAnchor.slug);
    }
  }, [file, parsedAnchor, mode, scrollToHeading]);

  const openFromViewer = useCallback(
    (next: DocumentTarget) => {
      if (!file) {
        onNavigate(next);
        return;
      }
      const raw = next.path.startsWith("#") ? next.path : next.anchor ? `${next.path}#${next.anchor}` : next.path;
      const resolved = resolveRelativeDocumentLink(file.resolved_path, raw);
      if (!resolved) return;
      if ("kind" in resolved) {
        scrollToHeading(resolved.anchor);
        return;
      }
      onNavigate({ path: resolved.path, anchor: resolved.anchor, label: next.label ?? null });
    },
    [file, onNavigate, scrollToHeading],
  );

  const refresh = () => {
    setLoaded((prev) => ({ ...prev, loading: prev.file === null, error: null }));
    setReloadTick((n) => n + 1);
  };

  const copy = async () => {
    if (file?.content == null) return;
    try {
      await navigator.clipboard.writeText(file.content);
      setCopied(true);
    } catch {}
  };

  const reveal = () => {
    if (!file?.resolved_path) return;
    void revealItemInDir(file.resolved_path).catch((err: unknown) => console.warn("loki: reveal file", err));
  };

  const title = file?.name ?? fallbackName;
  const showNav = canBack || canForward;
  const lineAnchor = parsedAnchor?.kind === "lines" ? parsedAnchor : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-none flex-wrap items-center justify-between gap-3 border-b border-loki-border px-5 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {showNav && (
            <div className="flex flex-none items-center gap-1">
              <IconButton label="Back" size={28} disabled={!canBack} onClick={onBack}>
                <ArrowLeftIcon className="size-4" aria-hidden />
              </IconButton>
              <IconButton label="Forward" size={28} disabled={!canForward} onClick={onForward}>
                <ArrowRightIcon className="size-4" aria-hidden />
              </IconButton>
            </div>
          )}
          <div className="min-w-0 flex-1">
            <h2 className="m-0 loki-truncate text-base font-semibold text-loki-fg">{title}</h2>
            <div className="loki-meta flex flex-wrap items-center gap-2">
              <span className="loki-mono loki-truncate">{file?.display_path ?? target.path}</span>
              {file && <span className="flex-none">· {fileSize(file.size)}</span>}
              {updatedAt !== null && <span className="flex-none text-loki-accent">· Updated</span>}
            </div>
          </div>
        </div>
        <div className="flex flex-none items-center gap-2">
          {file?.kind === "markdown" && <TabRow label="Document view" tabs={VIEW_TABS} current={mode} onChange={setModeOverride} />}
          <IconButton label="Refresh" size={touch ? 36 : 28} onClick={refresh}>
            <RefreshCwIcon className="size-4" aria-hidden />
          </IconButton>
          {file?.content != null && (
            <IconButton label={copied ? "Copied" : "Copy"} size={touch ? 36 : 28} onClick={() => void copy()}>
              {copied ? <CheckIcon className="size-4 text-loki-positive" aria-hidden /> : <CopyIcon className="size-4" aria-hidden />}
            </IconButton>
          )}
          {inDesktop && file?.resolved_path && (
            <IconButton label="Show in Folder" size={28} onClick={reveal}>
              <FolderOpenIcon className="size-4" aria-hidden />
            </IconButton>
          )}
          <IconButton label="Close" size={touch ? 36 : 28} onClick={onClose}>
            <XIcon className="size-4" aria-hidden />
          </IconButton>
        </div>
      </header>

      <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto bg-loki-bg px-6 py-5">
        {loaded.loading && !file && (
          <div className="mx-auto max-w-3xl py-6">
            <Meta>Loading…</Meta>
          </div>
        )}
        {!loaded.loading && loaded.error && !file && (
          <div className="mx-auto flex max-w-3xl flex-col items-start gap-3 py-6">
            <Meta negative wrap>
              {loaded.error}
            </Meta>
            <Button size="sm" onClick={refresh}>
              Retry
            </Button>
          </div>
        )}
        {file && file.kind === "binary" && (
          <div className="mx-auto flex max-w-3xl flex-col items-start gap-3 py-6">
            <Meta wrap>{file.reason ?? "Preview for this file type isn't supported yet."}</Meta>
            {inDesktop && (
              <Button size="sm" onClick={reveal}>
                Show in Folder
              </Button>
            )}
          </div>
        )}
        {file && file.content !== null && (
          <>
            {file.truncated && (
              <div className="mx-auto mb-4 max-w-3xl rounded-lg border border-loki-border bg-loki-panel px-3 py-2">
                <Meta>Showing the first 1 MB of this file.</Meta>
              </div>
            )}
            {mode === "preview" && file.kind === "markdown" ? (
              <OpenDocument.Provider value={openFromViewer}>
                <div className="loki-md mx-auto max-w-3xl">
                  <Markdown remarkPlugins={REMARK_PLUGINS} urlTransform={lokiUrlTransform} components={VIEWER_COMPONENTS}>
                    {stripFrontmatter(file.content)}
                  </Markdown>
                </div>
              </OpenDocument.Provider>
            ) : (
              <SourceLines content={file.content} highlight={lineAnchor} />
            )}
          </>
        )}
      </div>
    </div>
  );
}

function SourceLines({ content, highlight }: { content: string; highlight: Extract<DocumentAnchor, { kind: "lines" }> | null }) {
  const lines = useMemo(() => content.split(/\r\n|\n/), [content]);
  return (
    <div
      data-doc-source="true"
      className="loki-mono mx-auto max-w-4xl overflow-x-auto rounded-lg border border-loki-border bg-loki-well py-2 text-xs leading-relaxed"
    >
      {lines.map((line, idx) => {
        const lineNumber = idx + 1;
        const active = highlight !== null && lineNumber >= highlight.start && lineNumber <= highlight.end;
        return (
          <div
            key={lineNumber}
            data-line={lineNumber}
            data-highlighted={active ? "true" : undefined}
            className={active ? "grid grid-cols-[3.5rem_minmax(0,1fr)] gap-3 bg-loki-brass-soft px-3" : "grid grid-cols-[3.5rem_minmax(0,1fr)] gap-3 px-3"}
          >
            <span aria-hidden="true" className="select-none text-right text-loki-muted tabular-nums">
              {lineNumber}
            </span>
            <span className="whitespace-pre-wrap wrap-anywhere text-loki-fg">{line || " "}</span>
          </div>
        );
      })}
    </div>
  );
}
