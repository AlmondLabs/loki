import type { AskQuestion } from "../../../core/attention/content.ts";

export interface ParsedOptionLabel {
  text: string;
  recommended: boolean;
}

export interface QuestionDraftState {
  step: number;
  cursor: number;
  picked: Partial<Record<string, string[]>>;
  otherText: Partial<Record<string, string>>;
  otherActive: Partial<Record<string, boolean>>;
}

export interface QuestionStepResult {
  state: QuestionDraftState;
  submit: Record<string, string | string[]> | null;
}

const LEADING_RECOMMENDED = /^\(recommended\)\s*/i;
const TRAILING_RECOMMENDED = /\s*\(recommended\)$/i;

/** Strips a leading or trailing `(Recommended)` marker for badge rendering while preserving the raw label for submission. */
export function parseOptionLabel(label: string): ParsedOptionLabel {
  if (LEADING_RECOMMENDED.test(label)) {
    const text = label.replace(LEADING_RECOMMENDED, "").trim();
    return { text: text || label, recommended: true };
  }
  if (TRAILING_RECOMMENDED.test(label)) {
    const text = label.replace(TRAILING_RECOMMENDED, "").trim();
    return { text: text || label, recommended: true };
  }
  return { text: label, recommended: false };
}

export function questionTabLabel(q: Pick<AskQuestion, "header">, index: number): string {
  const header = q.header?.trim();
  return header || String(index + 1);
}

export function recommendedOptionFor(q: AskQuestion): string | null {
  if (q.multiSelect) return null;
  const hit = q.options.find((o) => parseOptionLabel(o.label).recommended);
  return hit ? hit.label : null;
}

export function canApplyRecommended(questions: readonly AskQuestion[], state: QuestionDraftState): boolean {
  if (questions.length <= 1) return false;
  let fillsAny = false;
  for (const q of questions) {
    if (isQuestionAnswered(q, state)) continue;
    const rec = recommendedOptionFor(q);
    if (rec !== null) fillsAny = true;
    else if (isQuestionRequired(q)) return false;
  }
  return fillsAny;
}

export function applyRecommended(questions: readonly AskQuestion[], state: QuestionDraftState): QuestionDraftState {
  const picked: Partial<Record<string, string[]>> = { ...state.picked };
  const otherActive: Partial<Record<string, boolean>> = { ...state.otherActive };
  for (const q of questions) {
    if (isQuestionAnswered(q, state)) continue;
    const rec = recommendedOptionFor(q);
    if (rec === null) continue;
    picked[q.question] = [rec];
    otherActive[q.question] = false;
  }
  return { ...state, picked, otherActive, step: questions.length, cursor: 0 };
}

export function isQuestionRequired(q: Pick<AskQuestion, "required">): boolean {
  return q.required !== false;
}

export function allowsOther(q: Pick<AskQuestion, "options" | "allowOther">): boolean {
  return q.options.length > 0 && q.allowOther !== false;
}

export function rowCountFor(q: Pick<AskQuestion, "options" | "allowOther">): number {
  return q.options.length + (allowsOther(q) ? 1 : 0);
}

export function createQuestionState(_questions: readonly AskQuestion[]): QuestionDraftState {
  return { step: 0, cursor: 0, picked: {}, otherText: {}, otherActive: {} };
}

export function answerForQuestion(q: AskQuestion, state: QuestionDraftState): string | string[] | null {
  const free = state.otherText[q.question]?.trim() ?? "";
  if (q.options.length === 0) return free || null;
  if (q.multiSelect) {
    const sel = state.picked[q.question] ?? [];
    const all = state.otherActive[q.question] && free ? [...sel, free] : sel;
    return all.length ? all : null;
  }
  if (state.otherActive[q.question]) return free || null;
  return state.picked[q.question]?.[0] ?? null;
}

export function isQuestionAnswered(q: AskQuestion, state: QuestionDraftState): boolean {
  return answerForQuestion(q, state) !== null;
}

