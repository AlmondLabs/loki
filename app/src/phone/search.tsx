import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { avatarUrl } from "../workspace/env";
import { Icon } from "./icons";
import type { LinkState } from "./model";
import { navigate, rewrite } from "./router";
import { Avatar, PhoneRow, RowIcon, RowSection } from "./rows";
import { cleanQuery } from "../shared/search";
import { buildIndex, recentPlaceHits, search, type GroupId, type Hit, type SearchSources } from "./search-index";
import { recentPlaces, recentSearches, scrollMemory, useScrollMemory } from "./session";
import { PHONE_EMPTY, PHONE_ICON_BTN, PHONE_LIST, PHONE_PAGE, PHONE_SCROLL, PHONE_TYPE, safeX, useTopClearance } from "./ui";

const keepFocusInField = (e: PointerEvent) => e.preventDefault();

const COVERAGE = "Searches chat titles, agents, waiting items and pages on this phone — not message text.";
const GROUP_ICON = { desks: "desk", agents: "agents", flow: "inbox", pages: "more" } as const satisfies Record<GroupId, string>;

export function Search({
  q,
  fresh,
  sources,
  link,
  loaded,
  onBack,
  backLabel,
}: {
  q: string;
  fresh: boolean;
  sources: SearchSources;
  link: LinkState;
  loaded: boolean;
  onBack: () => void;
  backLabel: string;
}) {
  const [query, setQuery] = useState(q);
  const [recent, setRecent] = useState(() => recentSearches.read());
  const [placeHashes, setPlaceHashes] = useState(() => recentPlaces.read());
  const input = useRef<HTMLInputElement>(null);
  const top = useTopClearance<HTMLElement>();
  const scroller = useRef<HTMLDivElement>(null);
  useState(() => fresh && scrollMemory.save("search", 0));
  useScrollMemory(scroller, "search");

  const typed = cleanQuery(query);
  const index = useMemo(() => buildIndex(sources), [sources]);
  const groups = useMemo(() => search(index, typed), [index, typed]);
  const places = useMemo(() => (typed ? [] : recentPlaceHits(placeHashes, sources)), [typed, placeHashes, sources]);
  const found = groups.reduce((n, g) => n + g.total, 0);

  const lastTyped = useRef(typed);
  useEffect(() => {
    if (lastTyped.current === typed) return;
    lastTyped.current = typed;
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [typed]);

  const remember = () => {
    if (!typed) return;
    recentSearches.add(typed);
    setRecent(recentSearches.read());
  };
  const open = (hit: Hit) => {
    remember();
    rewrite(typed ? { kind: "search", q: typed } : { kind: "search" });
    navigate(hit.route);
  };
  const clear = () => {
    setQuery("");
    rewrite({ kind: "search" });
    input.current?.focus();
  };

  const partial =
    link === "online" && !loaded
      ? "Still loading from the Mac; more may show up."
      : link === "connecting"
        ? "Connecting to the Mac; showing what this phone already has."
        : null;
  const noteCls = "m-0 py-2 text-loki-muted [overflow-wrap:anywhere]";
  const covCls = "m-0 pt-4 pb-2 text-loki-muted [overflow-wrap:anywhere]";
  return (
    <div className={PHONE_PAGE}>
      <header
        ref={top}
        className="absolute top-0 inset-x-0 flex items-center gap-1 pointer-events-none [&>*]:pointer-events-auto"
        style={{
          zIndex: "var(--phone-layer-bar)",
          padding:
            "calc(var(--phone-space-2) + var(--phone-safe-top)) calc(var(--phone-space-3) + var(--phone-safe-right)) var(--phone-space-3) calc(var(--phone-space-1) + var(--phone-safe-left))",
          background: "linear-gradient(var(--loki-bg) 75%, transparent)",
        }}
      >
        <button type="button" className={PHONE_ICON_BTN} aria-label={`Back to ${backLabel}`} onClick={onBack}>
          <Icon name="back" size={22} />
        </button>
        <h1 className="sr-only" data-phone-heading tabIndex={-1}>
          Search
        </h1>
        <form
          role="search"
          className="loki-phone-search-field flex-1 min-w-0 flex items-center min-h-11 pl-3 border border-loki-glass-edge rounded-full glass text-loki-muted"
          onSubmit={(e) => {
            e.preventDefault();
            remember();
            if (typed) rewrite({ kind: "search", q: typed });
            input.current?.blur();
          }}
        >
          <Icon name="search" size={18} className="mr-2" />
          <input
            ref={input}
            type="search"
            className="loki-phone-search-input flex-1 min-w-0 min-h-11 pr-3 border-0 bg-transparent text-loki-fg appearance-none placeholder:text-loki-muted placeholder:opacity-100 [&::-webkit-search-cancel-button]:appearance-none"
            style={PHONE_TYPE.emph}
            name="phone-search"
            value={query}
            onChange={(e) => setQuery(e.target.value.slice(0, 200))}
            placeholder="Search"
            aria-label="Search"
            aria-describedby="loki-phone-search-coverage"
            autoFocus
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="search"
            data-1p-ignore
            data-form-type="other"
          />
          {query && (
            <button
              type="button"
              className="flex-none grid place-items-center w-11 min-h-11 p-0 border-0 rounded-xl bg-transparent text-loki-muted cursor-pointer"
              aria-label="Clear search"
              onPointerDown={keepFocusInField}
              onClick={clear}
            >
              <Icon name="close" size={16} className="p-0.5 rounded-full bg-loki-border text-loki-fg" />
            </button>
          )}
        </form>
      </header>
      <p id="loki-phone-search-coverage" className="sr-only">
        {COVERAGE}
      </p>
      <p className="sr-only" aria-live="polite">
        {typed ? (found ? `${found} ${found === 1 ? "result" : "results"}` : "No results") : ""}
      </p>
      <div
        ref={scroller}
        className={PHONE_SCROLL}
        style={{ padding: "var(--phone-top-clearance) 0 var(--phone-space-6)", scrollPaddingTop: "var(--phone-top-clearance)" }}
      >
        {link === "offline" && (
          <p className={noteCls} style={{ ...safeX(), ...PHONE_TYPE.meta, lineHeight: "var(--phone-leading)" }}>
            The Mac is unreachable. Searching what this phone already loaded.
          </p>
        )}
        {partial && (
          <p className={noteCls} style={{ ...safeX(), ...PHONE_TYPE.meta, lineHeight: "var(--phone-leading)" }}>
            {partial}
          </p>
        )}
        {typed ? (
          groups.length > 0 ? (
            <>
              {groups.map((g) => (
                <RowSection key={g.id} icon={GROUP_ICON[g.id]} title={g.title} count={g.total}>
                  <ul aria-label={g.title} className={PHONE_LIST}>
                    {g.hits.map((h) => (
                      <HitRow key={h.key} hit={h} onOpen={() => open(h)} />
                    ))}
                  </ul>
                  {g.total > g.hits.length && (
                    <p className={noteCls} style={{ ...safeX(), ...PHONE_TYPE.meta, lineHeight: "var(--phone-leading)" }}>
                      Showing {g.hits.length} of {g.total}. Keep typing to narrow.
                    </p>
                  )}
                </RowSection>
              ))}
              <p className={covCls} style={{ ...safeX(), ...PHONE_TYPE.meta, lineHeight: "var(--phone-leading)" }}>
                {COVERAGE}
              </p>
            </>
          ) : (
            <div className={`${PHONE_EMPTY} py-6`} style={{ ...safeX(), ...PHONE_TYPE.body }}>
              <p className="m-0 font-bold text-loki-fg [overflow-wrap:anywhere]" style={PHONE_TYPE.emph}>
                No matches for “{typed}”
              </p>
              <p className="m-0">{COVERAGE}</p>
            </div>
          )
        ) : (
          <>
            {recent.length > 0 && (
              <Recents
                title="Recent searches"
                onClear={() => {
                  recentSearches.clear();
                  setRecent([]);
                }}
              >
                {recent.map((r) => (
                  <li key={r} className="relative flex items-stretch">
                    <button
                      type="button"
                      className="loki-phone-row flex-1 min-w-0 flex items-center gap-3 min-h-13 w-full py-2 pr-0 border-0 bg-transparent text-loki-fg text-left cursor-pointer select-none active:bg-loki-hover"
                      style={{ paddingLeft: "calc(var(--phone-gutter) + var(--phone-safe-left))" }}
                      onClick={() => (setQuery(r), recentSearches.add(r), setRecent(recentSearches.read()))}
                    >
                      <RowIcon name="clock" />
                      <span className="flex-1 min-w-0 grid gap-0.5">
                        <span className="flex items-center gap-1 min-w-0 leading-tight font-normal" style={PHONE_TYPE.emph}>
                          <span className="min-w-0 truncate">{r}</span>
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className={`${PHONE_ICON_BTN} self-center text-loki-muted`}
                      style={{ marginRight: "calc(var(--phone-space-1) + var(--phone-safe-right))" }}
                      aria-label={`Remove “${r}” from recent searches`}
                      onClick={() => {
                        recentSearches.remove(r);
                        setRecent(recentSearches.read());
                      }}
                    >
                      <Icon name="close" size={18} />
                    </button>
                  </li>
                ))}
              </Recents>
            )}
            {places.length > 0 && (
              <Recents
                title="Recently visited"
                onClear={() => {
                  recentPlaces.clear();
                  setPlaceHashes([]);
                }}
              >
                {places.map((h) => (
                  <HitRow key={h.key} hit={h} onOpen={() => open(h)} />
                ))}
              </Recents>
            )}
            {recent.length === 0 && places.length === 0 ? (
              <div className={`${PHONE_EMPTY} py-6`} style={{ ...safeX(), ...PHONE_TYPE.body }}>
                <p className="m-0 font-bold text-loki-fg" style={PHONE_TYPE.emph}>
                  Search this phone
                </p>
                <p className="m-0">{COVERAGE}</p>
              </div>
            ) : (
              <p className={covCls} style={{ ...safeX(), ...PHONE_TYPE.meta, lineHeight: "var(--phone-leading)" }}>
                {COVERAGE}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Recents({ title, onClear, children }: { title: string; onClear: () => void; children: ReactNode }) {
  return (
    <section className="pb-2" aria-label={title}>
      <div
        className="flex items-center gap-2 pt-2"
        style={{ paddingLeft: "calc(var(--phone-gutter) + var(--phone-safe-left))", paddingRight: "calc(var(--phone-space-1) + var(--phone-safe-right))" }}
      >
        <h2 className="flex-1 min-w-0 m-0 font-bold text-loki-muted" style={PHONE_TYPE.meta}>
          {title}
        </h2>
        <button
          type="button"
          className="min-w-11 min-h-11 px-3 border-0 rounded-full bg-transparent text-phone-link cursor-pointer"
          style={PHONE_TYPE.body}
          aria-label={`Clear ${title.toLowerCase()}`}
          onClick={onClear}
        >
          Clear
        </button>
      </div>
      <ul aria-label={title} className={PHONE_LIST}>
        {children}
      </ul>
    </section>
  );
}

function HitRow({ hit, onOpen }: { hit: Hit; onOpen: () => void }) {
  const lead = "agent" in hit.lead ? <Avatar name={hit.lead.agent.name} src={avatarUrl(hit.lead.agent.id)} /> : <RowIcon name={hit.lead.icon} />;
  return <PhoneRow lead={lead} title={hit.title} preview={hit.preview} dim={hit.dim} label={`${hit.title}, ${hit.preview}`} launch={hit.key} onOpen={onOpen} />;
}
