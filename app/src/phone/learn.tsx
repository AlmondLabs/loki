import { useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { GaugeIcon, MessagesSquareIcon, RepeatIcon, type LucideIcon } from "lucide-react";
import { useNow } from "../components/use-now";
import { ANSWERS, describeGap, isNew, previews, type Grade } from "../../../core/learn/fsrs.ts";
import { learnTitle, updatedSinceReview, type CardSource, type CardWithSchedule, type Lead } from "../../../core/learn/model.ts";
import { lessonBrief } from "../../../core/learn/extract.ts";
import type { Learn as LearnModel } from "../shell/use-learn";
import type { useDeckPass } from "../learn/use-deck-pass";
import { ago } from "../shared/ago";
import { Glyph } from "../shared/icons";
import { WELCOME_LINE, welcomeRows, type WelcomeRow } from "../learn/welcome";
import { avatarUrl } from "../workspace/env";
import { Button, sentence } from "../components";
import { useLeave, type LeaveFrames } from "../kit/leave";
import { lastInput, prefersReducedMotion } from "../kit/motion";
import { spring } from "../kit/spring";
import { Avatar, MenuRow, RowGroup, SkeletonCard, SkeletonRows } from "./rows";
import { navigate, type LearnPage } from "./router";
import { BackButton, PHONE_EMPTY, PHONE_LIST, PHONE_META, PHONE_PAGE, PHONE_TYPE, Scroll, TopBar, safeX } from "./ui";

const LEARN_CARD_CLS = "loki-phone-learn-card grid gap-4 p-4 border border-loki-border rounded-xl bg-loki-panel";
const LEARN_ROW_ACTION = "flex-none self-center min-h-11 px-3 border border-loki-border rounded-lg bg-transparent text-loki-fg font-bold cursor-pointer";

export type DeckPass = ReturnType<typeof useDeckPass>;

export function Learn({
  view,
  recall,
  pass,
  banner,
  backLabel = "home",
  onBack,
  onBegin,
  onOpen,
}: {
  view: LearnPage | undefined;
  recall: LearnModel;
  pass: DeckPass;
  banner: ReactNode;
  backLabel?: string;
  onBack: () => void;
  onBegin: (agentId: string, conversationId: string, brief: string, title: string) => void;
  onOpen: (agentId: string, conversationId: string) => void;
}) {
  const back = <BackButton onClick={onBack} label={backLabel} />;
  if (view === "review") return <Review recall={recall} pass={pass} banner={banner} back={back} />;
  if (view === "leads") return <Leads recall={recall} banner={banner} back={back} onBegin={onBegin} onOpen={onOpen} />;
  if (view === "lessons") return <Lessons recall={recall} banner={banner} back={back} onBegin={onBegin} onOpen={onOpen} />;
  if (view === "deleted") return <Deleted recall={recall} banner={banner} back={back} />;
  return <LearnHome recall={recall} banner={banner} back={back} />;
}

const openLearn = (view: LearnPage) => navigate({ kind: "learn", view });

function LearnHome({ recall, banner, back }: { recall: LearnModel; banner: ReactNode; back: ReactNode }) {
  const snap = recall.snap;
  const deleted = snap ? snap.rejected.length + snap.dismissed_leads.length : 0;
  return (
    <div className={PHONE_PAGE}>
      <TopBar left={back} title="Learn" banner={banner} />
      <Scroll flush memory="learn">
        {!snap ? (
          <SkeletonRows label="Loading Learn…" rows={4} />
        ) : (
          <>
            {snap.cards.length === 0 && snap.leads.length === 0 && !snap.worker.enabled && <Off dailyCap={snap.worker.daily_cap} />}
            <RowGroup>
              <MenuRow
                icon="refresh"
                label="Review"
                aside={recall.due ? `${recall.due} due` : snap.cards.length ? "Nothing due" : null}
                page
                launch="learn-review"
                onClick={() => openLearn("review")}
              />
              <MenuRow icon="learn" label="Leads" aside={snap.leads.length || null} page launch="learn-leads" onClick={() => openLearn("leads")} />
              <MenuRow
                icon="desk"
                label="Lessons under way"
                aside={snap.lessons.length || null}
                page
                launch="learn-lessons"
                onClick={() => openLearn("lessons")}
              />
              <MenuRow icon="trash" label="Deleted" aside={deleted || null} page launch="learn-deleted" onClick={() => openLearn("deleted")} />
            </RowGroup>
          </>
        )}
      </Scroll>
    </div>
  );
}

function Review({ recall, pass, banner, back }: { recall: LearnModel; pass: DeckPass; banner: ReactNode; back: ReactNode }) {
  const cards = recall.snap?.cards ?? [];
  const { current } = pass;
  return (
    <div className={PHONE_PAGE}>
      <TopBar
        left={back}
        title="Review"
        sub={`${recall.due} due · ${cards.length} card${cards.length === 1 ? "" : "s"}${current && pass.total ? ` · ${pass.passed.size + 1} of ${pass.total}` : ""}`}
        progress={pass.total ? pass.passed.size / pass.total : null}
        banner={banner}
      />
      <Scroll>
        <div className="grid gap-4" style={{ paddingBottom: "var(--phone-safe-bottom)" }}>
          {!recall.snap ? (
            <SkeletonCard compact label="Loading the cards…" />
          ) : !current && cards.length === 0 && !recall.snap.worker.enabled ? (
            <Off dailyCap={recall.snap.worker.daily_cap} />
          ) : !current ? (
            <Rest cards={cards.length} passed={pass.passed.size} nextDue={pass.nextDue} />
          ) : (
            <PhoneCard
              key={current.card.id}
              c={current}
              position={pass.passed.size + 1}
              total={pass.total}
              revealed={pass.revealed}
              onReveal={pass.reveal}
              onAnswer={(g) => {
                void recall.grade(current.card.id, g);
                pass.advance();
              }}
              onDelete={() => {
                void recall.remove(current.card.id);
                pass.advance();
              }}
              onUndo={() => void recall.undo()}
            />
          )}
        </div>
      </Scroll>
    </div>
  );
}

const DEPTH: Record<Lead["depth"], string> = { primer: "A primer · one sitting", course: "A course · several sittings" };

function Leads({
  recall,
  banner,
  back,
  onBegin,
  onOpen,
}: {
  recall: LearnModel;
  banner: ReactNode;
  back: ReactNode;
  onBegin: (agentId: string, conversationId: string, brief: string, title: string) => void;
  onOpen: (agentId: string, conversationId: string) => void;
}) {
  const snap = recall.snap;
  const leads = snap?.leads ?? [];
  const start = async (id: string) => {
    const lesson = await recall.startLead(id);
    if (lesson) onBegin(lesson.agentId, lesson.conversationId, lesson.brief, lesson.title);
  };
  return (
    <div className={PHONE_PAGE}>
      <TopBar left={back} title="Leads" sub={snap ? `${leads.length} lead${leads.length === 1 ? "" : "s"}` : undefined} banner={banner} />
      <Scroll>
        <div className="grid gap-4" style={{ paddingBottom: "var(--phone-safe-bottom)" }}>
          {!snap ? (
            <SkeletonCard compact label="Loading the leads…" />
          ) : leads.length === 0 ? (
            <div className={`${PHONE_EMPTY} py-6`} style={{ ...safeX(), ...PHONE_TYPE.body }}>
              <p className="m-0 font-bold text-loki-fg" style={PHONE_TYPE.emph}>
                No leads yet
              </p>
              <p className="m-0">
                {snap.worker.enabled
                  ? "When a chat goes quiet, Learn names what went by in it without being understood: a concept, an acronym, something you took the agent's word for. Each is a lesson away."
                  : "Leads come from Learn on the Mac, and it is off. Turn it on from the Mac: Learn, or Preferences › Learn."}
              </p>
            </div>
          ) : (
            leads.map((l) => {
              const busy = recall.starting === l.id;
              return (
                <section key={l.id} aria-label={`Lead: ${l.title}`} className={LEARN_CARD_CLS}>
                  <Source source={l.source} at={l.created_at} />
                  <div className="font-bold leading-tight whitespace-pre-wrap [overflow-wrap:anywhere]" style={PHONE_TYPE.title}>
                    {l.title}
                  </div>
                  <p className="m-0 italic text-loki-muted [overflow-wrap:anywhere]" style={PHONE_TYPE.body}>
                    {l.why}
                  </p>
                  <p className={`${PHONE_META} m-0`} style={PHONE_TYPE.meta}>
                    {DEPTH[l.depth]}
                  </p>
                  <Button size="touch" tone="positive" block className="justify-center" disabled={recall.starting !== null} onClick={() => void start(l.id)}>
                    {busy ? "Starting the lesson…" : "Start the lesson"}
                  </Button>
                  <div className="flex justify-between gap-2 flex-wrap">
                    <Button size="touch" onClick={() => void recall.dismissLead(l.id)}>
                      Not This
                    </Button>
                    {l.source.agent_id && l.source.conversation_id && (
                      <Button
                        size="touch"
                        tone="paper"
                        onClick={() => {
                          const { agent_id: agentId, conversation_id: conversationId } = l.source;
                          if (agentId && conversationId) onOpen(agentId, conversationId);
                        }}
                      >
                        Where It Came Up
                      </Button>
                    )}
                  </div>
                </section>
              );
            })
          )}
        </div>
      </Scroll>
    </div>
  );
}

function Lessons({
  recall,
  banner,
  back,
  onBegin,
  onOpen,
}: {
  recall: LearnModel;
  banner: ReactNode;
  back: ReactNode;
  onBegin: (agentId: string, conversationId: string, brief: string, title: string) => void;
  onOpen: (agentId: string, conversationId: string) => void;
}) {
  const snap = recall.snap;
  const lessons = snap?.lessons ?? [];
  return (
    <div className={PHONE_PAGE}>
      <TopBar left={back} title="Lessons under way" banner={banner} />
      <Scroll flush>
        {!snap ? (
          <SkeletonRows label="Loading the lessons…" rows={3} />
        ) : lessons.length === 0 ? (
          <div className={`${PHONE_EMPTY} py-6`} style={{ ...safeX(), ...PHONE_TYPE.body }}>
            <p className="m-0 font-bold text-loki-fg" style={PHONE_TYPE.emph}>
              No lessons yet
            </p>
            <p className="m-0">A lead you start becomes a lesson: a conversation with the agent who was there, kept out of Flow.</p>
          </div>
        ) : (
          <ul className={PHONE_LIST} aria-label="Lessons under way">
            {lessons.map((s) => (
              <li key={s.conversation_id} className="relative flex items-stretch">
                <button
                  type="button"
                  className="loki-phone-row flex-1 min-w-0 flex items-center gap-3 min-h-15 w-full py-2 border-0 bg-transparent text-loki-fg text-left cursor-pointer select-none active:bg-loki-hover"
                  style={safeX()}
                  onClick={() => onOpen(s.agent_id, s.conversation_id)}
                >
                  <Avatar name={s.lead.source.agent_name ?? "agent"} src={avatarUrl(s.agent_id)} />
                  <span className="flex-1 min-w-0 grid gap-0.5">
                    <span className="flex items-center gap-1 min-w-0 leading-tight font-normal" style={PHONE_TYPE.emph}>
                      <span className="min-w-0 truncate">{s.lead.title}</span>
                    </span>
                    <span className="loki-phone-row-preview truncate leading-tight text-loki-muted" style={PHONE_TYPE.body}>
                      {s.lead.source.agent_name ?? "agent"} · {s.empty ? "brief not sent" : `started ${ago(s.started_at)}`}
                    </span>
                  </span>
                </button>
                {s.empty && (
                  <button
                    type="button"
                    className={LEARN_ROW_ACTION}
                    style={{ marginRight: "calc(var(--phone-gutter) + var(--phone-safe-right))" }}
                    onClick={() => onBegin(s.agent_id, s.conversation_id, lessonBrief(s.lead), learnTitle(s.lead.title))}
                  >
                    Send the brief
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Scroll>
    </div>
  );
}

function Deleted({ recall, banner, back }: { recall: LearnModel; banner: ReactNode; back: ReactNode }) {
  const snap = recall.snap;
  const cards = snap?.rejected ?? [];
  const leads = snap?.dismissed_leads ?? [];
  return (
    <div className={PHONE_PAGE}>
      <TopBar left={back} title="Deleted" banner={banner} />
      <Scroll flush>
        {!snap ? (
          <SkeletonRows label="Loading what was deleted…" rows={3} />
        ) : cards.length + leads.length === 0 ? (
          <div className={`${PHONE_EMPTY} py-6`} style={{ ...safeX(), ...PHONE_TYPE.body }}>
            <p className="m-0 font-bold text-loki-fg" style={PHONE_TYPE.emph}>
              Nothing deleted
            </p>
            <p className="m-0">A card you delete, or a lead you set aside, waits here in case you want it back.</p>
          </div>
        ) : (
          <>
            {cards.length > 0 && (
              <RowGroup title="Cards">
                {cards.map((r) => (
                  <DeletedRow key={r.card.id} title={r.card.front} line={`Deleted ${ago(r.at)}`} onRestore={() => void recall.restore(r.card.id)} />
                ))}
              </RowGroup>
            )}
            {leads.length > 0 && (
              <RowGroup title="Leads">
                {leads.map((d) => (
                  <DeletedRow key={d.lead.id} title={d.lead.title} line={`Set aside ${ago(d.at)}`} onRestore={() => void recall.restoreLead(d.lead.id)} />
                ))}
              </RowGroup>
            )}
          </>
        )}
      </Scroll>
    </div>
  );
}

function DeletedRow({ title, line, onRestore }: { title: string; line: string; onRestore: () => void }) {
  return (
    <li className="group/item relative flex items-stretch" data-dim="">
      <div className="loki-phone-row flex-1 min-w-0 flex items-center gap-3 min-h-15 w-full py-2" style={safeX()}>
        <span className="flex-1 min-w-0 grid gap-0.5 group-data-[dim]/item:opacity-75">
          <span className="flex items-center gap-1 min-w-0 leading-tight font-normal" style={PHONE_TYPE.emph}>
            <span className="min-w-0 truncate">{title}</span>
          </span>
          <span className="loki-phone-row-preview truncate leading-tight text-loki-muted" style={PHONE_TYPE.body}>
            {line}
          </span>
        </span>
      </div>
      <button
        type="button"
        className={LEARN_ROW_ACTION}
        style={{ marginRight: "calc(var(--phone-gutter) + var(--phone-safe-right))" }}
        onClick={onRestore}
        aria-label={`Restore ${title}`}
      >
        Restore
      </button>
    </li>
  );
}

function Off({ dailyCap }: { dailyCap: number }) {
  return (
    <div className={`${PHONE_EMPTY} py-6`} style={{ ...safeX(), ...PHONE_TYPE.body }}>
      <p className="m-0 font-bold text-loki-fg" style={PHONE_TYPE.emph}>
        Learn is off
      </p>
      <p className="m-0">{WELCOME_LINE}</p>
      <ul className="grid gap-4 m-0 p-0 list-none text-start">
        {welcomeRows(dailyCap).map((row) => (
          <li key={row.icon} className="grid grid-cols-[24px_1fr] gap-3 items-start text-loki-accent">
            <Glyph icon={WELCOME_ICON[row.icon]} size={22} />
            <span className="grid gap-1 text-loki-muted">
              <b className="text-loki-fg font-semibold">{row.head}</b>
              <span>{row.line}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className={`${PHONE_META} m-0`} style={PHONE_TYPE.meta}>
        Turn it on from the Mac: Learn, or Preferences › Learn.
      </p>
    </div>
  );
}

const WELCOME_ICON: Record<WelcomeRow["icon"], LucideIcon> = { chats: MessagesSquareIcon, spaced: RepeatIcon, budget: GaugeIcon };

function Rest({ cards, passed, nextDue }: { cards: number; passed: number; nextDue: number | undefined }) {
  const now = useNow();
  if (cards === 0)
    return (
      <div className={`${PHONE_EMPTY} py-6`} style={{ ...safeX(), ...PHONE_TYPE.body }}>
        <p className="m-0 font-bold text-loki-fg" style={PHONE_TYPE.emph}>
          Nothing to learn yet
        </p>
        <p className="m-0">Cards are written in the background from conversations that have gone quiet.</p>
      </div>
    );
  return (
    <div className={`${PHONE_EMPTY} py-6`} style={{ ...safeX(), ...PHONE_TYPE.body }}>
      <p className="m-0 font-bold text-loki-fg" style={PHONE_TYPE.emph}>
        {passed ? "Done for now" : "Nothing due"}
      </p>
      {nextDue ? <p className="m-0">The next one is due in {describeGap(nextDue - now)}.</p> : null}
    </div>
  );
}

function Source({ source, at, fresh = null, tags = [] }: { source: CardSource; at: string | null; fresh?: string | null; tags?: string[] }) {
  return (
    <div className="flex items-center gap-3 min-w-0">
      <Avatar name={source.agent_name ?? "agent"} src={source.agent_id ? avatarUrl(source.agent_id) : null} size={36} />
      <div className="flex-1 min-w-0 grid gap-0.5">
        <span className="flex items-center gap-2 min-w-0 font-bold" style={PHONE_TYPE.body}>
          <span className="min-w-0 truncate">{source.agent_name ?? "A conversation"}</span>
          {fresh && (
            <span className="flex-none px-2 rounded-full bg-loki-accent-soft text-phone-link font-bold leading-4.5" style={PHONE_TYPE.micro}>
              {fresh}
            </span>
          )}
        </span>
        <span className="loki-phone-row-preview truncate leading-tight text-loki-muted" style={PHONE_TYPE.body}>
          {source.title ?? "A conversation"}
          {at ? ` · ${ago(at)}` : ""}
          {tags.length ? ` · ${tags.join(", ")}` : ""}
        </span>
      </div>
    </div>
  );
}

const THROW = (dir: 1 | -1): Keyframe[] => [
  { transform: "none", opacity: 1 },
  { transform: `translateX(${dir * 115}%) rotate(${dir * 8}deg)`, opacity: 0.6 },
];
const DROP: Keyframe[] = [
  { transform: "none", opacity: 1 },
  { transform: "translateY(24px) scale(0.94)", opacity: 0 },
];
const TURN_MS = 140;
const moves = () => lastInput() !== "key" && !prefersReducedMotion();

function PhoneCard({
  c,
  position,
  total,
  revealed,
  onReveal,
  onAnswer,
  onDelete,
  onUndo,
}: {
  c: CardWithSchedule;
  position: number;
  total: number;
  revealed: boolean;
  onReveal: () => void;
  onAnswer: (g: Grade) => void;
  onDelete: () => void;
  onUndo: () => void;
}) {
  const gaps = previews(c.schedule);
  const ref = useRef<HTMLElement>(null);
  const exit = useRef<LeaveFrames>(null);
  useLeave(ref, () => exit.current, 280);
  const [rises] = useState(() => position > 1 && moves());
  const leave = (frames: LeaveFrames, then: () => void) => {
    exit.current = moves() ? frames : null;
    then();
  };
  const reveal = () => {
    const el = ref.current;
    if (!el || typeof el.animate !== "function" || !moves()) return onReveal();
    const away = el.animate([{ transform: "perspective(1200px) rotateY(0deg)" }, { transform: "perspective(1200px) rotateY(90deg)" }], {
      duration: TURN_MS,
      easing: "ease-in",
      fill: "forwards",
    });
    const round = () => {
      flushSync(onReveal);
      away.cancel();
      const s = spring("snappy");
      el.animate([{ transform: "perspective(1200px) rotateY(-90deg)" }, { transform: "perspective(1200px) rotateY(0deg)" }], {
        duration: s.ms,
        easing: s.easing,
      });
    };
    away.finished.then(round, round);
  };
  return (
    <section ref={ref} aria-label={`Card ${position} of ${total}`} className={LEARN_CARD_CLS} data-rise={rises || undefined}>
      <Source
        source={c.card.source}
        at={c.card.source.at}
        fresh={isNew(c.schedule) ? "New" : updatedSinceReview(c) ? `Updated ${ago(c.card.updated_at)}` : null}
        tags={c.card.tags}
      />
      <div className="font-bold leading-tight whitespace-pre-wrap [overflow-wrap:anywhere]" style={PHONE_TYPE.title}>
        {c.card.front}
      </div>
      {revealed ? (
        <div className="pt-3 border-t border-loki-border whitespace-pre-wrap [overflow-wrap:anywhere]" style={PHONE_TYPE.body}>
          {c.card.back}
        </div>
      ) : (
        <Button size="touch" tone="paper" block className="justify-center" onClick={reveal}>
          Show the Answer
        </Button>
      )}
      {revealed && (
        <div className="grid grid-cols-2 gap-2">
          {ANSWERS.map(({ grade, label }) => (
            <button
              key={grade}
              type="button"
              className={
                grade >= 3
                  ? "min-h-13 px-3 border border-phone-affirm rounded-xl bg-phone-affirm text-phone-on-affirm font-bold cursor-pointer grid place-content-center gap-0.5 transition active:scale-95"
                  : "min-h-13 px-3 border border-loki-border rounded-xl bg-loki-hover text-loki-fg font-bold cursor-pointer grid place-content-center gap-0.5 transition active:scale-95 active:bg-loki-selection"
              }
              aria-label={`${label}, next in ${gaps[grade]}`}
              onClick={() => leave(THROW(grade >= 3 ? 1 : -1), () => onAnswer(grade))}
            >
              <span style={PHONE_TYPE.emph}>{sentence(label)}</span>
              <span className="font-normal opacity-85 tabular-nums" style={PHONE_TYPE.meta}>
                {gaps[grade]}
              </span>
            </button>
          ))}
        </div>
      )}
      <div className="flex justify-between gap-2 flex-wrap">
        <Button size="touch" tone="negative" onClick={() => leave(DROP, onDelete)}>
          Delete Card
        </Button>
        <Button size="touch" onClick={onUndo}>
          Undo Delete
        </Button>
      </div>
    </section>
  );
}
