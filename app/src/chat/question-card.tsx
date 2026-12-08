import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { PendingQuestion } from "../../../core/attention/model.ts";
import { Button, Field } from "../components";
import { Icon } from "../shared/icons";
import {
  activateOther,
  advanceStep,
  allowsOther,
  answerForQuestion,
  buildQuestionAnswers,
  commitOther,
  createQuestionState,
  isAllComplete,
  isQuestionAnswered,
  isQuestionRequired,
  parseOptionLabel,
  pickOption,
  questionTabLabel,
  rowCountFor,
  setOtherInput,
  type QuestionDraftState,
  type QuestionStepResult,
} from "./question-model";

export function QuestionCard(props: {
  question: PendingQuestion;
  onAnswer: (answers: Record<string, string | string[]>) => void;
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

function QuestionCardFor({
  question,
  onAnswer,
  onEscape,
  autoFocus = false,
  touch = false,
}: {
  question: PendingQuestion;
  onAnswer: (answers: Record<string, string | string[]>) => void;
  onEscape?: () => void;
  autoFocus?: boolean;
  touch?: boolean;
}) {
  const questions = question.questions;
  const [state, setState] = useState<QuestionDraftState>(() => createQuestionState(questions));
  const cardRef = useRef<HTMLDivElement>(null);
  const otherInputRef = useRef<HTMLInputElement>(null);
  const freeInputRef = useRef<HTMLInputElement>(null);
  const mountedFocusRef = useRef(false);

  const many = questions.length > 1;
  const inReview = many && state.step >= questions.length;
  const current = !inReview ? questions[state.step] : undefined;
  const isOtherActive = !!(current && state.otherActive[current.question]);
  const hasOptions = current ? current.options.length > 0 : true;

  useEffect(() => {
    if (touch) return;
    const card = cardRef.current;
    const active = document.activeElement;
    if (!mountedFocusRef.current) {
      mountedFocusRef.current = true;
      if (!autoFocus) return;
    } else if (active && active !== document.body && !card?.contains(active)) {
      return;
    }
    if (!hasOptions) {
      freeInputRef.current?.focus({ preventScroll: true });
      return;
    }
    if (card && !card.contains(active)) {
      card.focus({ preventScroll: true });
    }
  }, [autoFocus, touch, hasOptions, state.step]);

  useEffect(() => {
    if (isOtherActive) otherInputRef.current?.focus({ preventScroll: true });
  }, [isOtherActive, state.step]);

  if (questions.length === 0) return null;

  const complete = isAllComplete(questions, state);

  const applyResult = (res: QuestionStepResult) => {
    if (res.submit) {
      onAnswer(res.submit);
      return;
    }
    setState(res.state);
  };

  const handlePickOption = (questionIndex: number, label: string) => {
    applyResult(pickOption(questions, state, questionIndex, label));
  };

  const handleCommitOther = (questionIndex: number) => {
    applyResult(commitOther(questions, state, questionIndex));
  };

  const handleAdvance = () => {
    applyResult(advanceStep(questions, state));
  };

  const handleSubmit = () => {
    if (!complete) return;
    onAnswer(buildQuestionAnswers(questions, state));
  };

  const onCardKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onEscape?.();
      return;
    }

    if (many && e.key === "ArrowLeft") {
      e.preventDefault();
      setState((s) => ({ ...s, step: Math.max(0, s.step - 1), cursor: 0 }));
      return;
    }

    if (many && e.key === "ArrowRight") {
      e.preventDefault();
      setState((s) => ({ ...s, step: Math.min(questions.length, s.step + 1), cursor: 0 }));
      return;
    }

    const onControlButton = target instanceof HTMLButtonElement && !target.hasAttribute("data-option");
    if (onControlButton && (e.key === "Enter" || e.key === " ")) return;

    if (inReview) {
      if (e.key === "Enter") {
        e.preventDefault();
        handleSubmit();
      }
      return;
    }

    if (!current || current.options.length === 0) return;

    const totalRows = rowCountFor(current);
    const hasOther = allowsOther(current);

    if (e.key === "ArrowDown" || e.key === "j") {
      e.preventDefault();
      setState((s) => ({ ...s, cursor: (s.cursor + 1) % totalRows }));
      return;
    }

    if (e.key === "ArrowUp" || e.key === "k") {
      e.preventDefault();
      setState((s) => ({ ...s, cursor: (s.cursor - 1 + totalRows) % totalRows }));
      return;
    }

    if (/^[1-9]$/.test(e.key)) {
      const idx = Number(e.key) - 1;
      if (idx < current.options.length) {
        e.preventDefault();
        handlePickOption(state.step, current.options[idx].label);
      } else if (hasOther && idx === current.options.length) {
        e.preventDefault();
        setState((s) => activateOther(questions, s, state.step));
      }
      return;
    }

    if (e.key === " ") {
      e.preventDefault();
      if (state.cursor < current.options.length) {
        handlePickOption(state.step, current.options[state.cursor].label);
      } else if (hasOther) {
        setState((s) => activateOther(questions, s, state.step));
      }
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      if (current.multiSelect) {
        if (hasOther && state.cursor === current.options.length && !state.otherActive[current.question]) {
          setState((s) => activateOther(questions, s, state.step));
        } else if (isQuestionAnswered(current, state) || !isQuestionRequired(current)) {
          handleAdvance();
        } else if (state.cursor < current.options.length) {
          handlePickOption(state.step, current.options[state.cursor].label);
        }
      } else if (state.cursor < current.options.length) {
        handlePickOption(state.step, current.options[state.cursor].label);
      } else if (hasOther) {
        setState((s) => activateOther(questions, s, state.step));
      }
    }
  };

  const hintText = !current
    ? "Enter to submit · Esc to type below"
    : current.options.length === 0
      ? "Enter to continue · Esc to type below"
      : current.multiSelect
        ? "↑↓ move · Space to toggle · Enter to continue · Esc to type below"
        : "↑↓ choose · Enter to answer · Esc to type below";

  const currentAnswered = current ? isQuestionAnswered(current, state) : false;
  const currentRequired = current ? isQuestionRequired(current) : true;
  const showNextButton = many && current && (current.multiSelect || current.options.length === 0 || isOtherActive || currentAnswered || !currentRequired);

  return (
    <div ref={cardRef} data-question tabIndex={-1} onKeyDown={onCardKeyDown} className="flex flex-none flex-col gap-2">
      {many && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-loki-border pb-2">
          <div role="tablist" aria-label="Questions" className="flex flex-wrap items-center gap-1">
            {questions.map((q, i) => {
              const active = state.step === i;
              const answered = isQuestionAnswered(q, state);
              return (
                <button
                  key={`${i}-${q.question}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setState((s) => ({ ...s, step: i, cursor: 0 }))}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors duration-100 ${touch ? "min-h-8" : ""} ${
                    active ? "bg-loki-selection font-semibold text-loki-fg" : "text-loki-muted hover:bg-loki-hover hover:text-loki-fg"
                  }`}
                >
                  {answered ? (
                    <Icon name="check" size={12} className="shrink-0 text-loki-positive" />
                  ) : (
                    <span className="loki-mono text-xs text-loki-muted">{i + 1}</span>
                  )}
                  <span className="loki-truncate max-w-36">{questionTabLabel(q, i)}</span>
                </button>
              );
            })}
            <button
              type="button"
              role="tab"
              aria-selected={inReview}
              onClick={() => setState((s) => ({ ...s, step: questions.length, cursor: 0 }))}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors duration-100 ${touch ? "min-h-8" : ""} ${
                inReview ? "bg-loki-selection font-semibold text-loki-fg" : "text-loki-muted hover:bg-loki-hover hover:text-loki-fg"
              }`}
            >
              {complete && <Icon name="check" size={12} className="shrink-0 text-loki-positive" />}
              <span>Review</span>
            </button>
          </div>
          <span className="loki-meta shrink-0">{inReview ? "Review" : `${state.step + 1} / ${questions.length}`}</span>
        </div>
      )}

      {inReview ? (
        <div data-question-review className="flex flex-col gap-2">
          <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
            {questions.map((q, i) => {
              const preview = formatAnswerPreview(answerForQuestion(q, state), isQuestionRequired(q));
              return (
                <button
                  key={`${i}-${q.question}`}
                  type="button"
                  onClick={() => setState((s) => ({ ...s, step: i, cursor: 0 }))}
                  className={`flex w-full items-start justify-between gap-3 rounded-md border border-loki-border bg-loki-well px-3 py-2 text-left transition-colors duration-100 hover:bg-loki-hover ${
                    touch ? "min-h-11" : ""
                  }`}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-xs font-semibold text-loki-muted">{questionTabLabel(q, i)}</span>
                    <span className="loki-truncate text-xs text-loki-muted">{q.question}</span>
                  </div>
                  <span className={`shrink-0 text-right text-sm font-semibold ${preview.missing ? "text-loki-accent" : "text-loki-fg"}`}>{preview.text}</span>
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2">
              <Button size={touch ? "touch" : "sm"} onClick={() => setState((s) => ({ ...s, step: questions.length - 1, cursor: 0 }))}>
                Back
              </Button>
              {!touch && <span className="loki-meta">{hintText}</span>}
            </div>
            <Button
              size={touch ? "touch" : "sm"}
              tone="positive"
              className={touch ? "border-phone-affirm bg-phone-affirm px-4 font-bold text-phone-on-affirm" : undefined}
              onClick={handleSubmit}
              disabled={!complete}
              title={complete ? "Send these answers" : "Answer every required question"}
            >
              Submit
            </Button>
          </div>
        </div>
      ) : current ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-0.5">
            {!many && current.header && <span className="loki-label">{current.header}</span>}
            <div className="text-sm font-semibold text-loki-fg in-[.loki-phone]:font-bold">{current.question}</div>
            {(current.multiSelect || !currentRequired) && (
              <div className="loki-meta">
                {[current.multiSelect ? "Select one or more" : null, !currentRequired ? "Optional" : null].filter(Boolean).join(" · ")}
              </div>
            )}
          </div>

          {current.options.length > 0 ? (
            <div
              role={current.multiSelect ? "group" : "radiogroup"}
              aria-label={current.question}
              className={`flex flex-col gap-1 overflow-y-auto ${touch ? "max-h-72" : "max-h-64"}`}
            >
              {current.options.map((o, oi) => {
                const selected = (state.picked[current.question] ?? []).includes(o.label);
                const focused = !touch && state.cursor === oi;
                const parsed = parseOptionLabel(o.label);
                return (
                  <button
                    key={o.label}
                    type="button"
                    role={current.multiSelect ? "checkbox" : "radio"}
                    aria-checked={selected}
                    data-option={o.label}
                    onMouseEnter={() => setState((s) => ({ ...s, cursor: oi }))}
                    onClick={() => handlePickOption(state.step, o.label)}
                    className={`flex w-full items-start gap-2 rounded-md border px-3 py-2 text-left transition-colors duration-100 ${touch ? "min-h-11" : ""} ${
                      selected
                        ? "border-loki-accent bg-loki-selection text-loki-fg"
                        : focused
                          ? "border-loki-border bg-loki-hover text-loki-fg"
                          : "border-transparent bg-transparent text-loki-fg hover:bg-loki-hover"
                    }`}
                  >
                    {!touch && <span className="loki-mono w-4 shrink-0 pt-0.5 text-xs text-loki-muted">{oi + 1}</span>}
                    {current.multiSelect ? (
                      <span
                        aria-hidden
                        className={`mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-sm border ${
                          selected ? "border-loki-affirm bg-loki-affirm text-loki-on-affirm" : "border-loki-control-border bg-transparent"
                        }`}
                      >
                        {selected && <Icon name="check" size={12} />}
                      </span>
                    ) : (
                      <span
                        aria-hidden
                        className={`mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full border ${
                          selected ? "border-loki-accent bg-loki-accent-soft" : "border-loki-control-border bg-transparent"
                        }`}
                      >
                        {selected && <span className="size-2 rounded-full bg-loki-accent" />}
                      </span>
                    )}
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-loki-fg">{parsed.text}</span>
                        {parsed.recommended && (
                          <span data-recommended className="rounded-sm bg-loki-accent-soft px-2 py-0.5 text-xs font-semibold text-loki-accent">
                            Recommended
                          </span>
                        )}
                      </span>
                      {o.description && <span className="text-xs text-loki-muted">{o.description}</span>}
                    </span>
                  </button>
                );
              })}

              {allowsOther(current) && (
                <div
                  onMouseEnter={() => setState((s) => ({ ...s, cursor: current.options.length }))}
                  className={`flex w-full items-start gap-2 rounded-md border px-3 py-2 transition-colors duration-100 ${touch ? "min-h-11" : ""} ${
                    isOtherActive
                      ? "border-loki-accent bg-loki-selection text-loki-fg"
                      : !touch && state.cursor === current.options.length
                        ? "border-loki-border bg-loki-hover text-loki-fg"
                        : "border-transparent bg-transparent text-loki-fg hover:bg-loki-hover"
                  }`}
                >
                  {!touch && <span className="loki-mono w-4 shrink-0 pt-0.5 text-xs text-loki-muted">{current.options.length + 1}</span>}
                  <button
                    type="button"
                    aria-label={`Other: ${current.question}`}
                    onClick={() => setState((s) => activateOther(questions, s, state.step))}
                    className="mt-0.5 inline-flex shrink-0 items-center bg-transparent p-0"
                  >
                    {current.multiSelect ? (
                      <span
                        aria-hidden
                        className={`inline-flex size-4 items-center justify-center rounded-sm border ${
                          isOtherActive ? "border-loki-affirm bg-loki-affirm text-loki-on-affirm" : "border-loki-control-border bg-transparent"
                        }`}
                      >
                        {isOtherActive && <Icon name="check" size={12} />}
                      </span>
                    ) : (
                      <span
                        aria-hidden
                        className={`inline-flex size-4 items-center justify-center rounded-full border ${
                          isOtherActive ? "border-loki-accent bg-loki-accent-soft" : "border-loki-control-border bg-transparent"
                        }`}
                      >
                        {isOtherActive && <span className="size-2 rounded-full bg-loki-accent" />}
                      </span>
                    )}
                  </button>
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    {isOtherActive ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Field
                          ref={otherInputRef}
                          size={touch ? "touch" : "sm"}
                          value={state.otherText[current.question] ?? ""}
                          onChange={(e) => {
                            const value = e.target.value;
                            setState((s) => setOtherInput(questions, s, state.step, value));
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              e.stopPropagation();
                              handleCommitOther(state.step);
                              return;
                            }
                            if (e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              cardRef.current?.focus({ preventScroll: true });
                              return;
                            }
                            if (e.key === "ArrowUp" && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
                              e.preventDefault();
                              e.stopPropagation();
                              setState((s) => ({ ...s, cursor: Math.max(0, current.options.length - 1) }));
                              cardRef.current?.focus({ preventScroll: true });
                              return;
                            }
                            e.stopPropagation();
                          }}
                          placeholder="Type your own answer…"
                          aria-label={`Other answer: ${current.question}`}
                          autoComplete="off"
                          className="min-w-36 flex-1"
                        />
                        {!many && !current.multiSelect && (
                          <Button
                            size={touch ? "touch" : "sm"}
                            tone="positive"
                            className={touch ? "border-phone-affirm bg-phone-affirm px-4 font-bold text-phone-on-affirm" : undefined}
                            onClick={() => handleCommitOther(state.step)}
                            disabled={!(state.otherText[current.question] ?? "").trim()}
                          >
                            Submit
                          </Button>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setState((s) => activateOther(questions, s, state.step))}
                        className="w-full bg-transparent p-0 text-left text-sm font-semibold text-loki-muted hover:text-loki-fg"
                      >
                        {(state.otherText[current.question] ?? "").trim() || "Other"}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <Field
              ref={freeInputRef}
              size={touch ? "touch" : "sm"}
              value={state.otherText[current.question] ?? ""}
              onChange={(e) => {
                const value = e.target.value;
                setState((s) => setOtherInput(questions, s, state.step, value));
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  handleCommitOther(state.step);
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
              autoComplete="off"
            />
          )}

          {(many || current.multiSelect || current.options.length === 0 || !touch) && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex items-center gap-2">
                {many && state.step > 0 && (
                  <Button size={touch ? "touch" : "sm"} onClick={() => setState((s) => ({ ...s, step: s.step - 1, cursor: 0 }))}>
                    Back
                  </Button>
                )}
                {!touch && <span className="loki-meta">{hintText}</span>}
              </div>
              <div className="flex items-center gap-2">
                {!many && (current.multiSelect || current.options.length === 0) && (
                  <Button
                    size={touch ? "touch" : "sm"}
                    tone="positive"
                    className={touch ? "border-phone-affirm bg-phone-affirm px-4 font-bold text-phone-on-affirm" : undefined}
                    onClick={handleAdvance}
                    disabled={!complete}
                    title={complete ? "Send this answer" : "Pick or type an answer"}
                  >
                    Submit
                  </Button>
                )}
                {showNextButton && (
                  <Button
                    size={touch ? "touch" : "sm"}
                    tone={currentAnswered ? "positive" : "quiet"}
                    className={touch && currentAnswered ? "border-phone-affirm bg-phone-affirm px-4 font-bold text-phone-on-affirm" : undefined}
                    onClick={handleAdvance}
                    disabled={currentRequired && !currentAnswered}
                  >
                    {!currentAnswered && !currentRequired ? "Skip" : state.step === questions.length - 1 ? "Review" : "Next"}
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
