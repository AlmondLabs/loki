import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { MessageSquarePlusIcon, XIcon } from "lucide-react";
import { Button } from "@/ui/button";
import { LAYER } from "../kit/layers";
import { prefersReducedMotion } from "../kit/motion";
import { cmdHeld, formatKeys } from "../shell/keymap";
import { extractTextQuote, findQuoteRange, popoverPosition, quotePreview, type InlineAnnotation, type RectBox } from "./inline-annotations";

export interface SelectionPillState {
  messageKey: string;
  quote: string;
  prefix: string;
  suffix: string;
  rect: RectBox;
}

export interface AnnotationEditorState {
  mode: "new" | "edit";
  id?: string;
  messageKey: string;
  quote: string;
  prefix: string;
  suffix: string;
  comment: string;
  rect: RectBox;
}

interface HighlightInstance {
  add(range: AbstractRange): void;
}

interface HighlightRegistry {
  set(name: string, highlight: HighlightInstance): void;
  delete(name: string): void;
}

type HighlightCtor = new (...ranges: AbstractRange[]) => HighlightInstance;

const PILL_SIZE = { width: 104, height: 30 };
const POPOVER_SIZE = { width: 320, height: 156 };

let nextLocalId = 0;
function makeAnnotationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `ann-${crypto.randomUUID()}`;
  }
  nextLocalId += 1;
  return `ann-${nextLocalId}`;
}

function getHighlightApi(): { ctor: HighlightCtor; registry: HighlightRegistry } | null {
  if (typeof globalThis === "undefined") return null;
  const g = globalThis as { Highlight?: HighlightCtor; CSS?: { highlights?: HighlightRegistry } };
  if (typeof g.Highlight !== "function" || !g.CSS?.highlights) return null;
  return { ctor: g.Highlight, registry: g.CSS.highlights };
}

function findMessageElement(viewport: HTMLElement, messageKey: string): Element | null {
  for (const el of viewport.querySelectorAll("[data-annotate-key]")) {
    if (el.getAttribute("data-annotate-key") === messageKey) return el;
  }
  return null;
}

function rectOfRange(range: Range): RectBox {
  const r = range.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width };
}

function rectInViewport(rect: RectBox, viewportRect: DOMRect): boolean {
  return rect.bottom >= viewportRect.top - 24 && rect.top <= viewportRect.bottom + 24;
}

function annotateAncestor(node: Node): Element | null {
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return el?.closest("[data-annotate-key]") ?? null;
}

function hitTestRange(range: Range, clientX: number, clientY: number): boolean {
  for (const r of range.getClientRects()) {
    if (clientX >= r.left - 2 && clientX <= r.right + 2 && clientY >= r.top - 2 && clientY <= r.bottom + 2) {
      return true;
    }
  }
  return false;
}

