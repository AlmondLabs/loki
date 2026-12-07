import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowUpIcon, PlusIcon, SearchIcon } from "lucide-react";
import type { TranscriptRow } from "../../../core/attention/transcript.ts";
import { toolLabel } from "../../../core/harness.ts";
import type { OutsideFacts } from "../../../core/frame-types.ts";
import { OutsideItemActions, OutsideItemHeader } from "../workspace/outside-toolbar";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Input } from "@/ui/input";
import { Kbd } from "@/ui/kbd";
import { cn } from "@/lib/utils";
import { keyFor } from "../shell/keymap";
import { ContentList, NothingSelected, type ContentRow } from "../shell/content-list";
import { AgentPlan } from "../item/agent-plan";
import { AgentTurn } from "../item/agent-turn";
import { ApprovalProposal } from "../item/proposal";
import { Thought } from "../item/thought";
import { Work } from "../item/work";
import type { TurnPart } from "../item/entries";
import { Lanes } from "../settings/lanes";
import { TitleMenu } from "../shell/title-menu";
import type { Lane } from "../../../core/attention/lanes.ts";

const noop = () => {};

const ROLES: Array<[string, string]> = [
  ["bg-loki-bg", "ground"],
  ["bg-loki-panel", "panel"],
  ["bg-loki-hover", "hover"],
  ["bg-loki-selection", "selection"],
  ["bg-loki-accent", "accent"],
  ["bg-loki-affirm", "default button"],
  ["bg-loki-attention", "needs you"],
  ["bg-loki-positive", "positive"],
  ["bg-loki-negative", "negative"],
];

const TYPE: Array<[string, string]> = [
  ["text-2xl", "Large title 24"],
  ["text-base", "Title 16"],
  ["text-sm", "Body 14"],
  ["text-xs", "Meta 12"],
];

const tool = (name: string, input: string, output: string, over: Partial<NonNullable<TranscriptRow["tool"]>> = {}): TranscriptRow => ({
  role: "tool",
  text: `${name} · ${input}`,
  tool: { name, input, output, ...over },
});

const WRAPPED =
  "cd /Users/ada/worktrees/crm/projects/rapid_voice && env -i HOME=/Users/ada PATH=/opt/homebrew/bin:/usr/bin:/bin APP_ENV=dev uv run --offline --no-sync pytest -q tests/test_crm_calls_*.py > /tmp/crm-ds.log 2>&1; result=$?; tail -12 /tmp/crm-ds.log; exit $result";

const ROWS: TranscriptRow[] = [
  tool("plan", "", "", {
    plan: [
      { content: "Read the signups table", status: "completed" },
      { content: "Group the signups by week", status: "in_progress" },
      { content: "Draw the chart", status: "pending" },
    ],
  }),
  tool("subagent", "Check the forecast helper's tests", "All pass.", { description: "Check the forecast helper without running live jobs" }),
  tool("read", "/tmp/signups-planning/test_weekly_signups_offline.py", "def test_weeks(): …"),
  tool("Read", "signups.csv", "week,signups"),
  tool("memory_edit", "reference/acme/signups.md", "Edited."),
  tool("memory_edit", "projects/signups.md", "Edited."),
  tool("mcp__github__list_pull_requests", "", "3 open"),
  tool("codemode", "", "12", { description: "Count this week's signups" }),
  tool("WebFetch", "https://example.com/pricing/", "Pricing page"),
  tool("Bash", "python chart.py --by iso-week", "wrote chart.png", { description: "Group signups by week" }),
  tool("Bash", "python summary.py", "ModuleNotFoundError: No module named 'pandas'", { failed: true }),
  {
    role: "tool",
    text: toolLabel("bash", { command: WRAPPED }),
    tool: { name: "bash", input: WRAPPED, output: "3 passed in 1.2s" },
  },
  {
    role: "event",
    text: "background task bg-7f3a21 completed",
    summary: "Build the web app",
    command:
      "cd /Users/ada/worktrees/crm/web && PATH=/opt/homebrew/bin:/usr/bin:/bin bun --no-env-file run build > /tmp/web-build.log 2>&1; result=$?; tail -30 /tmp/web-build.log; exit $result",
    detail: "✓ built in 10.50s",
  },
];

const ANSWER: TranscriptRow = {
  role: "assistant",
  text: "Week 9 stands out. Signups nearly doubled after the pricing page went live, then settled about 40% above where the quarter started.",
  thought: "Twelve weeks of data; the last one is partial, so it stays out of the trend.",
  thought_ms: 2000,
};