export function isAllComplete(questions: readonly AskQuestion[], state: QuestionDraftState): boolean {
  return questions.length > 0 && questions.every((q) => !isQuestionRequired(q) || isQuestionAnswered(q, state));
}

export function buildQuestionAnswers(questions: readonly AskQuestion[], state: QuestionDraftState): Record<string, string | string[]> {
  const answers: Record<string, string | string[]> = {};
  for (const q of questions) {
    const answer = answerForQuestion(q, state);
    if (answer !== null) answers[q.question] = answer;
  }
  return answers;
}

export function nextStepAfter(questions: readonly AskQuestion[], state: QuestionDraftState, fromStep: number): number {
  if (questions.length <= 1) return 0;
  for (let i = fromStep + 1; i < questions.length; i++) {
    if (!isQuestionAnswered(questions[i], state)) return i;
  }
  for (let i = 0; i < fromStep; i++) {
    if (!isQuestionAnswered(questions[i], state)) return i;
  }
  return questions.length;
}

export function pickOption(questions: readonly AskQuestion[], state: QuestionDraftState, questionIndex: number, optionLabel: string): QuestionStepResult {
  const q = questionIndex >= 0 ? questions.at(questionIndex) : undefined;
  if (!q) return { state, submit: null };
  const optionIndex = q.options.findIndex((o) => o.label === optionLabel);
  const cursor = optionIndex >= 0 ? optionIndex : state.cursor;

  if (q.multiSelect) {
    const cur = state.picked[q.question] ?? [];
    const nextSel = cur.includes(optionLabel) ? cur.filter((l) => l !== optionLabel) : [...cur, optionLabel];
    const nextState: QuestionDraftState = {
      ...state,
      cursor,
      picked: { ...state.picked, [q.question]: nextSel },
    };
    return { state: nextState, submit: null };
  }

  const nextState: QuestionDraftState = {
    ...state,
    cursor,
    picked: { ...state.picked, [q.question]: [optionLabel] },
    otherActive: { ...state.otherActive, [q.question]: false },
  };
  if (questions.length === 1) {
    return { state: nextState, submit: buildQuestionAnswers(questions, nextState) };
  }
  return {
    state: { ...nextState, step: nextStepAfter(questions, nextState, questionIndex), cursor: 0 },
    submit: null,
  };
}

export function activateOther(questions: readonly AskQuestion[], state: QuestionDraftState, questionIndex: number): QuestionDraftState {
  const q = questionIndex >= 0 ? questions.at(questionIndex) : undefined;
  if (!q || !allowsOther(q)) return state;
  return {
    ...state,
    cursor: q.options.length,
    picked: q.multiSelect ? state.picked : { ...state.picked, [q.question]: [] },
    otherActive: { ...state.otherActive, [q.question]: true },
  };
}

export function setOtherInput(questions: readonly AskQuestion[], state: QuestionDraftState, questionIndex: number, value: string): QuestionDraftState {
  const q = questionIndex >= 0 ? questions.at(questionIndex) : undefined;
  if (!q) return state;
  return {
    ...state,
    otherText: { ...state.otherText, [q.question]: value },
    ...(allowsOther(q) ? { otherActive: { ...state.otherActive, [q.question]: true } } : {}),
  };
}

export function commitOther(questions: readonly AskQuestion[], state: QuestionDraftState, questionIndex: number): QuestionStepResult {
  const q = questionIndex >= 0 ? questions.at(questionIndex) : undefined;
  if (!q) return { state, submit: null };
  const free = state.otherText[q.question]?.trim() ?? "";
  const valid = free.length > 0 || !isQuestionRequired(q) || (q.multiSelect && (state.picked[q.question]?.length ?? 0) > 0);
  if (!valid) return { state, submit: null };

  if (questions.length === 1) {
    return isAllComplete(questions, state) ? { state, submit: buildQuestionAnswers(questions, state) } : { state, submit: null };
  }
  return {
    state: { ...state, step: nextStepAfter(questions, state, questionIndex), cursor: 0 },
    submit: null,
  };
}