export function useInlineAnnotations({
  viewport,
  threadKey,
  annotations,
  onChange,
  onSendNow,
  enabled,
}: {
  viewport: HTMLDivElement | null;
  threadKey: string;
  annotations: readonly InlineAnnotation[];
  onChange: (next: readonly InlineAnnotation[]) => void;
  onSendNow: (next: readonly InlineAnnotation[]) => boolean;
  enabled: boolean;
}) {
  const [pillState, setPillState] = useState<(SelectionPillState & { threadKey: string }) | null>(null);
  const [editorState, setEditorState] = useState<(AnnotationEditorState & { threadKey: string }) | null>(null);

  const selectionPill = enabled && pillState?.threadKey === threadKey ? pillState : null;
  const editor = enabled && editorState?.threadKey === threadKey ? editorState : null;

  const annotationsRef = useRef(annotations);
  const editorRef = useRef(editor);
  useEffect(() => {
    annotationsRef.current = annotations;
    editorRef.current = editor;
  });

  useEffect(() => {
    if (!enabled || !viewport) return;

    const readSelection = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setPillState(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const startEl = annotateAncestor(range.startContainer);
      const endEl = annotateAncestor(range.endContainer);
      if (!startEl || startEl !== endEl || !viewport.contains(startEl)) {
        setPillState(null);
        return;
      }
      const messageKey = startEl.getAttribute("data-annotate-key");
      if (!messageKey) {
        setPillState(null);
        return;
      }
      const quote = extractTextQuote(startEl, range);
      if (!quote) {
        setPillState(null);
        return;
      }
      const rect = rectOfRange(range);
      if (rect.width === 0 && rect.bottom === rect.top) {
        setPillState(null);
        return;
      }
      setPillState({ threadKey, messageKey, ...quote, rect });
    };

    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) setPillState((prev) => (prev ? null : prev));
    };

    const onViewportClick = (e: MouseEvent) => {
      const currentAnnotations = annotationsRef.current;
      if (currentAnnotations.length === 0) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;
      const target = e.target as Element | null;
      if (!target || target.closest("a, button, input, textarea, summary")) return;
      const el = target.closest("[data-annotate-key]");
      if (!el || !viewport.contains(el)) return;
      const messageKey = el.getAttribute("data-annotate-key");
      if (!messageKey) return;

      for (const candidate of currentAnnotations) {
        if (candidate.messageKey !== messageKey) continue;
        const range = findQuoteRange(el, candidate);
        if (range && hitTestRange(range, e.clientX, e.clientY)) {
          setPillState(null);
          setEditorState({
            threadKey,
            mode: "edit",
            id: candidate.id,
            messageKey: candidate.messageKey,
            quote: candidate.quote,
            prefix: candidate.prefix,
            suffix: candidate.suffix,
            comment: candidate.comment,
            rect: rectOfRange(range),
          });
          return;
        }
      }
    };

    const onScrollOrResize = () => {
      setPillState(null);
      const active = editorRef.current;
      if (!active) return;
      const el = findMessageElement(viewport, active.messageKey);
      if (!el) {
        setEditorState(null);
        return;
      }
      const range = findQuoteRange(el, active);
      const rect = range ? rectOfRange(range) : el.getBoundingClientRect();
      if (!rectInViewport(rect, viewport.getBoundingClientRect())) {
        setEditorState(null);
        return;
      }
      setEditorState((prev) => (prev?.threadKey === threadKey ? { ...prev, rect } : prev));
    };

    viewport.addEventListener("mouseup", readSelection);
    viewport.addEventListener("keyup", readSelection);
    viewport.addEventListener("click", onViewportClick);
    viewport.addEventListener("scroll", onScrollOrResize, { passive: true });
    document.addEventListener("selectionchange", onSelectionChange);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      viewport.removeEventListener("mouseup", readSelection);
      viewport.removeEventListener("keyup", readSelection);
      viewport.removeEventListener("click", onViewportClick);
      viewport.removeEventListener("scroll", onScrollOrResize);
      document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [enabled, viewport, threadKey]);

  // Sync CSS.highlights without mutating React's rendered Markdown DOM.
  useEffect(() => {
    const api = getHighlightApi();
    if (!api) return;
    const { ctor: HighlightClass, registry } = api;
    if (!enabled || !viewport) {
      registry.delete("loki-annotation");
      registry.delete("loki-annotation-active");
      return;
    }

    const baseRanges: Range[] = [];
    const activeRanges: Range[] = [];
    const editingId = editor?.mode === "edit" ? editor.id : undefined;

    for (const ann of annotations) {
      const el = findMessageElement(viewport, ann.messageKey);
      if (!el) continue;
      const range = findQuoteRange(el, ann);
      if (!range) continue;
      if (editingId && ann.id === editingId) activeRanges.push(range);
      else baseRanges.push(range);
    }

    if (editor?.mode === "new") {
      const el = findMessageElement(viewport, editor.messageKey);
      if (el) {
        const range = findQuoteRange(el, editor);
        if (range) activeRanges.push(range);
      }
    }

    if (baseRanges.length > 0) registry.set("loki-annotation", new HighlightClass(...baseRanges));
    else registry.delete("loki-annotation");

    if (activeRanges.length > 0) registry.set("loki-annotation-active", new HighlightClass(...activeRanges));
    else registry.delete("loki-annotation-active");

    return () => {
      registry.delete("loki-annotation");
      registry.delete("loki-annotation-active");
    };
  }, [enabled, viewport, annotations, editor]);

  const openFromPill = () => {
    if (!selectionPill) return;
    window.getSelection()?.removeAllRanges();
    setPillState(null);
    setEditorState({
      threadKey,
      mode: "new",
      messageKey: selectionPill.messageKey,
      quote: selectionPill.quote,
      prefix: selectionPill.prefix,
      suffix: selectionPill.suffix,
      comment: "",
      rect: selectionPill.rect,
    });
  };

  const closeEditor = () => setEditorState(null);

  const commitEditor = (commentText: string): readonly InlineAnnotation[] | null => {
    const active = editor;
    const trimmed = commentText.trim();
    if (!active || !trimmed) return null;

    const next: InlineAnnotation[] =
      active.mode === "edit" && active.id
        ? annotations.map((a) => (a.id === active.id ? { ...a, comment: trimmed } : a))
        : [
            ...annotations,
            {
              id: makeAnnotationId(),
              messageKey: active.messageKey,
              quote: active.quote,
              prefix: active.prefix,
              suffix: active.suffix,
              comment: trimmed,
            },
          ];
    onChange(next);
    setEditorState(null);
    return next;
  };

  const sendEditor = (commentText: string) => {
    const next = commitEditor(commentText);
    if (next) onSendNow(next);
  };

  const removeFromEditor = () => {
    if (editor?.mode === "edit" && editor.id) {
      onChange(annotations.filter((a) => a.id !== editor.id));
    }
    setEditorState(null);
  };

  const focusAnnotation = (annotation: InlineAnnotation) => {
    if (!enabled || !viewport) return;
    const el = findMessageElement(viewport, annotation.messageKey);
    if (!el) return;
    const range = findQuoteRange(el, annotation);
    const targetRect = range ? rectOfRange(range) : el.getBoundingClientRect();
    const vpRect = viewport.getBoundingClientRect();
    if (!rectInViewport(targetRect, vpRect)) {
      el.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    }
    const updatedRange = findQuoteRange(el, annotation);
    const rect = updatedRange ? rectOfRange(updatedRange) : el.getBoundingClientRect();
    setPillState(null);
    setEditorState({
      threadKey,
      mode: "edit",
      id: annotation.id,
      messageKey: annotation.messageKey,
      quote: annotation.quote,
      prefix: annotation.prefix,
      suffix: annotation.suffix,
      comment: annotation.comment,
      rect,
    });
  };

  return {
    selectionPill: editor ? null : selectionPill,
    editor,
    openFromPill,
    closeEditor,
    saveEditor: (commentText: string) => {
      commitEditor(commentText);
    },
    sendEditor,
    removeFromEditor,
    focusAnnotation,
  };
}

