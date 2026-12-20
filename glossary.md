# Glossary

The words loki's code and docs use for its own concepts. The UI's words come first; where the code keeps an older
name, it is given. `docs/architecture.md` explains how these fit together.

**Chat**: one conversation with an agent, as loki shows it. The code and the mod's wire protocol call it a _desk_.
Its id is `local-conv-…`, or `default` for an agent's main chat, and stays the same for the chat's life.

**Thread**: a chat's rows in order: your messages, the agent's, tool steps and quiet harness events. The `Thread`
component draws it; the ThreadModel builds it.

**ThreadModel** (`core/attention/thread.ts`): the one module that builds a chat's thread. It folds steps into rows,
attaches tool results and approval requests to their calls, shows your own message the moment you send it, and
reconciles a loaded history page with the live tail. Every chat surface reads its rows from here. _Avoid_:
transcript converter, toTranscript.

**Step**: one thing the harness reports, in a neutral shape the ThreadModel folds: a user message (raw, harness markup
included), assistant text (a whole message or one streamed chunk), a tool call, an approval request, or a tool
result. Steps are what cross from a source adapter into the ThreadModel.

**Source**: where steps come from. There are two, each with an adapter that only parses its own dialect into
steps:

1. **Stored entries**: the chat's pi-durable entries, read into steps by `entrySteps` (`core/attention/pi-steps.ts`)
   in the daemon's ChatProjection and served as history pages. The primary history, because it keeps turns that
   compaction has dropped from the agent's context.
2. **Stream**: the daemon's live `chat_event` pushes (`daemon/chat-events.ts`).

A `loki.branch` entry holds a reply off the chat's main path: shown in the thread, never sent to the model.

**Tail**: the rows that streamed in since the last history page was loaded.

**Handoff**: what happens when a history page arrives. Tail rows that the page already contains (a call by its id,
other rows by role and text from the end) lend it their arrival times and go. Of the rest, a row stays after the page
only if it is still pending (queued, a running slash command, the streaming reply) or arrived after the page's newest
row, so nothing that streamed during the load is lost and nothing the harness never echoes lingers.

**Open call**: a tool call with no result yet and no text after it, among the live rows or at the end of the last
history page. An approval request for the same tool attaches to it instead of adding a row.

**Frame**: one message on the mod's socket (`/ws`), the only protocol loki's clients speak, chats included. Three kinds:

1. **Request**: the app asks and waits; it carries a `request_id` and is answered by exactly one reply frame or one
   `error` frame.
2. **Send**: the app tells the mod something and does not wait; any effect comes back as a push (a mark → `seen`).
3. **Push**: the mod tells the app or every socket something unasked (`chat_meta`, `chats`, `learn_changed`).

**Frame table** (`core/frames.ts`, `FRAMES`): every frame declared once — its kind, its reply, whether a paired
phone may send it, its **peer meaning** (how it crosses to another paired Mac: routed by the chat, desk or home it
names, whether it re-reads that Mac's chats, how long it may take; for a push, whether it is relayed and whether it
changes the lists), and the parser that turns the raw object into a typed payload. The mod's router, the chat
router, the remote chats, the app's `request()`, the phone and peer allow-lists and the protocol's documentation all
read it. _Avoid_: REPLY_FRAMES, PHONE_FRAMES, PEER_FRAMES as hand-kept lists (all derived from it), a string set of
frame names kept beside it.

**Frame handler**: the mod module for one feature (Learn, suggestions, agents, folders, the phone listener, …) that
answers that feature's frames; a request handler returns its reply or an error, and the router sends it.

**Chat event** (`core/attention/model.ts`, `ChatEvent`): what happens in a chat while it runs, in loki's own words:
an approval or question, the chat's mode and folder, running or idle, a step, an error, a slash command, the reply
settling, the turn ending. loki's daemon pushes them (`chat_event`), and the app's chat client (`FrameChatClient`) hands them to the attention
model.

**Daemon** (`daemon/main.ts`): loki's one long-running Node process, started and restarted by the shell. It holds
every agent's chats, the tools, approvals, memory, the background passes and the mods. _Avoid_: harness (for the process),
app-server, server.