const PARTS: TurnPart[] = [
  { kind: "steps", key: "s1", rows: ROWS, running: false, arrived: false },
  { kind: "message", key: "m1", row: ANSWER, last: true, first: true, arrived: false },
];

const OUTSIDE: Array<{ name: string; facts: OutsideFacts }> = [
  [
    "Gmail",
    {
      provider: "gmail" as const,
      account_id: "gmail:ada@example.com",
      account_label: "ada@example.com",
      place: null,
      sender: "Northwind billing",
      subject: "Your November invoice",
    },
  ],
  [
    "Slack",
    {
      provider: "slack" as const,
      account_id: "slack:acme",
      account_label: "acme",
      place: "#web-launch",
      sender: "Grace",
      subject: "Can we ship the pricing page Thursday?",
    },
  ],
  [
    "Jira",
    {
      provider: "jira" as const,
      account_id: "jira:acme",
      account_label: "acme.atlassian.net",
      place: null,
      sender: "Linus",
      subject: "WEB-412 Checkout fails on Safari 17",
    },
  ],
].map(([name, over]) => ({
  name: name as string,
  facts: {
    thread_id: "t1",
    generation: 0,
    owner_agent_id: "agent-work",
    owner_name: "friday",
    sender_address: "someone@example.com",
    lines: ["A made-up line of the thread."],
    newest_message_id: "m1",
    newest_at: "2026-11-12T08:15:00.000Z",
    handoff_conversation_id: null,
    disconnected: null,
    ...(over as Pick<OutsideFacts, "provider" | "account_id" | "account_label" | "place" | "sender" | "subject">),
  },
}));
const MOVES = { read: noop, later: noop, archive: noop, label: noop };

const LOREM = Array.from(
  { length: 14 },
  (_, i) =>
    `Week ${i + 1}: signups held between 300 and 360 until the pricing page went live; the content scrolls under the toolbar and the composer on Notion's matte paper surface.`,
);

