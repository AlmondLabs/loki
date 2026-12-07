import { useState } from "react";
import type { PendingQuestion } from "../../../core/attention/model.ts";
import { Button, Chip, Dot, Field } from "../components";

export function QuestionCard(props: { question: PendingQuestion; onAnswer: (answers: Record<string, string | string[]>) => void; touch?: boolean }) {
  return <QuestionCardFor key={props.question.requestId} {...props} />;
}

function QuestionCardFor({
  question,
  onAnswer,
  touch = false,
}: {
  question: PendingQuestion;
  onAnswer: (answers: Record<string, string | string[]>) => void;
  touch?: boolean;
}) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Partial<Record<string, string>>>({});
  const [peek, setPeek] = useState<string | null>(null);

  const many = question.questions.length > 1;
  const answerFor = (q: PendingQuestion["questions"][number]): string | string[] | null => {
    const free = other[q.question]?.trim();
    const sel = picked[q.question] ?? [];
    if (q.multiSelect) {
      const all = [...sel, ...(free ? [free] : [])];
      return all.length ? all : null;
    }
    return free || sel[0] || null;
  };
  const complete = question.questions.length > 0 && question.questions.every((q) => answerFor(q) !== null);
  const submit = () => {
    if (!complete) return;
    const answers: Record<string, string | string[]> = {};
    for (const q of question.questions) {
      const answer = answerFor(q);
      if (answer !== null) answers[q.question] = answer;
    }
    onAnswer(answers);
  };
  const toggle = (q: PendingQuestion["questions"][number], label: string) =>
    setPicked((p) => {
      const cur = p[q.question] ?? [];
      if (q.multiSelect) return { ...p, [q.question]: cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label] };
      return { ...p, [q.question]: cur[0] === label ? [] : [label] };
    });

  return (
    <div
      data-question
      className="grid flex-none gap-2 overflow-y-auto overflow-x-hidden border-t border-loki-accent bg-loki-brass-soft px-5 py-2 in-[.loki-phone]:mx-3 in-[.loki-phone]:mt-2 in-[.loki-phone]:p-3 in-[.loki-phone]:border in-[.loki-phone]:border-loki-border in-[.loki-phone]:rounded-xl in-[.loki-phone]:bg-loki-panel"
      style={{ maxHeight: touch ? "70%" : "38%" }}
    >
      {question.questions.map((q, qi) => {
        const sel = picked[q.question] ?? [];
        const shown = q.options.find((o) => o.label === peek) ?? q.options.find((o) => sel.includes(o.label));
        return (
          <div key={qi} className="grid gap-2">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="loki-label text-loki-accent in-[.loki-phone]:text-loki-fg">
                {qi === 0 ? (many ? `Asks you · ${question.questions.length}` : "Asks you") : `${qi + 1}`}
              </span>
              {q.header && <span className="loki-label">{q.header}</span>}
              <span className="font-sans text-sm font-semibold text-loki-fg in-[.loki-phone]:font-bold">{q.question}</span>
            </div>
            <div
              role={q.multiSelect ? "group" : "radiogroup"}
              aria-label={q.question}
              className="flex flex-wrap items-center gap-2"
              onMouseLeave={() => setPeek(null)}
            >
              {q.options.map((o) => {
                const on = sel.includes(o.label);
                return (
                  <Chip
                    key={o.label}
                    role={q.multiSelect ? "checkbox" : "radio"}
                    aria-checked={on}
                    active={on}
                    onClick={() => toggle(q, o.label)}
                    onMouseEnter={() => setPeek(o.label)}
                    onFocus={() => setPeek(o.label)}
                  >
                    {q.multiSelect ? (
                      <span
                        aria-hidden
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: 2,
                          border: `1px solid ${on ? "var(--loki-on-affirm)" : "var(--loki-muted)"}`,
                          background: on ? "var(--loki-on-affirm)" : "transparent",
                        }}
                      />
                    ) : (
                      <Dot size={8} color={on ? "var(--loki-on-affirm)" : "var(--loki-muted)"} ring={!on} aria-hidden />
                    )}
                    {o.label}
                  </Chip>
                );
              })}
              {q.options.length === 0 || many ? (
                <Field
                  size="sm"
                  value={other[q.question] ?? ""}
                  onChange={(e) => setOther((o) => ({ ...o, [q.question]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      submit();
                    }
                    e.stopPropagation();
                  }}
                  placeholder={q.options.length === 0 ? "Your answer…" : "Or your own…"}
                  aria-label={`Other answer: ${q.question}`}
                  autoComplete="off"
                  className="flex-[1_1_140px]"
                  style={{ minWidth: 120 }}
                />
              ) : null}
              {qi === question.questions.length - 1 && (
                <>
                  <span className="flex-1" />
                  <Button
                    size={touch ? "touch" : "sm"}
                    tone="positive"
                    className={touch ? "border-phone-affirm bg-phone-affirm text-phone-on-affirm font-bold px-4" : undefined}
                    onClick={submit}
                    disabled={!complete}
                    title={complete ? "Send these answers" : many ? "Answer every question" : "Pick one, or type below"}
                  >
                    Answer
                  </Button>
                </>
              )}
            </div>
            {q.options.some((o) => o.description) && (
              <div className="loki-meta" style={{ lineHeight: 1.4, marginLeft: 2, minHeight: "1.4em" }} aria-live="polite">
                {shown?.description ?? (sel.length ? "" : touch ? "Tap an option for details" : "Hover over an option for details")}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
