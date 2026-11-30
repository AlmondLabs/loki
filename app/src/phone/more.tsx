import { useState, type ReactNode } from "react";
import { PHONE_APPEARANCE, linkWord, moreSections, updateState, type LinkState } from "./model";
import type { Me } from "./pair";
import { navigate } from "./router";
import { MenuRow, PRESENCE_DOT, RowGroup } from "./rows";
import { ReloadSheet } from "./preferences";
import { currentBuild } from "./update-bar";
import { useTheme } from "../theme";
import { PHONE_PAGE, PHONE_TYPE, Scroll, TopBar } from "./ui";

export function More({
  me,
  link,
  agents,
  running,
  goals = 0,
  due,
  archived,
  servedBuild,
  banner,
}: {
  me: Me;
  link: LinkState;
  agents: number;
  running: number;
  goals?: number;
  due: number;
  archived: number;
  servedBuild: string | null;
  banner?: ReactNode;
}) {
  const theme = useTheme();
  const [reload, setReload] = useState(false);
  const update = updateState(servedBuild, currentBuild());
  const appearance = PHONE_APPEARANCE.find((a) => a.value === theme.preference)?.label ?? "System";
  const sections = moreSections({ link, agents, running, goals, due, archived, appearance, update });
  return (
    <div className={PHONE_PAGE}>
      <TopBar title="More" banner={banner} />
      <Scroll memory="more" flush>
        <section
          className="flex items-center gap-4 pt-5 pb-4"
          style={{ paddingLeft: "calc(var(--phone-gutter) + var(--phone-safe-left))", paddingRight: "calc(var(--phone-gutter) + var(--phone-safe-right))" }}
          aria-label="This phone"
        >
          <span className="relative inline-grid flex-none">
            <span aria-hidden className="grid place-items-center w-14 h-14 rounded-xl bg-phone-affirm text-phone-on-affirm font-bold" style={PHONE_TYPE.title}>
              {(me.name || "?").slice(0, 1).toUpperCase()}
            </span>
            <span
              aria-hidden
              className={`${PRESENCE_DOT} !-right-0.5 !-bottom-0.5 !w-4 !h-4 ring-2 ring-loki-bg data-[link=offline]:border-loki-negative`}
              data-link={link}
              data-on={link === "online"}
            />
          </span>
          <div className="flex-1 min-w-0 grid gap-0.5">
            <div className="font-bold leading-tight [overflow-wrap:anywhere]" style={PHONE_TYPE.title}>
              {me.name}
            </div>
            <div className="text-loki-muted" style={PHONE_TYPE.body}>
              Paired with the Mac · {linkWord(link)}
            </div>
          </div>
        </section>
        <div className="grid">
          {sections.map((g) => (
            <RowGroup key={g.label}>
              {g.rows.map((r) =>
                r.to ? (
                  <MenuRow key={r.id} icon={r.icon} label={r.label} aside={r.aside} page launch={`more:${r.id}`} onClick={() => r.to && navigate(r.to)} />
                ) : (
                  <MenuRow key={r.id} icon={r.icon} label={r.label} aside={r.aside} sheet launch={`more:${r.id}`} onClick={() => setReload(true)} />
                ),
              )}
            </RowGroup>
          ))}
        </div>
      </Scroll>
      {reload && <ReloadSheet state={update} onClose={() => setReload(false)} />}
    </div>
  );
}