export function Workbench() {
  const [night, setNight] = useState(() => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches);

  useEffect(() => {
    const root = document.documentElement;
    const before = { theme: root.getAttribute("data-theme") };
    root.setAttribute("data-theme", night ? "dark" : "light");
    root.style.colorScheme = night ? "dark" : "light";
    return () => {
      if (before.theme === null) root.removeAttribute("data-theme");
      else root.setAttribute("data-theme", before.theme);
    };
  }, [night]);

  return (
    <div className="min-h-full bg-background text-foreground">
      <header className="sticky top-0 z-panel flex min-h-11 items-center gap-3 border-b border-loki-border bg-loki-bg px-5">
        <h1 className="m-0 text-sm font-semibold">Notion surface workbench</h1>
        <span className="text-xs text-muted-foreground">made-up data · notion visual language</span>
        <div className="ml-auto flex items-center gap-2">
          <Toggle on={night} onClick={() => setNight((n) => !n)}>
            {night ? "Night" : "Day"}
          </Toggle>
        </div>
      </header>

      <main className="mx-auto flex max-w-5xl flex-col gap-6 px-6 py-8">
        <Section title="Elevated surfaces over content" note="Solid 44px Notion topbar and 2-tier composer card; the reading canvas stays matte between them.">
          <div className="flex h-120 flex-col overflow-hidden rounded-lg border bg-background">
            <header className="flex min-h-11 flex-none items-center justify-between gap-3 border-b border-loki-border bg-loki-bg px-4">
              <div className="flex min-w-0 items-center gap-1 text-sm">
                <span className="text-muted-foreground">Chats / friday /</span>
                <span className="truncate font-semibold">Signups by week</span>
              </div>
              <div className="flex h-full items-stretch gap-1">
                <span className="inline-flex items-center border-b-2 border-loki-fg px-2 text-xs font-semibold text-loki-fg">Messages</span>
                <span className="inline-flex items-center border-b-2 border-transparent px-2 text-xs font-semibold text-muted-foreground">Workers</span>
              </div>
              <Button size="icon-sm" variant="ghost" className="rounded-md" aria-label="Find in chat">
                <SearchIcon />
              </Button>
            </header>
            <div className="min-h-0 flex-1 overflow-auto px-8 py-6">
              <div className="mx-auto flex max-w-2xl flex-col gap-4 text-sm">
                {LOREM.map((line) => (
                  <p key={line} className="m-0">
                    {line}
                  </p>
                ))}
              </div>
            </div>
            <div className="flex flex-none flex-col items-center gap-2 bg-loki-bg px-8 pb-4 pt-2">
              <div className="w-full max-w-xl rounded-xl border surface shadow-panel">
                <ApprovalProposal
                  approval={{ requestId: "r1", toolName: "Edit notes.txt", input: { path: "notes.txt" }, at: "2026-11-12T09:00:00Z" }}
                  onApprove={noop}
                />
              </div>
              <div className="flex w-full max-w-xl flex-col rounded-xl border surface shadow-panel">
                <div className="px-3 pt-3 pb-2 text-sm text-muted-foreground">Message friday</div>
                <div className="flex items-center justify-between gap-2 px-2 pb-2">
                  <Button size="icon-sm" variant="ghost" className="rounded-md" aria-label="Attach">
                    <PlusIcon />
                  </Button>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">Medium</span>
                    <Button size="icon-sm" className="rounded-md" aria-label="Send">
                      <ArrowUpIcon />
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </Section>

        <Section title="Roles" note="Notion semantic colours on loki's roles; the tokens test holds each to AA in day and night.">
          <div className="grid grid-cols-3 gap-3">
            {ROLES.map(([cls, name]) => (
              <div key={name} className="flex items-center gap-3 rounded-lg border bg-card p-3">
                <span aria-hidden className={cn("size-8 rounded-md border", cls)} />
                <span className="text-sm">{name}</span>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Type" note="System sans-serif; weight carries the hierarchy.">
          <div className="flex flex-col gap-2">
            {TYPE.map(([cls, name]) => (
              <span key={name} className={cls}>
                {name} — The quick brown fox
              </span>
            ))}
          </div>
        </Section>

        <Section title="Controls" note="Title-case controls; the default button is the accent; keys live in tooltips and menus.">
          <div className="flex flex-wrap items-center gap-3">
            <Button>Allow</Button>
            <Button variant="secondary">Always Allow…</Button>
            <Button variant="outline">Later</Button>
            <Button variant="ghost">Deny</Button>
            <Badge variant="outline">
              <span aria-hidden className="size-1.5 rounded-full bg-loki-attention" />
              needs you
            </Badge>
            <Kbd>{keyFor("flow.archive")}</Kbd>
            <Input className="w-56" placeholder="Search" aria-label="Search" />
          </div>
        </Section>

        <Section title="A turn" note="Plan, steps and thought, folded, above the agent's words.">
          <div className="rounded-lg border bg-background p-5">
            <AgentTurn
              agentName="friday"
              state="done"
              failed={1}
              took="2 min"
              parts={PARTS}
              draw={(p) =>
                p.kind === "steps" ? (
                  <Work rows={p.rows} running={false} arrived={false} />
                ) : p.kind === "message" ? (
                  <>
                    <Thought rows={[p.row]} />
                    <p className="m-0 text-sm">{p.row.text}</p>
                  </>
                ) : null
              }
            />
          </div>
        </Section>

        <Section
          title="A list"
          note={`ContentList with made-up chats: the arrows highlight and commit after 150 ms, Return or Tab go to the detail, ${keyFor("list.search")} finds; the window line shows what reached the window.`}
        >
          <ListBench />
        </Section>

        <Section title="Plan" note="Closed to its line until pressed.">
          <AgentPlan items={ROWS[0].tool?.plan ?? []} />
        </Section>

        <Section title="Flow's cards" note="Gmail, Slack and Jira on one shape: each card's toolbar, its moves as symbols with Archive the prominent one.">
          <div className="flex flex-col gap-4">
            {OUTSIDE.map(({ name, facts }) => (
              <div key={name} className="rounded-lg border bg-background">
                <OutsideItemHeader
                  facts={facts}
                  unread
                  flash={null}
                  went={null}
                  cameBack={false}
                  thread={{ kind: "loading" }}
                  actions={
                    <OutsideItemActions
                      facts={facts}
                      thread={{ kind: "loading" }}
                      typing={false}
                      moves={MOVES}
                      picking={false}
                      onHandoff={noop}
                      onSignIn={noop}
                    />
                  }
                />
              </div>
            ))}
          </div>
        </Section>

        <Section
          title="☰ menu"
          note="The Mac's menu bar on Windows, Linux and in a browser tab: each menu a submenu, keys in Ctrl words (plan 2026-11-15-1930)."
        >
          <div className="flex">
            <TitleMenu os="windows" className="loki-browser-menu" />
          </div>
        </Section>

        <Section
          title="Preferences › Flow: lanes"
          note="A row per lane with what it shows, its times on a second line, and Edit…, then Add Lane…; the editor is a sheet with the lane's times (plan 2026-11-15-2359, plan 2026-11-19-1851)."
        >
          <div className="max-w-2xl">
            <LanesBench />
          </div>
        </Section>
      </main>
    </div>
  );
}

const CHATS: ContentRow[] = [
  { id: "c1", title: "Signups by week", time: "9:41", section: "Today" },
  { id: "c2", title: "Pricing page copy", badge: 2, section: "Today" },
  { id: "c3", title: "Safari checkout bug", live: true, liveAtEnd: true, section: "Today" },
  { id: "c4", title: "Quarterly numbers", time: "Yesterday", section: "Earlier" },
  { id: "c5", title: "Launch checklist", time: "Mon", section: "Earlier" },
  { id: "c6", title: "Hiring plan", time: "Sun", section: "Earlier" },
];

function ListBench() {
  const [rows, setRows] = useState(CHATS);
  const [selected, setSelected] = useState<string | null>("c2");
  const [query, setQuery] = useState("");
  const [log, setLog] = useState<string[]>([]);
  const [windowKey, setWindowKey] = useState("none");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => setWindowKey(e.key);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const shown = useMemo(() => rows.filter((r) => typeof r.title === "string" && r.title.toLowerCase().includes(query.trim().toLowerCase())), [rows, query]);
  const say = (line: string) => setLog((l) => [line, ...l].slice(0, 6));
  const title = CHATS.find((c) => c.id === selected)?.title;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex h-90 overflow-hidden rounded-lg border bg-background">
        <div className="loki-list-column relative w-75">
          <ContentList
            label="Friday"
            title="Friday"
            count={shown.length}
            rows={shown}
            selectedId={selected}
            onSelect={(id) => {
              setSelected(id);
              say(`commit ${id}`);
            }}
            onEnter={(id) => say(`detail ${id}`)}
            empty="No chats with friday yet."
            newAction={{ label: "New Chat", run: () => say("new"), keys: keyFor("chat.new") }}
            query={query}
            onQuery={setQuery}
          />
        </div>
        <div className="relative flex-1">{title ? <p className="m-0 p-6 text-sm">{title}</p> : <NothingSelected noun="Chat" />}</div>
      </div>
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span>window saw: {windowKey}</span>
        <span>{log.join(" · ")}</span>
        <Button size="sm" variant="outline" onClick={() => setRows((r) => r.filter((x) => x.id !== selected))}>
          Remove Selected
        </Button>
        <Button size="sm" variant="outline" onClick={() => setRows((r) => (r.length ? [] : CHATS))}>
          {rows.length ? "Empty" : "Refill"}
        </Button>
      </div>
    </div>
  );
}

const LANE_AGENTS = [
  { id: "agent-work", name: "Work" },
  { id: "agent-ops", name: "Ops" },
  { id: "agent-home", name: "Home" },
];

const LANES: Lane[] = [
  { id: "lane-work", name: "Work", chats: ["agent-work", "agent-ops"], accounts: ["gmail:ada@example.com"] },
  {
    id: "lane-comms",
    name: "Comms",
    chats: [],
    accounts: ["gmail:ada@example.com", "slack:acme"],
    times: [
      { days: [1, 2, 3, 4, 5], start: "09:00", end: "09:30", since: "2026-11-01T09:00:00.000Z" },
      { days: [1, 2, 3, 4, 5], start: "16:00", end: "16:30", since: "2026-11-01T09:00:00.000Z" },
    ],
  },
  { id: "lane-home", name: "Home", chats: ["agent-home", "agent-elsewhere"], accounts: "all" },
];

const LANE_ACCOUNTS = {
  everywhere: () =>
    Promise.resolve({
      accounts: [
        { provider: "gmail" as const, address: "ada@example.com", owner: "agent-work" },
        { provider: "slack" as const, address: "acme", owner: "agent-ops" },
        { provider: "jira" as const, address: "acme.atlassian.net", owner: "agent-work" },
      ].map((a) => ({
        account_id: `${a.provider}:${a.address}`,
        provider: a.provider,
        address: a.address,
        owner_agent_id: a.owner,
        status: "connected" as const,
        connected_at: "2026-11-01T09:00:00.000Z",
      })),
      other_macs: [],
    }),
};

function LanesBench() {
  const [lanes, setLanes] = useState<Lane[]>(LANES);
  return <Lanes lanes={{ lanes, set: setLanes }} accounts={LANE_ACCOUNTS} agents={LANE_AGENTS} />;
}

function Section({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h2 className="m-0 text-sm font-semibold text-foreground">{title}</h2>
        <p className="m-0 text-xs text-muted-foreground">{note}</p>
      </div>
      {children}
    </section>
  );
}

function Toggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button size="sm" variant={on ? "secondary" : "outline"} aria-pressed={on} onClick={onClick} className="rounded-md">
      {children}
    </Button>
  );
}
