import { BotIcon, FileTextIcon, FolderIcon, Link2Icon, TagIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { LabelView } from "../../../core/labels.ts";
import { LabelChips } from "../chat/labels";
import { DESK_NAME_MAX, cleanDeskName } from "../shell/sidebar-model";
import { AgentFace } from "./agent-chip";
import { avatarUrl } from "./env";
import { cleanPurpose } from "./rename-chat";

export interface ChatPageHeaderProps {
  title: string;
  agentName: string | null;
  agentId: string | null;
  folder?: string | null;
  purpose: string | null;
  labels: readonly string[];
  labelList: readonly LabelView[] | null;
  links?: ReactNode;
  canRename: boolean;
  canEditMeta: boolean;
  onRename?: (name: string) => Promise<string | null>;
  onPurpose?: (purpose: string) => Promise<string | null>;
  onEditLabels?: () => void;
  onShowLabel?: (name: string) => void;
}

/**
 * Scrollable Notion-style document header for a chat thread with inline-editable title and metadata properties.
 */
export function ChatPageHeader({
  title,
  agentName,
  agentId,
  folder = null,
  purpose,
  labels,
  labelList,
  links = null,
  canRename,
  canEditMeta,
  onRename,
  onPurpose,
  onEditLabels,
  onShowLabel,
}: ChatPageHeaderProps) {
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(title);
  const [titleProp, setTitleProp] = useState(title);
  const [savingTitle, setSavingTitle] = useState(false);
  const [editingPurpose, setEditingPurpose] = useState(false);
  const [purposeDraft, setPurposeDraft] = useState(purpose ?? "");
  const [purposeProp, setPurposeProp] = useState(purpose);
  const [savingPurpose, setSavingPurpose] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleGuard = useRef(false);
  const purposeGuard = useRef(false);

  if (titleProp !== title) {
    setTitleProp(title);
    setTitleDraft(title);
    setEditingTitle(false);
    setError(null);
  }
  if (purposeProp !== purpose) {
    setPurposeProp(purpose);
    setPurposeDraft(purpose ?? "");
    setEditingPurpose(false);
    setError(null);
  }

  const startTitleEdit = () => {
    titleGuard.current = false;
    setTitleDraft(title);
    setError(null);
    setEditingTitle(true);
  };

  const cancelTitleEdit = () => {
    titleGuard.current = true;
    setTitleDraft(title);
    setEditingTitle(false);
    setError(null);
  };

  const commitTitle = async () => {
    if (titleGuard.current || savingTitle) return;
    titleGuard.current = true;
    const next = cleanDeskName(titleDraft);
    if (!next || next === title.trim() || !onRename) {
      setTitleDraft(title);
      setEditingTitle(false);
      return;
    }
    setSavingTitle(true);
    setError(null);
    const err = await onRename(next);
    setSavingTitle(false);
    if (err) {
      titleGuard.current = false;
      setError(err);
    } else {
      setEditingTitle(false);
    }
  };

  const startPurposeEdit = () => {
    purposeGuard.current = false;
    setPurposeDraft(purpose ?? "");
    setError(null);
    setEditingPurpose(true);
  };

  const cancelPurposeEdit = () => {
    purposeGuard.current = true;
    setPurposeDraft(purpose ?? "");
    setEditingPurpose(false);
    setError(null);
  };

  const commitPurpose = async () => {
    if (purposeGuard.current || savingPurpose) return;
    purposeGuard.current = true;
    const next = cleanPurpose(purposeDraft);
    if (next === (purpose ?? "") || !onPurpose) {
      setPurposeDraft(purpose ?? "");
      setEditingPurpose(false);
      return;
    }
    setSavingPurpose(true);
    setError(null);
    const err = await onPurpose(next);
    setSavingPurpose(false);
    if (err) {
      purposeGuard.current = false;
      setError(err);
    } else {
      setEditingPurpose(false);
    }
  };

  const showPurpose = !!purpose || (canEditMeta && !!onPurpose);
  const showLabels = labels.length > 0 || (canEditMeta && !!onEditLabels);
  const shortFolder = folder ? folder.replace(/^\/Users\/[^/]+/, "~") : null;

  return (
    <header data-chat-page-header="" className="mb-2 border-b border-loki-border pb-4">
      <div className="flex items-center gap-3">
        <AgentFace name={agentName ?? "Chat"} src={agentId ? avatarUrl(agentId) : null} size={28} />
        {editingTitle ? (
          <input
            aria-label="Chat title"
            autoFocus
            maxLength={DESK_NAME_MAX}
            value={titleDraft}
            readOnly={savingTitle}
            onChange={(e) => {
              setTitleDraft(e.target.value);
              setError(null);
            }}
            onBlur={() => void commitTitle()}
            onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void commitTitle();
              } else if (e.key === "Escape") {
                e.preventDefault();
                cancelTitleEdit();
              }
            }}
            className="min-w-0 flex-1 rounded-md border border-loki-accent bg-loki-well px-2 py-0.5 font-sans text-2xl font-bold text-loki-fg"
          />
        ) : canRename && onRename ? (
          <button
            type="button"
            aria-label="Rename Chat"
            title="Click to rename"
            onClick={startTitleEdit}
            className="min-w-0 flex-1 cursor-text truncate rounded-md border-0 bg-transparent px-1 py-0.5 text-left font-sans text-2xl font-bold text-loki-fg hover:bg-loki-hover"
          >
            {title}
          </button>
        ) : (
          <h2 className="m-0 min-w-0 truncate text-2xl font-bold text-loki-fg">{title}</h2>
        )}
      </div>

      <div className="mt-4 grid grid-cols-[112px_minmax(0,1fr)] items-center gap-x-3 gap-y-1 text-xs">
        <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
          <BotIcon className="size-3.5" aria-hidden />
          <span>Agent</span>
        </span>
        <span className="truncate rounded-sm px-1 py-0.5 font-semibold text-loki-fg">{agentName ?? "Agent"}</span>

        {shortFolder && (
          <>
            <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
              <FolderIcon className="size-3.5" aria-hidden />
              <span>Folder</span>
            </span>
            <span className="loki-mono loki-truncate rounded-sm px-1 py-0.5 text-loki-fg" title={folder ?? undefined}>
              {shortFolder}
            </span>
          </>
        )}

        {showPurpose && (
          <>
            <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
              <FileTextIcon className="size-3.5" aria-hidden />
              <span>Purpose</span>
            </span>
            {editingPurpose ? (
              <input
                aria-label="Chat purpose"
                placeholder="What this chat is for (agents read it)"
                autoFocus
                value={purposeDraft}
                readOnly={savingPurpose}
                onChange={(e) => {
                  setPurposeDraft(e.target.value);
                  setError(null);
                }}
                onBlur={() => void commitPurpose()}
                onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void commitPurpose();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    cancelPurposeEdit();
                  }
                }}
                className="min-w-0 rounded-sm border border-loki-accent bg-loki-well px-1 py-0.5 font-sans text-xs text-loki-fg"
              />
            ) : canEditMeta && onPurpose ? (
              <button
                type="button"
                aria-label="Edit Purpose"
                title={purpose ?? "What this chat is for (agents read it)"}
                onClick={startPurposeEdit}
                className="min-w-0 cursor-text truncate rounded-sm border-0 bg-transparent px-1 py-0.5 text-left font-sans text-xs text-loki-fg hover:bg-loki-hover"
              >
                {purpose ? purpose : <span className="text-loki-muted">Add Purpose…</span>}
              </button>
            ) : (
              <span className="loki-truncate rounded-sm px-1 py-0.5 text-loki-fg" title={purpose ?? undefined}>
                {purpose}
              </span>
            )}
          </>
        )}

        {showLabels && (
          <>
            <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
              <TagIcon className="size-3.5" aria-hidden />
              <span>Labels</span>
            </span>
            <div className="flex min-w-0 flex-wrap items-center gap-2 px-1 py-0.5">
              {labels.length > 0 && <LabelChips labels={labels} list={labelList} onPick={onShowLabel} />}
              {canEditMeta && onEditLabels && (
                <button
                  type="button"
                  onClick={onEditLabels}
                  className="cursor-pointer rounded-sm border-0 bg-transparent px-1 py-0.5 font-sans text-xs text-loki-muted hover:bg-loki-hover hover:text-loki-fg"
                >
                  + Add Label
                </button>
              )}
            </div>
          </>
        )}

        {links && (
          <>
            <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
              <Link2Icon className="size-3.5" aria-hidden />
              <span>Linked</span>
            </span>
            <div className="min-w-0 px-1 py-0.5">{links}</div>
          </>
        )}
      </div>

      {error && (
        <p role="alert" className="m-0 mt-2 text-xs text-loki-negative">
          {error}
        </p>
      )}
    </header>
  );
}
