import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { AskQuestion } from "../../../core/attention/content.ts";
import type { PendingQuestion } from "../../../core/attention/model.ts";
import { Button, Field, IconButton, TextArea, type Tone } from "../components";
import { Icon } from "../shared/icons";
import {
  activateOther,
  advanceStep,
  allowsOther,
  answerForQuestion,
  applyRecommended,
  buildQuestionAnswers,
  canApplyRecommended,
  commitOther,
  createQuestionState,
  isAllComplete,
  isQuestionAnswered,
  isQuestionRequired,
  parseOptionLabel,
  pickOption,
  questionTabLabel,
  reduceQuestionKey,
  setOtherInput,
  type QuestionDraftState,
  type QuestionStepResult,
} from "./question-model";

export function QuestionCard(props: {
  question: PendingQuestion;
  who?: string;
  onAnswer: (answers: Record<string, string | string[]>) => void;
  onDismiss?: () => void;
  onEscape?: () => void;
  autoFocus?: boolean;
  touch?: boolean;
}) {
  return <QuestionCardFor key={props.question.requestId} {...props} />;
}

function formatAnswerPreview(answer: string | string[] | null, required: boolean): { text: string; missing: boolean } {
  if (answer === null) return { text: required ? "Required" : "Skipped", missing: required };
  return { text: Array.isArray(answer) ? answer.join(", ") : answer, missing: false };
}

function optionRowTone(active: boolean, focused: boolean): string {
  if (active) return "bg-loki-selection text-loki-fg";
  if (focused) return "bg-loki-hover text-loki-fg";
  return "bg-transparent text-loki-fg hover:bg-loki-hover";
}

function tabButtonClass(active: boolean, touch: boolean): string {
  const height = touch ? "min-h-8" : "";
  const look = active ? "border-loki-fg font-semibold text-loki-fg" : "border-transparent font-normal text-loki-muted hover:text-loki-fg";
  return `inline-flex shrink-0 items-center gap-1 rounded-none border-0 border-b-2 bg-transparent px-2 py-1 text-xs whitespace-nowrap transition-colors duration-100 ${height} ${look}`;
}

function footerState(params: {
  current: AskQuestion;
  many: boolean;
  step: number;
  totalQuestions: number;
  currentAnswered: boolean;
  currentRequired: boolean;
  complete: boolean;
  touch: boolean;
}): {
  hidden: boolean;
  showBack: boolean;
  showSingleSubmit: boolean;
  showNext: boolean;
  nextLabel: string;
  nextTone: Tone;
  nextBare: boolean;
  nextTitle: string;
  submitTitle: string;
} {
  const { current, many, step, totalQuestions, currentAnswered, currentRequired, touch } = params;
  const showSingleSubmit = !many && (current.multiSelect || current.options.length === 0);
  const showNext = many;
  const isLast = step === totalQuestions - 1;
  const nextLabel = !currentAnswered && !currentRequired ? "Skip" : isLast ? "Review" : "Next";
  return {
    hidden: !many && !showSingleSubmit && touch,
    showBack: many && step > 0,
    showSingleSubmit,
    showNext,
    nextLabel,
    nextTone: currentAnswered ? "positive" : "quiet",
    nextBare: !currentAnswered,
    nextTitle: isLast ? "Review answers (Enter)" : "Next question (Enter)",
    submitTitle: params.complete ? "Submit answer (Enter)" : "Pick or type an answer",
  };
}

