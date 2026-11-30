import { useMemo, useState, type ReactNode } from "react";

import { Button, Field } from "../components";
import { DeskActions, DeskRow, type ArchiveChat, type RenameChatTitle } from "./home";
import { archiveList } from "./model";
import { SkeletonRows } from "./rows";
import { BackButton, PHONE_EMPTY, PHONE_LIST, PHONE_PAGE, PHONE_TYPE, Scroll, TopBar, safeX } from "./ui";
import type { ChatSummary } from "../../../core/frame-types.ts";

export function Archive({
  desks,
  loaded,
  banner,
  backLabel,
  onBack,
  onArchive,
  onRename,
}: {
  desks: ChatSummary[];
  loaded: boolean;
  banner?: ReactNode;
  backLabel: string;
  onBack: () => void;
  onArchive: ArchiveChat | null;
  onRename: RenameChatTitle | null;
}) {
  const [query, setQuery] = useState("");
  const [acting, setActing] = useState<ChatSummary | null>(null);
  const all = useMemo(() => archiveList(desks, null, ""), [desks]);
  const shown = useMemo(() => archiveList(desks, null, query), [desks, query]);
  return (
    <div className={PHONE_PAGE}>
      <TopBar
        left={<BackButton onClick={onBack} label={backLabel} />}
        title="Archived chats"
        sub={all.length ? <span>{all.length === 1 ? "1 chat" : `${all.length} chats`}</span> : undefined}
        banner={banner}
      />
      <Scroll memory="archive" flush>
        {all.length > 0 && (
          <div className="pt-3 pb-2" style={safeX()}>
            <Field
              type="search"
              size="touch"
              name="archive-filter"
              className="w-full box-border"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter archived chats"
              aria-label="Filter archived chats"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="search"
              data-1p-ignore
              data-form-type="other"
            />
          </div>
        )}
        <ul aria-label="Archived chats" className={PHONE_LIST}>
          {shown.map((d) => (
            <DeskRow key={d.scope} desk={d} mark={undefined} onActions={() => setActing(d)} />
          ))}
        </ul>
        {!loaded && desks.length === 0 ? (
          <SkeletonRows label="Reading the chats…" />
        ) : all.length === 0 ? (
          <div className={`${PHONE_EMPTY} py-6`} style={{ ...safeX(), ...PHONE_TYPE.body }}>
            <p className="m-0 font-bold text-loki-fg" style={PHONE_TYPE.emph}>
              No archived chats
            </p>
            <p className="m-0">A chat you archive, here or on the Mac, waits here until you open or restore it.</p>
          </div>
        ) : (
          shown.length === 0 && (
            <div className={`${PHONE_EMPTY} py-6`} style={{ ...safeX(), ...PHONE_TYPE.body }}>
              <p className="m-0">No archived chats match.</p>
              <Button size="touch" tone="paper" onClick={() => setQuery("")}>
                Clear Filter
              </Button>
            </div>
          )
        )}
      </Scroll>
      {acting && (
        <DeskActions
          desk={acting}
          onClose={() => setActing(null)}
          onPin={null}
          onArchive={onArchive ? (archived) => onArchive(acting, archived) : null}
          onRename={onRename ? (name) => onRename(acting, name) : null}
        />
      )}
    </div>
  );
}
