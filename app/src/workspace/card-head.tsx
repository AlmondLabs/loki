import { AgentFace } from "./agent-chip";

export type CardMark = "slack" | "mail" | "jira";

const MARK_GLYPH: Record<CardMark, string> = { slack: "#", mail: "✉", jira: "◆" };
const MARK_CLASS: Record<CardMark, string> = {
  slack: "text-loki-mark-slack",
  mail: "text-loki-mark-mail",
  jira: "text-loki-mark-jira",
};
const MARK_LABEL: Record<CardMark, string> = { slack: "From Slack", mail: "From mail", jira: "From Jira" };

export function CardFace({ name, src, mark }: { name: string; src: string | null; mark?: CardMark }) {
  return (
    <span className="relative inline-flex flex-none">
      <AgentFace name={name} src={src} size={36} />
      {mark && (
        <span
          className={`absolute -right-1 -bottom-1 grid place-items-center rounded-md border border-loki-border bg-loki-panel text-xs font-bold leading-none ${MARK_CLASS[mark]}`}
          style={{ width: 18, height: 18 }}
          aria-label={MARK_LABEL[mark]}
        >
          {MARK_GLYPH[mark]}
        </span>
      )}
    </span>
  );
}