function useQuestionFocus(params: {
  cardRef: RefObject<HTMLDivElement | null>;
  otherInputRef: RefObject<HTMLInputElement | null>;
  freeInputRef: RefObject<HTMLTextAreaElement | null>;
  autoFocus: boolean;
  touch: boolean;
  hasOptions: boolean;
  step: number;
  isOtherActive: boolean;
}) {
  const { cardRef, otherInputRef, freeInputRef, autoFocus, touch, hasOptions, step, isOtherActive } = params;
  const mountedRef = useRef(false);

  useEffect(() => {
    if (touch) return;
    const card = cardRef.current;
    const active = document.activeElement;
    if (!mountedRef.current) {
      mountedRef.current = true;
      if (!autoFocus) return;
    } else if (active && active !== document.body && !card?.contains(active)) {
      return;
    }
    if (!hasOptions) {
      freeInputRef.current?.focus({ preventScroll: true });
      return;
    }
    if (card && !card.contains(active)) card.focus({ preventScroll: true });
  }, [autoFocus, touch, hasOptions, step, cardRef, freeInputRef]);

  useEffect(() => {
    if (isOtherActive) otherInputRef.current?.focus({ preventScroll: true });
  }, [isOtherActive, step, otherInputRef]);
}

function ActionButton({
  touch,
  tone = "quiet",
  bare = false,
  disabled,
  title,
  onClick,
  children,
}: {
  touch: boolean;
  tone?: Tone;
  bare?: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  const touchPositive = touch && tone === "positive" ? "border-phone-affirm bg-phone-affirm px-4 font-bold text-phone-on-affirm" : undefined;
  return (
    <Button size={touch ? "touch" : "sm"} tone={tone} bare={bare} className={touchPositive} onClick={onClick} disabled={disabled} title={title}>
      {children}
    </Button>
  );
}

function QuestionHeader({ who, progress, onDismiss, touch }: { who?: string; progress: string | null; onDismiss?: () => void; touch: boolean }) {
  if (!who && !progress && !onDismiss) return null;
  return (
    <header className="flex min-w-0 items-center justify-between gap-2 text-xs text-loki-muted">
      <span className="loki-truncate">{who ?? "Question"}</span>
      <div className="flex shrink-0 items-center gap-2">
        {progress && <span className="loki-meta shrink-0">{progress}</span>}
        {onDismiss && (
          <IconButton label="Dismiss question" title="Dismiss" size={touch ? 32 : 24} onClick={onDismiss}>
            <Icon name="close" size={14} />
          </IconButton>
        )}
      </div>
    </header>
  );
}

function CheckboxMark({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={`mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-sm border ${
        checked ? "border-loki-affirm bg-loki-affirm text-loki-on-affirm" : "border-loki-control-border bg-transparent"
      }`}
    >
      {checked && <Icon name="check" size={12} />}
    </span>
  );
}

function QuestionTabs({
  questions,
  state,
  complete,
  touch,
  onSelectStep,
}: {
  questions: readonly AskQuestion[];
  state: QuestionDraftState;
  complete: boolean;
  touch: boolean;
  onSelectStep: (step: number) => void;
}) {
  const inReview = state.step >= questions.length;
  return (
    <div role="tablist" aria-label="Questions" className="flex items-center gap-1 overflow-x-auto border-b border-loki-border">
      {questions.map((q, i) => {
        const answered = isQuestionAnswered(q, state);
        return (
          <button
            key={q.question}
            type="button"
            role="tab"
            title={q.question}
            aria-selected={state.step === i}
            onClick={() => onSelectStep(i)}
            className={tabButtonClass(state.step === i, touch)}
          >
            {answered && <Icon name="check" size={12} className="shrink-0 text-loki-positive" />}
            <span className="loki-truncate max-w-36">{questionTabLabel(q, i)}</span>
          </button>
        );
      })}
      <button type="button" role="tab" aria-selected={inReview} onClick={() => onSelectStep(questions.length)} className={tabButtonClass(inReview, touch)}>
        {complete && <Icon name="check" size={12} className="shrink-0 text-loki-positive" />}
        <span>Review</span>
      </button>
    </div>
  );
}

function QuestionReview({
  questions,
  state,
  complete,
  touch,
  onEditStep,
  onBack,
  onSubmit,
}: {
  questions: readonly AskQuestion[];
  state: QuestionDraftState;
  complete: boolean;
  touch: boolean;
  onEditStep: (step: number) => void;
  onBack: () => void;
  onSubmit: () => void;
}) {
  return (
    <div data-question-review className="flex flex-col gap-3">
      <div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
        {questions.map((q, i) => {
          const preview = formatAnswerPreview(answerForQuestion(q, state), isQuestionRequired(q));
          return (
            <button
              key={q.question}
              type="button"
              onClick={() => onEditStep(i)}
              className={`flex w-full items-start justify-between gap-3 rounded-md border border-transparent bg-transparent px-2 py-2 text-left transition-colors duration-100 hover:bg-loki-hover ${
                touch ? "min-h-11" : ""
              }`}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-xs text-loki-muted">{q.question}</span>
                <span
                  className={`text-sm break-words ${preview.missing ? "font-semibold text-loki-accent" : answerForQuestion(q, state) === null ? "font-normal text-loki-muted" : "font-semibold text-loki-fg"}`}
                >
                  {preview.text}
                </span>
              </div>
              <Icon name="chevron-right" size={14} className="mt-0.5 shrink-0 text-loki-muted" />
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <ActionButton touch={touch} bare onClick={onBack} title="Back (←)">
          Back
        </ActionButton>
        <ActionButton
          touch={touch}
          tone="positive"
          onClick={onSubmit}
          disabled={!complete}
          title={complete ? "Submit answers (Enter)" : "Answer every required question"}
        >
          Submit
        </ActionButton>
      </div>
    </div>
  );
}

function QuestionOptionRow({
  option,
  index,
  selected,
  focused,
  multiSelect,
  touch,
  onHover,
  onPick,
}: {
  option: AskQuestion["options"][number];
  index: number;
  selected: boolean;
  focused: boolean;
  multiSelect: boolean;
  touch: boolean;
  onHover: () => void;
  onPick: () => void;
}) {
  const parsed = parseOptionLabel(option.label);
  return (
    <button
      type="button"
      role={multiSelect ? "checkbox" : "radio"}
      aria-checked={selected}
      data-option={option.label}
      onMouseEnter={onHover}
      onClick={onPick}
      className={`flex w-full items-start gap-2 rounded-md border border-transparent px-2 py-2 text-left transition-colors duration-100 ${touch ? "min-h-11" : ""} ${optionRowTone(selected, focused)}`}
    >
      {multiSelect ? <CheckboxMark checked={selected} /> : !touch && <span className="loki-mono w-4 shrink-0 pt-0.5 text-xs text-loki-muted">{index + 1}</span>}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-2">
          <span className={`text-sm text-loki-fg ${selected ? "font-semibold" : "font-normal"}`}>{parsed.text}</span>
          {parsed.recommended && (
            <span data-recommended className="rounded-sm border border-loki-border bg-loki-bg px-1 py-0.5 text-xs font-normal text-loki-muted">
              Recommended
            </span>
          )}
        </span>
        {option.description && <span className="text-xs font-normal text-loki-muted">{option.description}</span>}
      </span>
      {!multiSelect && selected && <Icon name="check" size={14} className="mt-0.5 shrink-0 text-loki-fg" />}
    </button>
  );
}

function handleOtherFieldKey(e: KeyboardEvent<HTMLInputElement>, actions: { onCommit: () => void; onEscape: () => void; onArrowUp: () => void }) {
  if (e.key === "Enter") {
    e.preventDefault();
    e.stopPropagation();
    actions.onCommit();
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    actions.onEscape();
    return;
  }
  if (e.key === "ArrowUp" && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
    e.preventDefault();
    e.stopPropagation();
    actions.onArrowUp();
    return;
  }
  e.stopPropagation();
}

function QuestionOtherField({
  question,
  value,
  showInlineSubmit,
  touch,
  inputRef,
  onChangeText,
  onCommit,
  onEscapeInput,
  onArrowUpInput,
}: {
  question: string;
  value: string;
  showInlineSubmit: boolean;
  touch: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onChangeText: (value: string) => void;
  onCommit: () => void;
  onEscapeInput: () => void;
  onArrowUpInput: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Field
        ref={inputRef}
        size={touch ? "touch" : "sm"}
        value={value}
        onChange={(e) => onChangeText(e.target.value)}
        onKeyDown={(e) => handleOtherFieldKey(e, { onCommit, onEscape: onEscapeInput, onArrowUp: onArrowUpInput })}
        placeholder="Type your own answer…"
        aria-label={`Other answer: ${question}`}
        autoComplete="off"
        className="min-w-36 flex-1 bg-loki-bg"
      />
      {showInlineSubmit && (
        <ActionButton touch={touch} tone="positive" onClick={onCommit} disabled={!value.trim()} title="Submit answer (Enter)">
          Submit
        </ActionButton>
      )}
    </div>
  );
}

function QuestionOtherRow({
  current,
  state,
  isOtherActive,
  many,
  touch,
  otherInputRef,
  onHover,
  onActivate,
  onChangeText,
  onCommit,
  onEscapeInput,
  onArrowUpInput,
}: {
  current: AskQuestion;
  state: QuestionDraftState;
  isOtherActive: boolean;
  many: boolean;
  touch: boolean;
  otherInputRef: RefObject<HTMLInputElement | null>;
  onHover: () => void;
  onActivate: () => void;
  onChangeText: (value: string) => void;
  onCommit: () => void;
  onEscapeInput: () => void;
  onArrowUpInput: () => void;
}) {
  const focused = !touch && state.cursor === current.options.length;
  const value = state.otherText[current.question] ?? "";

  return (
    <div
      onMouseEnter={onHover}
      className={`flex w-full items-start gap-2 rounded-md border border-transparent px-2 py-2 transition-colors duration-100 ${touch ? "min-h-11" : ""} ${optionRowTone(isOtherActive, focused)}`}
    >
      {current.multiSelect ? (
        <button type="button" aria-label={`Other: ${current.question}`} onClick={onActivate} className="inline-flex shrink-0 items-center bg-transparent p-0">
          <CheckboxMark checked={isOtherActive} />
        </button>
      ) : touch ? (
        <Icon name="pencil" size={14} className="mt-0.5 shrink-0 text-loki-muted" />
      ) : (
        <span className="loki-mono w-4 shrink-0 pt-0.5 text-xs text-loki-muted">{current.options.length + 1}</span>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {isOtherActive ? (
          <QuestionOtherField
            question={current.question}
            value={value}
            showInlineSubmit={!many && !current.multiSelect}
            touch={touch}
            inputRef={otherInputRef}
            onChangeText={onChangeText}
            onCommit={onCommit}
            onEscapeInput={onEscapeInput}
            onArrowUpInput={onArrowUpInput}
          />
        ) : (
          <button type="button" onClick={onActivate} className="w-full bg-transparent p-0 text-left text-sm font-normal text-loki-muted hover:text-loki-fg">
            {value.trim() || "Other"}
          </button>
        )}
      </div>
    </div>
  );
}

function QuestionFooter({
  current,
  many,
  step,
  totalQuestions,
  currentAnswered,
  currentRequired,
  complete,
  showRecommended,
  touch,
  onBack,
  onUseRecommended,
  onAdvance,
}: {
  current: AskQuestion;
  many: boolean;
  step: number;
  totalQuestions: number;
  currentAnswered: boolean;
  currentRequired: boolean;
  complete: boolean;
  showRecommended: boolean;
  touch: boolean;
  onBack: () => void;
  onUseRecommended: () => void;
  onAdvance: () => void;
}) {
  const view = footerState({ current, many, step, totalQuestions, currentAnswered, currentRequired, complete, touch });
  if (view.hidden && !showRecommended) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
      <div className="flex items-center gap-2">
        {view.showBack && (
          <ActionButton touch={touch} bare onClick={onBack} title="Back (←)">
            Back
          </ActionButton>
        )}
        {showRecommended && (
          <ActionButton touch={touch} bare onClick={onUseRecommended} title="Fill unanswered questions with recommended choices">
            Use Recommended
          </ActionButton>
        )}
      </div>
      <div className="flex items-center gap-2">
        {view.showSingleSubmit && (
          <ActionButton touch={touch} tone="positive" onClick={onAdvance} disabled={!complete} title={view.submitTitle}>
            Submit
          </ActionButton>
        )}
        {view.showNext && (
          <ActionButton touch={touch} tone={view.nextTone} bare={view.nextBare} onClick={onAdvance} title={view.nextTitle}>
            {view.nextLabel}
          </ActionButton>
        )}
      </div>
    </div>
  );
}

function QuestionStepBody({
  questions,
  current,
  state,
  many,
  complete,
  isOtherActive,
  showRecommended,
  touch,
  cardRef,
  otherInputRef,
  freeInputRef,
  setState,
  applyResult,
  onEscape,
}: {
  questions: readonly AskQuestion[];
  current: AskQuestion;
  state: QuestionDraftState;
  many: boolean;
  complete: boolean;
  isOtherActive: boolean;
  showRecommended: boolean;
  touch: boolean;
  cardRef: RefObject<HTMLDivElement | null>;
  otherInputRef: RefObject<HTMLInputElement | null>;
  freeInputRef: RefObject<HTMLTextAreaElement | null>;
  setState: (updater: (prev: QuestionDraftState) => QuestionDraftState) => void;
  applyResult: (res: QuestionStepResult) => void;
  onEscape?: () => void;
}) {
  const currentAnswered = isQuestionAnswered(current, state);
  const currentRequired = isQuestionRequired(current);
  const subtitle = [current.multiSelect ? "Select one or more" : null, !currentRequired ? "Optional" : null].filter(Boolean).join(" · ");

  return (
    <div className={`flex flex-col gap-3 ${many ? "min-h-32" : ""}`}>
      <div className="flex flex-col gap-0.5">
        {!many && current.header && <span className="text-xs text-loki-muted">{current.header}</span>}
        <div className="text-sm font-semibold text-loki-fg in-[.loki-phone]:font-bold">{current.question}</div>
        {subtitle && <div className="loki-meta">{subtitle}</div>}
      </div>

      {current.options.length > 0 ? (
        <div
          role={current.multiSelect ? "group" : "radiogroup"}
          aria-label={current.question}
          className={`flex flex-col gap-0.5 overflow-y-auto ${touch ? "max-h-72" : "max-h-64"}`}
        >
          {current.options.map((o, oi) => (
            <QuestionOptionRow
              key={o.label}
              option={o}
              index={oi}
              selected={(state.picked[current.question] ?? []).includes(o.label)}
              focused={!touch && state.cursor === oi}
              multiSelect={current.multiSelect}
              touch={touch}
              onHover={() => setState((s) => ({ ...s, cursor: oi }))}
              onPick={() => applyResult(pickOption(questions, state, state.step, o.label))}
            />
          ))}

          {allowsOther(current) && (
            <QuestionOtherRow
              current={current}
              state={state}
              isOtherActive={isOtherActive}
              many={many}
              touch={touch}
              otherInputRef={otherInputRef}
              onHover={() => setState((s) => ({ ...s, cursor: current.options.length }))}
              onActivate={() => setState((s) => activateOther(questions, s, state.step))}
              onChangeText={(value) => setState((s) => setOtherInput(questions, s, state.step, value))}
              onCommit={() => applyResult(commitOther(questions, state, state.step))}
              onEscapeInput={() => cardRef.current?.focus({ preventScroll: true })}
              onArrowUpInput={() => {
                setState((s) => ({ ...s, cursor: Math.max(0, current.options.length - 1) }));
                cardRef.current?.focus({ preventScroll: true });
              }}
            />
          )}
        </div>
      ) : (
        <TextArea
          ref={freeInputRef}
          rows={2}
          size={touch ? "touch" : "sm"}
          value={state.otherText[current.question] ?? ""}
          onChange={(e) => setState((s) => setOtherInput(questions, s, state.step, e.target.value))}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.stopPropagation();
              applyResult(commitOther(questions, state, state.step));
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onEscape?.();
              return;
            }
            e.stopPropagation();
          }}
          placeholder="Your answer…"
          aria-label={current.question}
          className="w-full bg-loki-bg"
        />
      )}

      <QuestionFooter
        current={current}
        many={many}
        step={state.step}
        totalQuestions={questions.length}
        currentAnswered={currentAnswered}
        currentRequired={currentRequired}
        complete={complete}
        showRecommended={showRecommended}
        touch={touch}
        onBack={() => setState((s) => ({ ...s, step: s.step - 1, cursor: 0 }))}
        onUseRecommended={() => setState((s) => applyRecommended(questions, s))}
        onAdvance={() => applyResult(advanceStep(questions, state))}
      />
    </div>
  );
}

function QuestionCardFor({
  question,
  who,
  onAnswer,
  onDismiss,
  onEscape,
  autoFocus = false,
  touch = false,
}: {
  question: PendingQuestion;
  who?: string;
  onAnswer: (answers: Record<string, string | string[]>) => void;
  onDismiss?: () => void;
  onEscape?: () => void;
  autoFocus?: boolean;
  touch?: boolean;
}) {
  const questions = question.questions;
  const [state, setState] = useState<QuestionDraftState>(() => createQuestionState(questions));
  const cardRef = useRef<HTMLDivElement>(null);
  const otherInputRef = useRef<HTMLInputElement>(null);
  const freeInputRef = useRef<HTMLTextAreaElement>(null);

  const many = questions.length > 1;
  const inReview = many && state.step >= questions.length;
  const current = !inReview ? questions[state.step] : undefined;
  const isOtherActive = !!(current && state.otherActive[current.question]);
  const hasOptions = current ? current.options.length > 0 : true;

  useQuestionFocus({ cardRef, otherInputRef, freeInputRef, autoFocus, touch, hasOptions, step: state.step, isOtherActive });

  if (questions.length === 0) return null;

  const complete = isAllComplete(questions, state);
  const showRecommended = !inReview && canApplyRecommended(questions, state);
  const progress = many ? (inReview ? "Review" : `${state.step + 1} / ${questions.length}`) : null;

  const applyResult = (res: QuestionStepResult) => {
    if (res.submit) {
      onAnswer(res.submit);
      return;
    }
    setState(res.state);
  };

  const onCardKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
    const onControlButton = target instanceof HTMLButtonElement && !target.hasAttribute("data-option");
    if (onControlButton && (e.key === "Enter" || e.key === " ")) return;

    const res = reduceQuestionKey(questions, state, e.key);
    if (!res.handled) return;
    e.preventDefault();
    if (res.escape) {
      e.stopPropagation();
      onEscape?.();
      return;
    }
    applyResult(res);
  };

  return (
    <div ref={cardRef} data-question role="group" aria-label="Question" tabIndex={-1} onKeyDown={onCardKeyDown} className="flex flex-none flex-col gap-3">
      <QuestionHeader who={who} progress={progress} onDismiss={onDismiss} touch={touch} />

      {many && (
        <QuestionTabs
          questions={questions}
          state={state}
          complete={complete}
          touch={touch}
          onSelectStep={(step) => setState((s) => ({ ...s, step, cursor: 0 }))}
        />
      )}

      {inReview ? (
        <QuestionReview
          questions={questions}
          state={state}
          complete={complete}
          touch={touch}
          onEditStep={(step) => setState((s) => ({ ...s, step, cursor: 0 }))}
          onBack={() => setState((s) => ({ ...s, step: questions.length - 1, cursor: 0 }))}
          onSubmit={() => complete && onAnswer(buildQuestionAnswers(questions, state))}
        />
      ) : current ? (
        <QuestionStepBody
          questions={questions}
          current={current}
          state={state}
          many={many}
          complete={complete}
          isOtherActive={isOtherActive}
          showRecommended={showRecommended}
          touch={touch}
          cardRef={cardRef}
          otherInputRef={otherInputRef}
          freeInputRef={freeInputRef}
          setState={setState}
          applyResult={applyResult}
          onEscape={onEscape}
        />
      ) : null}
    </div>
  );
}