export function AnnotationOverlay({
  pill,
  editor,
  onOpenPill,
  onSave,
  onSend,
  onRemove,
  onClose,
}: {
  pill: SelectionPillState | null;
  editor: AnnotationEditorState | null;
  onOpenPill: () => void;
  onSave: (comment: string) => void;
  onSend: (comment: string) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  if (typeof document === "undefined") return null;
  if (!pill && !editor) return null;

  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const pillPos = pill && !editor ? popoverPosition(pill.rect, PILL_SIZE, viewport) : null;

  return createPortal(
    <>
      {pillPos && (
        <div
          data-annotate-pill
          data-grow=""
          className="loki-popover loki-annotate-pill surface shadow-float border box-border overflow-hidden"
          style={{
            left: pillPos.left,
            top: pillPos.top,
            zIndex: LAYER.panel,
            transformOrigin: pillPos.placement === "above" ? "bottom center" : "top center",
          }}
        >
          <button
            type="button"
            className="loki-annotate-pill-btn"
            title="Add an inline comment on the selected text"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onOpenPill}
          >
            <MessageSquarePlusIcon className="size-3.5" aria-hidden />
            <span>Comment</span>
          </button>
        </div>
      )}
      {editor && (
        <EditorPopover
          key={`${editor.mode}:${editor.id ?? ""}:${editor.messageKey}:${editor.quote}`}
          editor={editor}
          viewport={viewport}
          onSave={onSave}
          onSend={onSend}
          onRemove={onRemove}
          onClose={onClose}
        />
      )}
    </>,
    document.body,
  );
}

