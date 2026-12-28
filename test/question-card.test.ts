import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AskQuestion } from "../core/attention/content.ts";
import type { PendingQuestion } from "../core/attention/model.ts";
import { QuestionCard } from "../app/src/chat/question-card.tsx";
import {
  activateOther,
  advanceStep,
  answerForQuestion,
  applyRecommended,
  buildQuestionAnswers,
  canApplyRecommended,
  commitOther,
  createQuestionState,
  isAllComplete,
  parseOptionLabel,
  pickOption,
  reduceQuestionKey,
  setOtherInput,
} from "../app/src/chat/question-model.ts";

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);

const singleChoice: AskQuestion = {
  question: "How should we close it out in Jira?",
  header: "Jira closeout",
  options: [{ label: "(Recommended) Comment with PR evidence", description: "Matches the parent ticket" }, { label: "Comment only" }],
  multiSelect: false,
};

const multiChoice: AskQuestion = {
  question: "Which regions?",
  header: "Regions",
  options: [
    { label: "us-east", description: "Virginia" },
    { label: "eu-west", description: "Ireland" },
  ],
  multiSelect: true,
};

const optionalNote: AskQuestion = {
  question: "Release note",
  header: "Note",
  options: [],
  multiSelect: false,
  required: false,
};

describe("question-model: option labels and single- vs multi-select behavior", () => {
  test("parseOptionLabel strips leading or trailing (Recommended) while preserving the raw submission label", () => {
    expect(parseOptionLabel("(Recommended) Use Postgres")).toEqual({ text: "Use Postgres", recommended: true });
    expect(parseOptionLabel("Use Postgres (recommended)")).toEqual({ text: "Use Postgres", recommended: true });
    expect(parseOptionLabel("Use Mongo")).toEqual({ text: "Use Mongo", recommended: false });
  });

  test("single-question single-select submits immediately when an option is picked, ignoring stale Other text", () => {
    const qs = [singleChoice];
    let state = createQuestionState(qs);
    state = activateOther(qs, state, 0);
    state = setOtherInput(qs, state, 0, "typed earlier");
    expect(answerForQuestion(singleChoice, state)).toBe("typed earlier");

    const res = pickOption(qs, state, 0, "(Recommended) Comment with PR evidence");
    expect(res.submit).toEqual({
      "How should we close it out in Jira?": "(Recommended) Comment with PR evidence",
    });
  });

  test("single-question multi-select toggles options without submitting until advanceStep", () => {
    const qs = [multiChoice];
    let state = createQuestionState(qs);

    const r1 = pickOption(qs, state, 0, "us-east");
    expect(r1.submit).toBeNull();
    state = r1.state;

    const r2 = pickOption(qs, state, 0, "eu-west");
    expect(r2.submit).toBeNull();
    state = r2.state;

    const r3 = advanceStep(qs, state);
    expect(r3.submit).toEqual({ "Which regions?": ["us-east", "eu-west"] });
  });

  test("multi-question single-select advances to the next unanswered step and then Review", () => {
    const qs = [singleChoice, multiChoice];
    let state = createQuestionState(qs);
    const r1 = pickOption(qs, state, 0, "Comment only");
    expect(r1.submit).toBeNull();
    expect(r1.state.step).toBe(1);
    state = r1.state;

    const r2 = pickOption(qs, state, 1, "us-east");
    expect(r2.submit).toBeNull();
    expect(r2.state.step).toBe(1);
    state = r2.state;

    const r3 = advanceStep(qs, state);
    expect(r3.submit).toBeNull();
    expect(r3.state.step).toBe(2);
    expect(isAllComplete(qs, r3.state)).toBe(true);

    const r4 = advanceStep(qs, r3.state);
    expect(r4.submit).toEqual({
      "How should we close it out in Jira?": "Comment only",
      "Which regions?": ["us-east"],
    });
  });

  test("optional questions do not block completion and are omitted when unanswered", () => {
    const qs = [singleChoice, optionalNote];
    let state = createQuestionState(qs);
    expect(isAllComplete(qs, state)).toBe(false);

    state = pickOption(qs, state, 0, "Comment only").state;
    expect(isAllComplete(qs, state)).toBe(true);
    expect(buildQuestionAnswers(qs, state)).toEqual({
      "How should we close it out in Jira?": "Comment only",
    });
  });

  test("commitOther submits on a single question and advances on multi-question", () => {
    const one = [singleChoice];
    let s1 = activateOther(one, createQuestionState(one), 0);
    s1 = setOtherInput(one, s1, 0, "Close as won't fix");
    expect(commitOther(one, s1, 0).submit).toEqual({
      "How should we close it out in Jira?": "Close as won't fix",
    });

    const two = [singleChoice, optionalNote];
    let s2 = activateOther(two, createQuestionState(two), 0);
    s2 = setOtherInput(two, s2, 0, "Close as won't fix");
    const advanced = commitOther(two, s2, 0);
    expect(advanced.submit).toBeNull();
    expect(advanced.state.step).toBe(1);
  });

  test("reduceQuestionKey handles Escape, ArrowUp/ArrowDown wrap-around, 1-9 shortcuts, ArrowLeft/ArrowRight, Space toggle, and Review Enter", () => {
    const qs = [singleChoice, multiChoice];
    let state = createQuestionState(qs);

    const esc = reduceQuestionKey(qs, state, "Escape");
    expect(esc).toMatchObject({ handled: true, escape: true, submit: null });

    // Wrap around across 2 options + Other row (3 total rows)
    state = reduceQuestionKey(qs, state, "ArrowUp").state;
    expect(state.cursor).toBe(2);
    state = reduceQuestionKey(qs, state, "ArrowDown").state;
    expect(state.cursor).toBe(0);

    // Pressing "3" activates Other on question 0
    const activate = reduceQuestionKey(qs, state, "3");
    expect(activate.handled).toBe(true);
    expect(activate.state.otherActive[singleChoice.question]).toBe(true);

    // Pressing "2" picks option 2 on question 0 and advances to question 1
    const picked = reduceQuestionKey(qs, state, "2");
    expect(picked.submit).toBeNull();
    expect(picked.state.step).toBe(1);
    state = picked.state;

    // Multi-select: Space toggles option 0, Enter advances to Review (step 2)
    state = reduceQuestionKey(qs, state, " ").state;
    expect(state.picked[multiChoice.question]).toEqual(["us-east"]);
    state = reduceQuestionKey(qs, state, "Enter").state;
    expect(state.step).toBe(2);

    // ArrowLeft / ArrowRight navigate between Review and questions
    state = reduceQuestionKey(qs, state, "ArrowLeft").state;
    expect(state.step).toBe(1);
    state = reduceQuestionKey(qs, state, "ArrowRight").state;
    expect(state.step).toBe(2);

    // Enter on Review submits all answers
    const submitted = reduceQuestionKey(qs, state, "Enter");
    expect(submitted.submit).toEqual({
      "How should we close it out in Jira?": "Comment only",
      "Which regions?": ["us-east"],
    });
  });
});