**Engine** (`ChatInfo.engine`, plan 020): what a chat runs on. loki's own engine is pi-durable with a provider's
model; an **ACP agent** (`daemon/acp/`) is a program loki starts and talks to over the Agent Client Protocol, such
as Claude Code. Chosen in the model picker; any idle user-visible chat can switch engines in place while keeping its
conversation history and agent (its name, memory, skills). In the daemon each is an adapter behind one interface
(`Engine`, `daemon/engine.ts`): `LokiEngine` and `AcpEngine`. _Avoid_: backend, harness (both taken).

**Background pass** (`daemon/passes.ts`): a job the daemon runs on a batch of one agent's due chats, as the agent in
that job's hidden chat, one run at a time. A chat is due once it has been quiet for half an hour (or, for reflection,
just compacted) and holds new material past the job's cursor. A batch reads up to 80k characters (`MAX_BATCH_CHARS`),
and an agent's batches for a job are at least two hours apart (`BATCH_EVERY_MS`) unless a chat was compacted or the
last batch left some for later. There are two: reflection, which keeps the agent's memory, and Learn, which writes
the person's cards. Same process, different objectives. _Avoid_: worker, sweep (the mod's Learn worker and its timer
before plan 018).

**Pass chat**: a pass's hidden chat for one agent, cleared before each run: `reflection-<agent>` or `recall-<agent>`
(Learn's writer), and `doctor-<agent>` for a memory review. On an ACP agent (plan 061) it is the same id with `-acp`
after it (`ACP_PASS_SUFFIX`, `daemon/memory.ts`), so the prefix still names the job. It stays out of the chat list,
Flow and the passes themselves.

**Agent store** (`daemon/kernel/`): one agent's chats in one pi-durable Harness over one SQLite file,
`~/.loki/stores/<agentId>.sqlite`. Only `daemon/kernel/` opens the Harness and the stores; other daemon modules use
pi-durable's extension and tool API.

**ChatProjection** (`daemon/chats.ts`): the daemon's synchronous view of every chat, its details and its entries as
steps, kept current from each store's commits. The mod reads chats through it (`mod/chat-source.ts`), because it
needs answers at once and pi-durable answers asynchronously.

**Label** (`ChatInfo.labels`, plan 022): a topic word the person puts on a chat (`infra`, `client-x`) to gather
related chats across agents: lowercase letters, digits and dashes, up to eight a chat, each with a colour from an
eight-colour palette (`state/labels.json`). Only the person sets them; the agent is told them. _Avoid_: tag (the
agents' own `tags`), category, folder (a chat's working directory).

**Purpose line** (`ChatInfo.purpose`, plan 049): one line the person writes on a chat, in its Rename dialog or
sheet, saying what the chat is for. It shows under the chat's name in its header, and agents read it through
`chat_list` to pick the chat a piece of work fits; only the person writes it. _Avoid_: description (an agent's own),
topic.

**Chat link** (`mod/chat-links.ts`, `core/chat-links.ts`, plan 067): the person's leave for one chat to message
another with `chat_message`, one way or both ways, for an hour, a day or until closed. Opened only on the **link card**,
a question card the sending chat shows when its agent first messages a chat it has no link to; kept and checked by each
chat's Mac. A message along it lands as a row of its own and holds the receiving chat's turn to the sender's power (a
**turn hold**, `ChatInfo.turn_cap`). _Avoid_: channel, permission (a tool approval), grant.

**Advisor** (`core/advisor.ts`, `daemon/advisor.ts`, plan 2026-11-22-2109): a chat's second opinion. It runs in the
chat's **advisor chat**, a hidden chat of the same agent with the id `advisor-<chat id>` and `ChatInfo.advisor_for`
naming its chat, one per chat and never shared, made at the first consult. It is the agent on its **advisor model**
(`advisor_model` on the agent record, one of loki's own), reads its memory without writing it, never sees the chat's
thread, and only reads: anything else it calls is refused without a card (`daemon/advisor-gate.ts`). It moves,
archives and comes back with its chat. _Avoid_: reviewer, subagent or helper (a `subagent` call's child), second
agent.

**Consult** (`AdvisorConsult`, `ChatInfo.advisor_consults`): one request to a chat's advisor, from the agent
(`advisor_consult`) or the person (`/advisor`), carrying only what its sender wrote, or the change list for
`/advisor` alone. Kept in the chat's ledger, it runs queued → running → answered, failed or stopped, or ends dropped
when its chat is archived; every end but dropped lands in the chat as a row from the advisor that starts the agent's
turn. The agent may start 6 an hour in a chat, answered or not. _Avoid_: review (one use of a consult), ask.

**Suggestion** (`mod/suggestions.ts`, plan 049): a message an agent writes for another chat, an open one of any agent
or a new one for an agent in a folder, made with `suggestion_create` whenever another chat fits the work better. It
is kept on the record of the chat it was made in, on that chat's home, and shows in that chat's screen, outside the
thread, until the person acts: **send now** (it goes as the person's message, with a link back), **save as draft**
(a **saved draft** in the target chat's message box, under anything typed there), **change chat**, or **reject**.
The home carries out every action, and the first one wins. Agents never send one. Suggestions replaced Tasks, the
beads-backed task list, in October 2026. _Avoid_: task, proposal, recommendation.

**History tools** (`daemon/history-tools.ts`, plans 062 and 063): `history_search` and `history_read`, which let an
agent find and read the turns of its own chat that a compaction summarized away. They read the ChatProjection, and
number rows as the thread does. They are script-only tools (plan 099), in every chat, ACP chats included.

**Flow** (`app/src/workspace/catch-up.tsx`; Inbox in older code and words, Catch Up before that): the chats, mail, Slack
messages and Jira tickets that wait on you, highest score first (`core/attention/priority.ts`): on the Mac a list
beside the selected card, on the phone one card at a time. The
same moves work on every card (`app/src/workspace/deck-moves.ts`, plan 070): read (⌘], it rests, see Rest), later (⌘[, see
Later) and archive (⌘E). A card stays until it is done. The code, frames and stored files keep the name `flow`.

**Lane** (`core/attention/lanes.ts`, plan 087): a part of Flow the person chooses to see on its own: chats from all,
picked or no agents, and mail and Slack from all, picked or no accounts. Lanes are shared by every device (kept in
`state/attention.json` beside the return times); each device keeps its own active lane. Each agent with cards waiting
also has a built-in lane, its chats and the accounts it owns. _Avoid_: focus mode, filter, profile.

**Everything**: Flow with no lane on, every card; where a new device starts.

**Done** (a card's terminal state, plan 070): the move after which a card is gone from Flow for good, until its
thread gets something new. A chat is done when it is archived, an email when its thread leaves the Gmail inbox
(archived from loki, from Gmail or by a hand-off), and a Slack message when it is read (in loki, in Slack, by archive
or by a hand-off), and a Jira ticket when it is read in loki, which is its only end (reading it in Jira, a hand-off
or a comment does not end it). Reading a chat or an email is not done: it rests. _Avoid_: cleared, finished (for a card that only
rests).

**Chat listing** (`mod/chat-listing.ts`): the one module that decides which of this Mac's chats show in the chat
list and Flow, and builds each row. _Avoid_: a second filter over the chats anywhere else.

**Rest** (`core/attention/rest.ts`, plans 026, 065 and 070): how long a card in Flow stays out after read (⌘], once
called Next) or later. A read rest is an hour unless Preferences › Flow says otherwise, set for chats and for email
apart; a card with nothing new rests longer each read in a row (its **rung**), a card with something new the first rest
only. A later rest is the Later below. Anything new in the thread ends either. A rest is kept on the daemon
(`rests` in `state/attention.json`) with its kind, `read` or `later`, so every device shares it. _Avoid_: snooze.

**Goal**: an aim you set for the **short**, **medium**, or **long** term that loki shares with every agent and keeps up to date from your real work. Active short-term goals hold at three at a time; medium and long goals connect them to a longer direction, with optional weekly lead habits and an implementation plan (**WOOP** — wish, outcome, obstacle, plan). _Avoid_: objective, OKR, KPI, target.

**Goal pulse**: the periodic check-in that watches goal pace against deadlines and weekly habits, avoids repeating unanswered nudges, respects quiet hours, and opens a short card in **Flow** for a daily focus or weekly review when needed. _Avoid_: nag, alert, reminder.

**Later** (⌘[ or ←; a left swipe on the phone; plan 070): a rest that keeps the card unread, in loki and in Gmail, and
brings it back after the card kind's later time (a day unless Preferences › Flow says otherwise, for chats, email,
Slack and Jira apart), or sooner if something new comes. From the second later in a row on the same card, loki asks when it should come back; the count starts over
once the thread gets something new or the card is read. _Avoid_: snooze, park.

**Account** (`mod/accounts.ts`, plan 067): a Gmail mailbox, a Slack workspace or a Jira site connected on this Mac,
whose threads addressed to the person (for Jira, the tickets they watch) become outside cards. Its id is
`gmail:<address>`, `slack:<team>:<user>` or `jira:<API host>:<Atlassian account id>`; its record lives in
`state/accounts.json` and what it signs in with only in the keychain. An account lives on one Mac. _Avoid_:
integration, connector, source (a Source is where a thread's steps come from).

**Owner** (`owner_agent_id` on an account): the one agent an account belongs to. It receives the account's hand-offs
and is the only agent with its tools (`reply_propose`, `message_propose`, `ticket_propose`, and the script-only reads: `flow_list`, `slack_read`, `slack_conversations`,
`jira_read`, `jira_projects`, `people_find`, and for a Google account the `google_*` tools); moving the account moves them. An account never has no owner, so an agent that owns one cannot be deleted until each is moved or
disconnected.

**Outside card** (`kind: "outside"` on an `AttentionItem`, `mod/account-threads.ts`): a card in Flow for one thread in
an account rather than a chat: every thread in the Gmail inbox, read or unread (the inbox is the list of email
cards, plan 088), every unread Slack DM or Activity item, and every Jira ticket the person watches once someone else
comments on it or changes it. It ranks like a chat with something new and rests like one. Its moves write back out there (`OutsideSource`,
plan 070): read marks the thread read, later leaves it unread, archive archives the email in Gmail or marks a Slack DM
read, label adds Gmail labels, and undo puts the thread back as it was. A Jira card writes nothing back: read ends
it, later rests it, and it takes no archive or labels (plan 2026-11-10-1451). It shows the whole thread, read from its
account when it comes up (a Jira ticket's events, oldest first), and takes the person's own reply (a comment on a
Jira ticket), which the key they press sends before its own move
(`mod/outside-threads.ts`, plans 068 and 070); it files under its owner's tab. The thread's record (open, archived or
handed off, read or unread in Gmail, and its newest message) is kept in `state/account-threads/<account id>.json`.
_Avoid_: notification, email card (for an outside card in general; a Gmail one is an email card).

**Inbox ledger** (`mod/flow-ledger.ts`, plans 069 and 070): one line for each of the person's moves on an outside
card (read, later, archive, label, reply, hand-off and undo, with the return a rest scheduled, the labels added and
the pick from the second later), with how it was made, how long the card was on top, the thread's sender and subject, and
the mail's traits (`MailTraits`: to you, a list, automated, Gmail's tab). It is kept in `state/flow-ledger.jsonl` on
the account's Mac, as the data for learning the person's preferences. _Avoid_: history, activity log.

**Hand-off** (`mod/handoff.ts`, plan 067): giving an outside card's thread to its account's owner, in a chat loki
proposes (the one it went to before, or a new one) or another of the owner's chats. The chat gets the whole thread,
fenced as content from its senders, and the card is done: the thread is archived in Gmail or marked read in Slack, up
to the message handed, unless a newer one came meanwhile (`AccountThreads.archiveHandedOff`, plan 070). A Jira
hand-off sends the whole ticket and keeps the card, open and unread. Not the
Handoff above, which is a history page taking over tail rows. _Avoid_: forward, delegate.

**Reply proposal** (`mod/reply-proposals.ts`, plans 067, 071, 2026-11-14-1134 and 2026-11-14-1530): a reply the owner
writes with `reply_propose` in any thread of its accounts, in Flow or not, named by its id, a link, a `#channel` or a
Jira key, with any files from the chat's folder and any people it mentions. Its card shows where it lands as the
service says it. It waits for the person, in the chat and as a card in Flow, in every permission mode; the person may
edit it, mention someone with @, or take files off, and **Send** sends it as them in that thread, on Gmail, Slack or
Jira, after a 10-second hold they can undo. Only the person's Send sends it. A new email or Slack DM the owner
proposes with `message_propose` is one too, with no thread until it is sent (plan 2026-11-14-1530, U8). _Avoid_:
draft, approved reply.

**Mention** (`core/mentions.ts`, plan 2026-11-14-1530): a person a reply names as `@Full Name` whom loki resolved in
the account and stored with the reply: Slack and Jira notify them, and Gmail adds them to cc. Only a stored mention
whose name is still in the text counts; any other `@` is text. _Avoid_: tag, ping.

**Script** (`daemon/scripts.ts`, plan 2026-11-11 scripts): a short JavaScript program any agent runs with its
`codemode` tool (plan 099), or loki's `script` tool in an ACP chat, in pi-durable's Code Mode sandbox: no files, network or programs of its own, only the tools
scripts may call. It asks by what it does, once a run, at its first call that would ask (plan 097), never "always
allow", and resumes after a restart. _Avoid_: code
execution, exec.

**Script-only tool** (`callers: ["tools"]` on a tool, `ModTool.callers`): a tool only scripts call, never offered directly
to the model or to an ACP chat (except inside `loki.read-only` or `loki.pass-tools` where wrapped back for workers and
passes), grouped under a namespace the script section names (`web`, `memory`, `goals`, `suggestions`, `subagents`,
`google`, `slack`, `jira`, `flow`, `history`, `schedule`, `chat`, and `mcp_<server>`). A script finds one with
`searchTools()` and reads it with `describeTool()`. _Avoid_: hidden tool, internal tool.

**Item** (`app/src/item/`, plan 097): one thing the new chat pane draws, whatever its source: a chat, a Slack thread,
an email or a Jira ticket, each turned into one `ItemView` by `item-view.ts`. It has a header (its title, flags and
properties), its moves, a timeline of entries, its proposals and a Composer. _Avoid_: card (a Flow card is how an
item sits in Flow's deck), conversation, thread (one part of an item).

**Entry** (`app/src/item/message-entry.tsx`): one message in an item's timeline: a Slack message, a mail, a Jira
comment. Its parts, in the order they read: the **face** (the sender's picture or initial), the **name**, the
**detail** (muted words after the name: a mail's address), **when** (the date or time, always at the right edge), the
**line** (one cut-off line under those) and the **body**. Face, name and when are the **head**. _Avoid_: row (a
ThreadModel row, or a row of a list), header (an item's header), note, status.

**Folded**, **opened**: an entry's two states. Folded, it is the head and one line, the body's first words, and
pressing it opens it. Opened, it is the head with its detail, its line (who a mail went to) and its body. The head is
the same in both, so only what sits under it changes. Mails before the newest start folded; a Slack message and a Jira
comment are always opened. _Avoid_: collapsed, expanded, preview.

**Proposal** (`app/src/item/proposal.tsx`, plan 097): anything an agent asks the person to decide, drawn above the
Composer: an approval, a question, a reply proposal. _Avoid_: suggestion, which is loki's word for a message an agent
writes for another chat (Suggestion), and AI Elements' word for a quick reply chip.

**Composer** (`app/src/item/composer.tsx`, plan 097): the new pane's one place to write, around the message box's own
behaviour, with the queue of messages sent mid-turn above it. _Avoid_: input, prompt box.

**Thought** (`TranscriptRow.thought`, plan 097 U9): what an agent thought before a reply or a call (an ACP agent's
thought chunks, or a model's thinking part), kept on the row it led to and drawn folded as "thought for 12 seconds".
_Avoid_: reasoning effort (how hard a model is asked to think), chain of thought.

**Brief** (plan 097, designed, not built): the agent's short read of an item, with citations to the entries it came
from, meant for the top of the item. Who writes it, when and at what cost waits for its own plan. _Avoid_: catch-up
and summary, since Flow was once Catch Up and a compaction's summary is something else.

**Card**, **lead**, **lesson** and **writer** (Learn, `docs/learn.md`; "recall" in the code): a card is a question
and answer asked back on a spaced-repetition schedule; a lead is a concept that went by without being understood;
a lesson is the `[Learn]` chat a lead starts, taught by the agent that was there. The writer is Learn's background
pass, which reads quiet chats and writes cards and leads. _Avoid_: worker (its name before plan 018).

**Paired Mac** (`mod/peers.ts`, plan 023): another of the person's Macs running loki, paired with a code over the
tailnet. Named by its install id (`state/device-id`). _Avoid_: peer in UI copy; the code says peer.

**Home** (`home_mac` on an agent record, `home` on a chat row): the Mac an agent lives on, where its new chats start
and where its chats go when it moves; and the one Mac a chat lives on, which alone writes it, runs its tools and reads
it for reflection and Learn. Other Macs reach a chat through its home. A chat is a single-writer actor at its home:
frames are its messages, and the peer link carries them one hop.

**Chat directory** (`mod/chat-directory.ts`, plan 023 addendum B): where each chat lives, as this Mac knows it. Its own
chats from its store, and each paired Mac's word about its own: the chats that Mac lists, and its `chat_left` push
when one moves away. A chat it does not know is asked of the paired Macs in reach. A Mac that let a chat go keeps a
forwarding note and answers a stale frame with a redirect. Addresses only: what the lists show is the remote chats'
job. _Avoid_: inferring a chat's home from a list row.

**Placed** (`placed` in a chat's info, addendum A2): a chat put on a Mac on purpose (moved by hand, or started away
from its agent's home); the hand-over of an agent's chats to its home leaves it there.

**Group** and **invite** (`mod/peer-group.ts`, plan 023 addendum D): every paired Mac paired with every other. A
Mac paired with two Macs introduces them; the Mac being joined mints an invite (single use, for that Mac only, two
minutes) and the joining Mac pairs with it directly. _Avoid_: transitive pairing (frames never go through a Mac).

**Syncer** (`mod/peer-sync.ts`): one kind of thing kept current with the paired Macs (agents, memory, moves, tasks,
state, group, directory; `mod/peering.ts`), where `tasks` moves a Mac's old tasks into suggestions, with what wakes
it (a Mac coming into reach, a push by name) and the syncer it waits for.
_Avoid_: wiring a new trigger into the link's callbacks.

**Peer link** (`mod/peer-link.ts`): one Mac's socket to a paired Mac's `/ws`, over which it asks (requests by
`request_id`) and hears (that Mac's pushes); a paired Mac's frames are limited to `PEER_FRAMES`.

**Conflicts note** (`conflicts/sync.md` in an agent's memory, `daemon/memory-sync.ts`): the other side of each clash
when two Macs changed the same lines of a memory note apart; the note keeps the home's text, and reflection folds
this in.

**Mod**: code that extends every chat through loki's mod API (`daemon/mods/api.ts`, version 1): tools, prompt
sections, a say before a tool runs, a transform of your message, turn events. loki's own mod is `mod/index.ts`;
others are files in `~/.loki/mods`.

**Permission mode**: which tool calls ask you first, per chat. On loki's daemon (`daemon/approvals.ts`):

| Mode | Asks before |
|---|---|
| strict | every tool, reads included |
| standard | edits and commands; reads run freely |
| acceptEdits | commands; edits and reads run freely |
| unrestricted | nothing (the default) |

Each of loki's tools declares its kind on its own definition (`withKind`, or `kind` on a `ChatTool`); a mod's tool
or an MCP server's says so with a `readOnly` annotation, and `daemon/tool-kinds.ts` names only pi-durable's coding
tools, which loki cannot annotate. A tool that says nothing is a command. Reads are `read`, scripts' `grep`, `find`
and `ls`, `web_search`, `background_watch` (but one that types into its task or stops it is a command),
`schedule_list`, `history_search`, `history_read`, `user_ask`, and a mod's or an MCP server's tools
marked read-only; the memory tools, goal tools, `suggestion_create`, and `subagent` (a helper, whose own calls are
asked about) count as reads too.
Edits are `write` and `edit`; anything else is a command, but a `bash` command made only of read-only programs
(`ls`, `find`, `rg`, `grep`, `cat`, `head`, `tail`, `wc`, `pwd`, perhaps piped, with no flag that writes or runs
another program) is a read (`daemon/read-only-command.ts`).
`user_ask`, `chat_list`, `suggestion_create`, `chat_message` and `reply_propose` never ask in any mode (`NEVER_ASK`): a question card is not a
permission, and what you do with a suggestion is already your decision.