function EditorPopover({
  editor,
  viewport,
  onSave,
  onSend,
  onRemove,
  onClose,
}: {
  editor: AnnotationEditorState;
  viewport: { width: number; height: number };
  onSave: (comment: string) => void;
  onSend: (comment: string) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [comment, setComment] = useState(editor.comment);
  const boxRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  const pos = popoverPosition(editor.rect, POPOVER_SIZE, viewport);
  const canSubmit = comment.trim().length > 0;

  useEffect(() => {
    const field = fieldRef.current;
    if (field) {
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    }
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (boxRef.current && target && !boxRef.current.contains(target)) {
        onClose();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [onClose]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === "Enter" && cmdHeld(e)) {
      e.preventDefault();
      e.stopPropagation();
      if (canSubmit) onSend(comment);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      if (canSubmit) onSave(comment);
    }
  };

  return (
    <div
      ref={boxRef}
      role="dialog"
      aria-labelledby={titleId}
      data-annotate-popover
      data-grow=""
      className="loki-popover loki-annotate-popover surface shadow-float border box-border overflow-hidden"
      style={{
        left: pos.left,
        top: pos.top,
        zIndex: LAYER.panel,
        transformOrigin: pos.placement === "above" ? "bottom center" : "top center",
      }}
    >
      <div className="loki-annotate-header">
        <div id={titleId} className="loki-annotate-quote loki-truncate text-xs text-muted-foreground" title={editor.quote}>
          {`“${quotePreview(editor.quote, 96)}”`}
        </div>
      </div>
      <textarea
        ref={fieldRef}
        rows={2}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Add a comment…"
        aria-label="Inline comment"
        className="loki-annotate-field text-sm text-foreground"
      />
      <div className="flex items-center justify-between gap-2">
        {editor.mode === "edit" ? (
          <Button type="button" variant="ghost" size="sm" className="rounded-md text-loki-negative" onClick={onRemove} title="Remove comment">
            Remove
          </Button>
        ) : (
          <Button type="button" variant="ghost" size="sm" className="rounded-md text-muted-foreground" onClick={onClose}>
            Cancel
          </Button>
        )}
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="rounded-md"
            disabled={!canSubmit}
            onClick={() => onSave(comment)}
            title={`Keep in reply batch (${formatKeys("enter")})`}
          >
            {editor.mode === "edit" ? "Done" : "Add"}
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            className="rounded-md"
            disabled={!canSubmit}
            onClick={() => onSend(comment)}
            title={`Send now (${formatKeys("cmd+enter")})`}
          >
            Send
          </Button>
        </div>
      </div>
    </div>
  );
}

export function AnnotationTray({
  annotations,
  onEdit,
  onRemove,
  onClear,
}: {
  annotations: readonly InlineAnnotation[];
  onEdit: (annotation: InlineAnnotation) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
}) {
  if (annotations.length === 0) return null;
  const count = annotations.length;
  return (
    <div data-annotate-tray className="surface border shadow-panel flex flex-col gap-2 rounded-xl px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-loki-attention" />
          <span className="text-xs font-semibold text-muted-foreground">
            {count} inline {count === 1 ? "comment" : "comments"}
          </span>
        </div>
        {count > 1 && (
          <Button type="button" variant="plain" size="xs" className="rounded-md" onClick={onClear} title="Remove all inline comments">
            Clear All
          </Button>
        )}
      </div>
      <div className="flex max-h-36 flex-col gap-2 overflow-y-auto overflow-x-hidden">
        {annotations.map((ann) => (
          <div key={ann.id} className="loki-annotate-row group/ann flex items-center gap-2">
            <button
              type="button"
              onClick={() => onEdit(ann)}
              title="Edit inline comment"
              className="loki-annotate-quote loki-annotate-row-btn flex min-w-0 flex-1 flex-col text-left"
            >
              <span className="loki-truncate text-xs text-muted-foreground">{`“${quotePreview(ann.quote)}”`}</span>
              <span className="loki-truncate text-sm text-foreground">{ann.comment}</span>
            </button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove comment on "${quotePreview(ann.quote, 32)}"`}
              title="Remove"
              onClick={() => onRemove(ann.id)}
              className="relative shrink-0 rounded-md opacity-0 after:absolute after:-inset-1 group-hover/ann:opacity-100 focus-visible:opacity-100"
            >
              <XIcon />
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}