export function advanceStep(questions: readonly AskQuestion[], state: QuestionDraftState): QuestionStepResult {
  if (questions.length === 0) return { state, submit: null };
  if (questions.length === 1) {
    return isAllComplete(questions, state) ? { state, submit: buildQuestionAnswers(questions, state) } : { state, submit: null };
  }
  if (state.step >= questions.length) {
    return isAllComplete(questions, state) ? { state, submit: buildQuestionAnswers(questions, state) } : { state, submit: null };
  }
  return {
    state: { ...state, step: Math.min(state.step + 1, questions.length), cursor: 0 },
    submit: null,
  };
}

export interface QuestionKeyResult {
  handled: boolean;
  state: QuestionDraftState;
  submit: Record<string, string | string[]> | null;
  escape: boolean;
}

const unhandledKey = (state: QuestionDraftState): QuestionKeyResult => ({ handled: false, state, submit: null, escape: false });

const handledKey = (state: QuestionDraftState, submit: Record<string, string | string[]> | null = null): QuestionKeyResult => ({
  handled: true,
  state,
  submit,
  escape: false,
});

export function reduceQuestionKey(questions: readonly AskQuestion[], state: QuestionDraftState, key: string): QuestionKeyResult {
  if (key === "Escape") return { handled: true, state, submit: null, escape: true };

  const many = questions.length > 1;
  if (many && key === "ArrowLeft") return handledKey({ ...state, step: Math.max(0, state.step - 1), cursor: 0 });
  if (many && key === "ArrowRight") return handledKey({ ...state, step: Math.min(questions.length, state.step + 1), cursor: 0 });

  if (many && state.step >= questions.length) {
    if (key !== "Enter") return unhandledKey(state);
    return handledKey(state, isAllComplete(questions, state) ? buildQuestionAnswers(questions, state) : null);
  }

  const current = state.step >= 0 ? questions.at(state.step) : undefined;
  if (!current || current.options.length === 0) return unhandledKey(state);

  const totalRows = rowCountFor(current);
  const hasOther = allowsOther(current);

  if (key === "ArrowDown" || key === "j") return handledKey({ ...state, cursor: (state.cursor + 1) % totalRows });
  if (key === "ArrowUp" || key === "k") return handledKey({ ...state, cursor: (state.cursor - 1 + totalRows) % totalRows });

  if (/^[1-9]$/.test(key)) {
    const idx = Number(key) - 1;
    const pickedOpt = current.options.at(idx);
    if (pickedOpt) {
      const res = pickOption(questions, state, state.step, pickedOpt.label);
      return handledKey(res.state, res.submit);
    }
    if (hasOther && idx === current.options.length) return handledKey(activateOther(questions, state, state.step));
    return unhandledKey(state);
  }

  if (key === " ") {
    const cursorOpt = state.cursor >= 0 ? current.options.at(state.cursor) : undefined;
    if (cursorOpt) {
      const res = pickOption(questions, state, state.step, cursorOpt.label);
      return handledKey(res.state, res.submit);
    }
    if (hasOther) return handledKey(activateOther(questions, state, state.step));
    return unhandledKey(state);
  }

  if (key === "Enter") {
    const cursorOpt = state.cursor >= 0 ? current.options.at(state.cursor) : undefined;
    if (current.multiSelect) {
      if (hasOther && state.cursor === current.options.length && !state.otherActive[current.question]) {
        return handledKey(activateOther(questions, state, state.step));
      }
      if (isQuestionAnswered(current, state) || !isQuestionRequired(current)) {
        const res = advanceStep(questions, state);
        return handledKey(res.state, res.submit);
      }
      if (cursorOpt) {
        const res = pickOption(questions, state, state.step, cursorOpt.label);
        return handledKey(res.state, res.submit);
      }
      return unhandledKey(state);
    }
    if (cursorOpt) {
      const res = pickOption(questions, state, state.step, cursorOpt.label);
      return handledKey(res.state, res.submit);
    }
    if (hasOther) return handledKey(activateOther(questions, state, state.step));
  }

  return unhandledKey(state);
}