describe("QuestionCard rendering", () => {
  test("single-question renders vertical options with always-visible descriptions, Recommended badge, Other row, and no tablist", () => {
    const q: PendingQuestion = { requestId: "q1", input: {}, questions: [singleChoice], at: "2026-12-08T10:00:00Z" };
    const out = html(createElement(QuestionCard, { question: q, onAnswer: () => {} }));
    expect(out).not.toContain('role="tablist"');
    expect(out).toContain("How should we close it out in Jira?");
    expect(out).toContain("Comment with PR evidence");
    expect(out).toContain("data-recommended");
    expect(out).toContain("Recommended");
    expect(out).toContain("Matches the parent ticket");
    expect(out).toContain(">Other<");
  });

  test("multi-question renders header tabs and Review tab, showing only the active question", () => {
    const q: PendingQuestion = {
      requestId: "q2",
      input: {},
      questions: [singleChoice, multiChoice],
      at: "2026-12-08T10:00:00Z",
    };
    const out = html(createElement(QuestionCard, { question: q, onAnswer: () => {} }));
    expect(out).toContain('role="tablist"');
    expect(out).toContain("Jira closeout");
    expect(out).toContain("Regions");
    expect(out).toContain("Review");
    expect(out).toContain("1 / 2");
    expect(out).toContain(">How should we close it out in Jira?<");
    expect(out).not.toContain(">Which regions?<");
  });

  test("canApplyRecommended and applyRecommended fill unanswered recommended choices and jump to Review", () => {
    const recTwo: AskQuestion = {
      question: "Work mode?",
      options: [{ label: "On-site (Recommended)" }, { label: "Hybrid" }],
      multiSelect: false,
    };
    const qs = [singleChoice, recTwo];
    let state = createQuestionState(qs);
    expect(canApplyRecommended(qs, state)).toBe(true);

    // Keep an explicit user choice while filling the remaining unanswered question.
    state = pickOption(qs, state, 0, "Comment only").state;
    expect(canApplyRecommended(qs, state)).toBe(true);

    const applied = applyRecommended(qs, state);
    expect(applied.step).toBe(2);
    expect(buildQuestionAnswers(qs, applied)).toEqual({
      "How should we close it out in Jira?": "Comment only",
      "Work mode?": "On-site (Recommended)",
    });
    expect(canApplyRecommended(qs, applied)).toBe(false);
    expect(canApplyRecommended([singleChoice, multiChoice], createQuestionState([singleChoice, multiChoice]))).toBe(false);
  });

  test("touch mode uses min-h-11 tap rows and omits the legacy terminal key legend", () => {
    const q: PendingQuestion = { requestId: "q3", input: {}, questions: [singleChoice], at: "2026-12-08T10:00:00Z" };
    const out = html(createElement(QuestionCard, { question: q, onAnswer: () => {}, touch: true }));
    expect(out).toContain("min-h-11");
    expect(out).not.toContain("Esc to type below");
  });

  test("multi-question without header renders compact numeric tab labels instead of Q1/Q2", () => {
    const q: PendingQuestion = {
      requestId: "q4",
      input: {},
      questions: [
        { question: "First choice?", options: [{ label: "A" }], multiSelect: false },
        { question: "Second choice?", options: [{ label: "B" }], multiSelect: false },
      ],
      at: "2026-12-28T10:00:00Z",
    };
    const out = html(createElement(QuestionCard, { question: q, who: "friday asks", onAnswer: () => {}, onDismiss: () => {} }));
    expect(out).toContain(">1<");
    expect(out).toContain(">2<");
    expect(out).not.toContain(">Q1<");
    expect(out).not.toContain(">Q2<");
    expect(out).toContain('aria-label="Dismiss question"');
    expect(out).not.toContain("Esc to type below");
  });

  test("standalone free-text question renders a multi-line textarea", () => {
    const q: PendingQuestion = { requestId: "q5", input: {}, questions: [optionalNote], at: "2026-12-28T10:00:00Z" };
    const out = html(createElement(QuestionCard, { question: q, onAnswer: () => {} }));
    expect(out).toContain("<textarea");
    expect(out).not.toContain("Esc to type below");
  });
});
