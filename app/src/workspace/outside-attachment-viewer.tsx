import { useCallback, useEffect, useEffectEvent, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type { AccountProvider, JiraCardTicket, OutsideMessage, PreparedOutsideFile } from "../../../core/frame-types.ts";
import { messageOf } from "../../../core/errors.ts";
import { FileActionControls, FileFormatControls, StagedFilePreview, viewerKindOf, type FilePreviewKind, type MarkdownMode } from "../chat/file-preview";
import { Button, IconButton, Meta, Sheet, SheetHeader } from "../components";
import { previewFile } from "../shell/desktop";
import { inDesktop, openExternal, platform } from "./env";
import { fileSize } from "./mail-thread";
import type { OutsideAttachmentPick } from "./outside-attachment-context";

export type OutsideViewerKind = FilePreviewKind;
export { viewerKindOf };

const PROVIDER_LABEL: Record<AccountProvider, string> = {
  gmail: "Gmail",
  slack: "Slack",
  jira: "Jira",
};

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

type PrepareOutcome = { kind: "error"; message: string } | { kind: "quicklooked" } | { kind: "ready"; prepared: PreparedOutsideFile };

async function prepareAttachment(
  input: { attachment_id: string; message_id: string | null; part: string | null; name: string },
  prepare: PrepareAttachmentFn,
): Promise<PrepareOutcome> {
  const res = await prepare(input);
  if (typeof res === "string") return { kind: "error", message: res };
  const viewerKind = viewerKindOf(res.mime_type, res.name);
  if (viewerKind === "other" && inDesktop && platform === "macos" && res.local_path) {
    try {
      const ql = await previewFile(res.local_path, res.name);
      if (ql.supported) return { kind: "quicklooked" };
    } catch {}
  }
  return { kind: "ready", prepared: res };
}

function useOutsideAttachment(pick: OutsideAttachmentPick, prepare: PrepareAttachmentFn, onClose: () => void) {
  const [state, setState] = useState<{ loading: boolean; error: string | null; prepared: PreparedOutsideFile | null }>({
    loading: true,
    error: null,
    prepared: null,
  });

  const runPrepare = useEffectEvent((input: { attachment_id: string; message_id: string | null; part: string | null; name: string }) =>
    prepareAttachment(input, prepare),
  );
  const closeSheet = useEffectEvent(() => {
    onClose();
  });

  const attachmentId = pick.attachment_id;
  const messageId = pick.message_id ?? null;
  const part = pick.part ?? null;
  const name = pick.name;

  useEffect(() => {
    let cancelled = false;

    void runPrepare({ attachment_id: attachmentId, message_id: messageId, part, name })
      .then((outcome) => {
        if (cancelled) return;
        if (outcome.kind === "error") {
          setState({ loading: false, error: outcome.message, prepared: null });
          return;
        }
        if (outcome.kind === "quicklooked") {
          closeSheet();
          return;
        }
        setState({ loading: false, error: null, prepared: outcome.prepared });
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ loading: false, error: messageOf(err), prepared: null });
      });

    return () => {
      cancelled = true;
    };
  }, [attachmentId, messageId, part, name]);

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
  const { loading, error, prepared } = useOutsideAttachment(pick, prepare, onClose);
  const [actionError, setActionError] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [mdMode, setMdMode] = useState<MarkdownMode>("preview");
  const [textContent, setTextContent] = useState<string | null>(null);

  const index = all.findIndex((x) => attachmentSame(x, pick));
  const canPrev = index > 0;
  const canNext = index >= 0 && index < all.length - 1;
  const goPrev = useCallback(() => {
    if (canPrev) onSelect(all[index - 1]);
  }, [all, canPrev, index, onSelect]);
  const goNext = useCallback(() => {
    if (canNext) onSelect(all[index + 1]);
  }, [all, canNext, index, onSelect]);

  const kind = viewerKindOf(prepared?.mime_type ?? pick.mime_type, prepared?.name ?? pick.name);

  useEffect(() => {
    if (!prepared || kind !== "image") return;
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
  }, [prepared, kind, goPrev, goNext]);

  const title = prepared?.name ?? pick.name;
  const sizeValue = prepared?.size ?? pick.size ?? null;
  const note = [sizeValue !== null ? fileSize(sizeValue) : null, prepared?.mime_type ?? pick.mime_type ?? null].filter(Boolean).join(" · ");
  const providerLabel = PROVIDER_LABEL[provider];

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
        <div className="flex flex-wrap items-center gap-2">
          <FileFormatControls
            kind={kind}
            hasFile={prepared !== null}
            textContent={textContent}
            zoomed={zoomed}
            mdMode={mdMode}
            touch={touch}
            onToggleZoom={() => setZoomed((z) => !z)}
            onMdMode={setMdMode}
          />
          <FileActionControls
            title={title}
            fileKey={prepared?.key}
            stagedPath={prepared?.local_path}
            allowSaveAs
            externalLink={pick.link}
            externalLabel={`Open in ${providerLabel}`}
            touch={touch}
            onError={setActionError}
          />
        </div>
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
          prepared={prepared}
          providerLabel={providerLabel}
          link={pick.link}
          zoomed={zoomed}
          mdMode={mdMode}
          touch={touch}
          onToggleZoom={() => setZoomed((z) => !z)}
          onTextLoaded={setTextContent}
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

function ViewerStage({
  loading,
  error,
  prepared,
  providerLabel,
  link,
  zoomed,
  mdMode,
  touch,
  onToggleZoom,
  onTextLoaded,
}: {
  loading: boolean;
  error: string | null;
  prepared: PreparedOutsideFile | null;
  providerLabel: string;
  link?: string | null;
  zoomed: boolean;
  mdMode: MarkdownMode;
  touch: boolean;
  onToggleZoom: () => void;
  onTextLoaded: (text: string) => void;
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
  if (!prepared) return null;
  return (
    <StagedFilePreview
      fileKey={prepared.key}
      name={prepared.name}
      mimeType={prepared.mime_type}
      size={prepared.size}
      zoomed={zoomed}
      mdMode={mdMode}
      touch={touch}
      onToggleZoom={onToggleZoom}
      onTextLoaded={onTextLoaded}
    />
  );
}
