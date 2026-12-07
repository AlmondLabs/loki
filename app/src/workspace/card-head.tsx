import { DiamondIcon, HashIcon, MailIcon, type LucideIcon } from "lucide-react";
import { Glyph } from "../shared/icons";
import { AgentFace } from "./agent-chip";

export type CardMark = "slack" | "mail" | "jira";

const MARK_ICON: Record<CardMark, LucideIcon> = { slack: HashIcon, mail: MailIcon, jira: DiamondIcon };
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
          className={`absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-sm border border-loki-border bg-loki-panel ${MARK_CLASS[mark]}`}
          aria-label={MARK_LABEL[mark]}
        >
          <Glyph icon={MARK_ICON[mark]} size={10} />
        </span>
      )}
    </span>
  );
}
