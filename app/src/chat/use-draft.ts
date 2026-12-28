import { useLayoutEffect, useRef, useState } from "react";
import type { Attachment } from "../../../core/attention/content.ts";
import type { PendingQuestion } from "../../../core/attention/model.ts";
import type { Draft } from "../shared/drafts";
import { parseSlash, type SlashCommand } from "../../../core/attention/commands.ts";
import { formatAnnotatedMessage, type InlineAnnotation } from "./inline-annotations";

export interface ControlledDraft {
  value: Draft;
  onChange: (next: Draft) => void;
}

interface SubmitContext {
  question: PendingQuestion | null;
  onAnswer?: (answers: Record<string, string | string[]>) => void;
  onDismissQuestion?: () => void;
  onSend: (text: string, images?: Attachment[]) => void;
  commands?: SlashCommand[];
  onCommand?: (id: string, args: string) => void;
  onSent?: () => void;
}

const EMPTY_ANNOTATIONS: readonly InlineAnnotation[] = [];

export function submitDraft(
  value: Draft,
  { question, onAnswer, onDismissQuestion, onSend, commands = [], onCommand, onSent }: SubmitContext,
  clear: () => void,
): boolean {
  const annotations = value.annotations ?? EMPTY_ANNOTATIONS;
  const rawText = value.text.trim();
  const images = value.images;
  if (!rawText && !images.length && !annotations.length) return false;
  const cmd = !images.length && !annotations.length ? parseSlash(rawText) : null;
  if (cmd && onCommand && commands.some((c) => c.id === cmd.id)) {
    clear();
    onCommand(cmd.id, cmd.args);
    return true;
  }
  const text = annotations.length ? formatAnnotatedMessage(annotations, rawText) : rawText;
  if (question && onAnswer && question.questions.length === 1 && rawText && !images.length && !annotations.length) {
    onAnswer({ [question.questions[0].question]: rawText });
  } else {
    if (question && onDismissQuestion) onDismissQuestion();
    onSend(text, images);
  }
  clear();
  onSent?.();
  return true;
}

export function draftWriter(latest: { current: Draft }, onChange: (next: Draft) => void) {
  const put = (patch: Partial<Draft>) => {
    const merged: Draft = { ...latest.current, ...patch };
    if (!merged.annotations?.length) delete merged.annotations;
    latest.current = merged;
    onChange(latest.current);
  };
  return {
    setText: (text: string) => put({ text }),
    setImages: (images: Attachment[]) => put({ images }),
    setAnnotations: (annotations: readonly InlineAnnotation[]) => put({ annotations: annotations.length ? annotations : undefined }),
    clear: () => {
      latest.current = { text: "", images: [] };
      onChange(latest.current);
    },
  };
}

export function useDraft({
  question,
  onAnswer,
  onDismissQuestion,
  onSend,
  commands = [],
  onCommand,
  onSent,
  controlled,
}: SubmitContext & {
  controlled?: ControlledDraft;
}) {
  const [ownDraft, setOwnDraft] = useState("");
  const [ownImages, setOwnImages] = useState<Attachment[]>([]);
  const [ownAnnotations, setOwnAnnotations] = useState<readonly InlineAnnotation[]>(EMPTY_ANNOTATIONS);
  const latest = useRef<Draft>(controlled?.value ?? { text: "", images: [] });
  useLayoutEffect(() => {
    if (controlled) latest.current = controlled.value;
  });
  const onChange = controlled?.onChange;

  const draft = controlled ? controlled.value.text : ownDraft;
  const images = controlled ? controlled.value.images : ownImages;
  const annotations = controlled ? (controlled.value.annotations ?? EMPTY_ANNOTATIONS) : ownAnnotations;
  const setDraft = (text: string) => (onChange ? draftWriter(latest, onChange).setText(text) : setOwnDraft(text));
  const setImages = (next: Attachment[]) => (onChange ? draftWriter(latest, onChange).setImages(next) : setOwnImages(next));
  const setAnnotations = (next: readonly InlineAnnotation[]) => (onChange ? draftWriter(latest, onChange).setAnnotations(next) : setOwnAnnotations(next));
  const clearAll = () => {
    if (onChange) draftWriter(latest, onChange).clear();
    else {
      setOwnDraft("");
      setOwnImages([]);
      setOwnAnnotations(EMPTY_ANNOTATIONS);
    }
  };
  const submit = () =>
    submitDraft({ text: draft, images, annotations }, { question, onAnswer, onDismissQuestion, onSend, commands, onCommand, onSent }, clearAll);
  const submitWith = (nextAnnotations: readonly InlineAnnotation[]) =>
    submitDraft(
      { text: draft, images, annotations: nextAnnotations },
      { question, onAnswer, onDismissQuestion, onSend, commands, onCommand, onSent },
      clearAll,
    );
  return { draft, setDraft, images, setImages, annotations, setAnnotations, submit, submitWith };
}
