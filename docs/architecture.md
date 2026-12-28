# loki · the execution model

loki runs its agents itself. An Electron shell opens the window and keeps one long-lived Node process running,
loki's **daemon**, which holds every agent, every chat and every tool. This document is the map: which processes
run on your machine, what each one owns, the path a message takes, and where each piece lives in the repo.

Until November 2026 the shell was a Rust program on Tauri, and the window rendered on the system's WebView. Plan
2026-11-25-1029 (`docs/plans/2026-11-25-1029-refactor-electron-shell-plan.md`) moved it to Electron on all three
systems at once: the shell is TypeScript like the rest of loki, a change to it shows on the next launch without
compiling native code, and the desktop window renders on Chromium. The phone stays on WebKit, as every iOS browser is.

Until October 2026 loki sat on top of Letta Code and ran inside its `letta server` process; nothing of Letta is left
in it now. Plan 017
(`docs/plans/2026-10-09-017-refactor-loki-pi-harness-plan.md`) moved it onto its own daemon, built on Earendil's
Pi libraries. The reason was speed and control: every turn passed through Letta's app-server and local backend,
whose protocol and mod API were unversioned and changed on Letta's schedule. The measured trial
(`docs/research/2026-10-pi-trial.md`) gated the move. With the same model and prompts, the daemon's median time to
first token was 1,375 ms against Letta's 2,651 ms. Its harness overhead per turn was 7 ms against 101 ms, and the
gap from a tool result to the next model request was 1 ms against 23 ms.

## The four responsibilities

Picture the agent as a worker with a brain, a memory, a pair of hands and an interface. Each is a separate job, and
knowing which job a piece of code does tells you where it runs.

1. **The model: the thinking.** A provider's language model (Anthropic, OpenAI, Google, OpenRouter, a local
   Ollama, or another provider pi-ai knows). It turns the prompt and the tool list into the next move: text, a tool
   call, or both, streamed back. It keeps no state, so every request carries the whole story. It always lives at
   the provider, reached over HTTPS with a key or sign-in from Settings › Providers.
2. **The memory: what persists.** Each agent's chats are saved in a SQLite store, and its memory is a git repo of
   markdown files. Both are files under `~/.loki`, owned by the daemon.
3. **The hands: the tools.** Shell commands, file reads and edits, search, web search, subagents, background and
   scheduled tasks. They run inside the daemon (or as its child processes) on your machine, under the chat's
   permission mode, because this is the machine that has your files.
4. **The app and mod: what you see.** loki's own mod, running inside the daemon, owns Flow, suggestions, Learn and the
   sockets the app connects to. The React app renders it in three clients: the desktop window, a browser tab on the
   same machine, and a paired phone.

Only the first lives elsewhere. The memory, the hands and the mod are all on your machine, in one process.

## Which of these are processes

```text
loki (Electron main process, desktop/main.ts)     windows, loki:// scheme, menus, tray, updates, finding Node
├── page windows (loki://app/index.html)          the React app, sandboxed; reaches main via window.lokiDesktop
└── node daemon.mjs --loki-daemon                 loki's daemon, on the machine's Node: one process for every agent
      --dir ~/.loki --mod …/loki-mod.mjs
      --token-file ~/.loki/token --parent-pid <loki's pid>
    ├── pi-durable Harness per agent              ~/.loki/stores/<agentId>.sqlite
    ├── loki's mod (Flow, Learn, /ws)             listens on 127.0.0.1:41414, and 0.0.0.0:41415 when the phone is on
    └── children: bash commands, background tasks, git, ripgrep
```

1. **The shell starts the daemon and keeps it alive.** At launch, beside the window rather than before it, main makes
   sure of git (`desktop/tools.ts`), finds the machine's Bun (`desktop/bun-search.ts`; see "Finding Bun and other
   programs" below), stops a daemon an earlier loki left behind (`desktop/procs.ts`, matched by its command line and
   start time), and starts a new one (`desktop/daemon.ts`). The daemon is a child process on that Node, with PATH
   starting at that Node's folder, no `ELECTRON_*` or `NODE_OPTIONS` in its environment, and an IPC channel main uses
   only to tell it to stop. A release build runs the installed bundle, `~/.loki/daemon/daemon.mjs`; a development
   build runs the checkout's `daemon/main.ts` with `mod/boot.ts`, under `--experimental-strip-types`. The daemon's
   output is appended to `~/.loki/logs/daemon.log`, set aside as `daemon.log.1` once past 10 MB
   (`desktop/daemon-log.ts`). A checkout's daemon keeps up with its sources (`daemon/dev-reload.ts`, plan 024): it reloads the mod when `mod/` or
   `core/` changes, once the files have been still for `MOD_SETTLE_MS`, so a pull is one reload. The new mod is built
   before the running one stops; one that does not build, or throws as it starts, leaves the running one serving
   (`registry.ts` puts it back). A change to `daemon/` or `core/` makes a restart due (`restart_due`), which the window offers;
   `daemon_restart` stops it cleanly for the supervisor to start again. Under `bun run start`, which runs the built page, a
   change to `app/` or `core/` also makes a build due (`daemon/page-build.ts`).
2. **A daemon that dies is started again, with backoff.** The supervisor (`DaemonSupervisor` in `desktop/daemon.ts`)
   waits one second, doubling with each exit in the last minute, never more than thirty. A daemon that crashes at start
   therefore does not spin, and after three exits in a minute the status says it keeps stopping and names its log.
   The window stays open throughout. Quitting loki stops the daemon and the supervisor leaves it down.
3. **Only one daemon serves a folder.** The daemon takes `~/.loki/daemon.lock` (a file holding its pid,
   `daemon/lock.ts`) before it opens any store, because pi-durable has no lock of its own and two owners of one store
   would run the same tool calls twice. Before main starts one, it reads the lock's pid: a daemon whose loki is gone is
   a leftover and is stopped; one whose loki still runs is left serving, and the status names that other loki. A stale
   lock whose pid was recycled by an unrelated process is cleared rather than treated as another serving daemon. A second
   daemon exits with code 3; its shell leaves the first one serving and tries again every 30 seconds, in case that one
   was a leftover that later dies. This is how a dev build beside the installed app shares one daemon.
4. **The daemon dies with loki.** Quitting, Restart to Update and a development restart send the daemon `stop` over
   its IPC channel and wait up to three seconds for it to exit before killing it, since a kill on Windows skips its
   `stop()`; `before-quit` holds the app until then, and an uncaught error in main stops the daemon before main exits.
   The daemon is also told loki's pid (`--parent-pid`) and checks it every two seconds (`daemon/parent-watch.ts`), so
   when loki goes without a word, in a crash or a force-quit, the daemon stops itself; writes to a closed log pipe are
   ignored so that `stop()` still finishes. Its ACP agents and background tasks lead process groups of their own on
   the Mac and Linux and end as a group; on Windows a child ends as a tree, with `taskkill /T` (`daemon/tree-kill.ts`).
   On Windows the daemon runs with no console window. A daemon still running at the next launch whose loki is gone is
   a leftover, stopped as above.
5. **There are no other long-lived processes.** The children are short-lived
   or belong to a chat: an agent's bash commands and background tasks, `git` for memory commits,
   `rg` for search when it is installed. The exception is the MCP servers you list in `~/.loki/mcp.json`: each local
   one runs as long as the daemon does, restarted with backoff if it exits.

The model is a remote service, not a process on your machine.

## The shell and the page

1. **One scheme serves the page.** Main registers `loki` as a privileged scheme (`desktop/scheme.ts`).
   `loki://app/` serves `app/dist` (from the app's resources in a release, the checkout's in development), each HTML
   page with its Content Security Policy as a response header, the hashes of its inline scripts included.
   Under `bun run dev` the window loads Vite's URL instead, and under `bun run start` main reloads the
   windows when the page build replaces `app/dist/index.html` (`desktop/page-reload.ts`).
2. **One bridge, checked on every call.** The windows run with context isolation and the renderer sandbox on, and no
   Node. The preload (`desktop/preload.ts`) gives the page `window.lokiDesktop`, with `invoke` and `listen`; the
   page's side is `app/src/shell/desktop.ts`, and `inDesktop` gates every call, so a browser tab and the phone never
   make one. Main answers a command only when it comes from a top frame on the page's own origin (`desktop/ipc.ts`).
   The preload asks main for `window.__LOKI__` (the token, the mod's port, the chat
   to open, the system, and for the Settings window which page) over that same check, so the token is never on a
   command line, in a URL or in the environment. Commands, events and their payloads keep the names the Tauri shell
   had (`daemon_status`, `loki:runtime`, `loki:update`). A link leaves loki only for `http`, `https`, `mailto` and
   `tel` (`open_url`); a window the page opens is never created, its address handed to the browser when it
   is a web or mail address, and navigation away from the page's origin is refused.
3. **Two windows.** The main window opens at 1440 × 900 (at least 900 × 600) and Settings at 820 × 600 (at least
   680 × 460), one of each (`desktop/windows.ts`). On the Mac the title bar is hidden, the traffic lights sit where
   `TRAFFIC_LIGHTS_AT` puts them (`desktop/tray.ts`, which `traffic_lights` reports to the page), and the window is
   transparent over the system's sidebar material, which follows whether the window is active. On Windows and Linux
   the window is frameless on loki's dark ground, `#1c1c1e`. `nativeTheme` follows the page's theme. The Mac app keeps
   App Nap off (`NSAppSleepDisabled` in its `Info.plist`), so the timers of a hidden window are not held back.

## How loki updates itself

The shell replaces the whole app, with the daemon and mod bundles inside it, through an updater of its own
(`desktop/update/`, plan 2026-11-15-2319, ported from the Tauri shell in plan 2026-11-25-1029). loki is not signed
by Apple or Microsoft, and Electron's own Mac updater updates only signed apps, so one updater serves all three
systems. Nothing updates the daemon apart from the app, so the two are never out of step.

1. **The channel is the shell's.** `~/.loki/updates.json` holds `stable` or `nightly`. The first run takes the running
   version's channel (a nightly's version carries `-nightly.`, as `core/version.ts` reads it), and
   `set_update_channel` writes it for the next check. Stable reads `releases/latest/download/desktop.json`, Nightly
   `releases/download/nightly/desktop.json`, and `LOKI_UPDATE_URL` overrides both. Only a newer version counts
   (`compareVersions` in `core/version.ts`), which the nightly numbering makes right for both channels.
2. **Checks run in the background, in a release build.** At launch and every six hours, by the wall clock so a
   sleeping laptop's hours count (main looks every ten minutes whether six hours have passed); never while a check or
   a download is under way or an update is ready. `check_for_updates` runs one now. A development build never checks,
   and on Linux only the AppImage does (`APPIMAGE` set): an install from the `.deb` reports `package`. Neither writes
   `updates.json`.
3. **Only a verified download is ready.** `desktop/update/remote.ts` downloads the system's update file named in
   `desktop.json`, within 30 minutes, and `minisign.ts` checks it: a minisign signature by loki's update key, which is
   compiled into the shell (`UPDATE_PUBLIC_KEY`), over the file (Ed25519, prehashed with BLAKE2b-512, `blake2b.ts`,
   when the signature says so), then the signature of its trusted comment, then that the comment's `version:` is the
   version `desktop.json` announces. The bytes then wait in memory. On the Mac, when this user cannot change the folder
   holding `loki.app`, nothing is downloaded: the state is Failed at Install, asking them to move loki. A failed check,
   download or signature is a state the page shows, never a dialog, and the running version stays.
4. **It installs on quit, or on Restart to Update.** `before-quit` in `desktop/main.ts` holds the quit while
   `Updates.quit` stops the daemon, then installs a ready update without relaunching (`desktop/update/install.ts`). On
   the Mac it unpacks the `.app.tar.gz` into a folder beside `loki.app`, moves the running app aside, moves the new one
   into its place, and puts the old one back if that fails. On Linux it writes the new AppImage beside the old one and
   renames it over. On Windows it starts the new NSIS installer, detached, with `/S --updated`, and loki quits; the
   installer replaces it once it is gone. `restart_to_update` installs and relaunches; on the Mac and Linux the swap
   comes before the daemon stops, so a failed swap leaves it running, and on Windows the daemon stops first and the
   installer starts loki again (`--force-run`). The page decides whether a chat is working before it calls it, since
   the shell has no daemon client. A crash or force-quit loses the download, and the next launch fetches it again. An
   install that fails as loki quits is kept in `updates.json` (`failed_install`: `version`, `message`); the next launch
   starts Failed at Install and holds its first check for six hours, so the same download does not repeat at every
   launch, and the record goes once that version or a newer one runs.
5. **The page sees one status.** `update_status` and `loki:update` events carry `{ channel, current, state }`,
   where `state.kind` is `idle`, `checking`, `downloading` (`done`, and `total` once known), `ready` (`version`),
   `failed` (`stage`: `check`, `download`, `signature` or `install`, and `message`) or `unsupported` (`reason`:
   `development` or `package`). In the page,
   `shell/use-loki-update.ts` mirrors the status, and `shell/update-notice.tsx` holds the Restart to Update notice and
   the menu item's action, judging from the window's attention items whether a chat is mid-turn.

## Inside the daemon

`daemon/main.ts` wires these pieces together, in this order: the lock, the keychain, the stores, MCP, the extensions
every chat gets, the chats, then the mods.

1. **The kernel (`daemon/kernel/`).** The only code that opens pi-durable's `Harness` and its SQLite stores; other
   modules use only its extension and tool API (`defineExtension`, `defineTool`, `section` and the like). Each agent has
   one pi-durable `Harness` over one SQLite file, `~/.loki/stores/<agentId>.sqlite`, opened on first use. pi-durable
   saves every model step and tool result before it is shown, so a turn cut off by a crash resumes from its last save
   when the store reopens. One file per agent spreads the writes, and a storage failure closes only that agent's chats;
   the store manager (`StoreManager`, `kernel/stores.ts`) reopens it. pi-durable numbers its own conversations, so a
   document in each store maps loki's chat ids (`local-conv-…`, and `default` for an agent's main chat) to them. A chat
   keeps its id for life, and its Inbox marks, pins and suggestions are keyed by it. An update that changes
   what pi-durable's schema holds migrates it on open, after a whole copy to `stores/backup-schema-<version>-<date>/`
   (`daemon/store-backup.ts`).
2. **Agent records, memory, and policies (`daemon/store/agents.ts`, `daemon/memory.ts`, `daemon/memory-search.ts`,
   `daemon/policies-store.ts`, `daemon/policies.ts`).** Under `~/.loki/backend`:
   `agents/<id in base64>.json` for the record (`backendName`), `memfs/<id>/memory/` for the agent's memory repo, and
   `shared-memory/` (`shared/` in the memory tools) for cross-agent user preferences. `shared/*.md` and the agent's
   `system/` markdown files go into the prompt in full; the rest (excluding `skills/` and binary files) is listed by
   path and description. Behavioral rules live in `shared/policies.json` and `system/policies.json` (`core/policies.ts`,
   capped at 10 `always` rules of at most 240 characters plus up to 6 context-triggered `situational` rules pinned
   monotonically per chat in `PolicyTracker`); `policy_upsert`, `policy_retire`, and `policy_feedback` are deferred tools
   restricted to Reflection and `/doctor`. `memory_read` supports `offset`/`limit` line pagination, and `memory_search`
   ranks keyword and exact phrase matches across `shared/` and the agent's repo. A section read from disk is reused for
   ten seconds, and a commit to any memory repo clears it at once (`daemon/section-cache.ts`). Within a chat window,
   `memory`, `goals`, `skills`, `project`, and `policies` stay frozen at their baseline text until `/clear`, compaction,
   or an engine switch (`daemon/prompt-freeze.ts`); genuine mid-chat changes arrive as compact `<system-reminder>`
   deltas on the next user turn instead of rewriting system sections (and `<accounts>` omits live connection status so
   transient disconnects never bust the prompt cache). Each change is a git
   commit, by the agent, by "Reflection", or by "Doctor".
3. **Models and keys (`daemon/providers.ts`, `daemon/credentials.ts`).** Every provider pi-ai knows. Credentials (API
   keys, or the tokens from a provider's sign-in, such as ChatGPT, OpenRouter or GitHub Copilot) are kept in the OS
   keychain through `@napi-rs/keyring`, one entry per provider under the service "loki". A key is tried before it is
   kept. Anthropic's subscription sign-in is not offered, because pi-ai implements it by presenting itself as Claude
   Code; an Anthropic API key works instead. Without a reachable keychain, keys come from environment variables only,
   and the log says so.
4. **Approvals and questions (`daemon/approvals.ts`, `daemon/ask.ts`).** A hook before every tool call decides by
   the chat's permission mode (glossary.md: Permission mode) whether to ask. The question goes to every client
   following the chat and the first answer wins. The answer is saved with the tool call, so a turn resumed after a
   crash never asks twice. `user_ask` shows a question card the same way. A script's own calls ask only in strict
   mode, and a call of a tool scripts may not call is blocked in every mode. In an advisor chat the hook runs the
   advisor's gate first (item 15), whatever the mode, and blocks what it refuses without a card.
5. **Tools.** pi-durable's own `read`, `write`, `edit` and `bash`, with `read` given loki's image processor, which
   shrinks an image to the size of a pasted one before the model gets it (`daemon/image-shrink.ts`; `bun run shrink-images` does the same to the pictures already in a store,
   `daemon/store-images.ts`). Normal chats expose a lean RISC direct toolset (`read`, `write`, `edit`, `bash`,
   `background_watch`, `codemode`, `subagent`, `user_ask`, `plan`, `chat_message`, plus `reply_propose`,
   `message_propose`, and `ticket_propose` on account-owning agents). `find` and `grep` (`daemon/tools.ts`,
   `followLinks: false`) are registered solely on `loki.read-only` for read-only subagents. `web_search` and `web_fetch`
   (`daemon/web-search.ts`), the memory tools, `goal_*`, `suggestion_create`, `subagent_status`, `subagent_stop`,
   `history_*`, `schedule_*`, `chat_list`, account tools, and all MCP tools are script-only (`callers: ["tools"]`).
   `loki.pass-tools` (added-only in `daemon/passes.ts`) wraps `memory_*` and `goal_*` back to model-callable inside
   native `reflection` and `/doctor` pass chats; `loki.read-only` does the same for `history_*`, `web_*`,
   `memory_read`, `memory_search`, and `goal_list`. `daemon/extensions.ts` installs the built-in extensions in one
   ordered list, the permission gate first among them (`loki.mcp` is installed separately, with no hooks), and each of
   loki's tools declares its kind (read, edit or command) on its own definition (`daemon/tool-kinds.ts`). Each chat runs
   commands in a `ChatEnv` (`daemon/tool-results.ts`), pi-durable's own environment except that `bash` output past its
   limits is saved to the chat's `tool-results` folder, where MCP images returned to scripts are saved too. Read-only
   subagents (`daemon/read-only-gate.ts`) may also `read` a symlink-resolved `~/.loki/chat-images/<name>` file when
   `ChatProjection.ownsChatImage` confirms that image belongs to the calling agent's chats.
6. **Skills (`daemon/skills.ts`).** The prompt lists every skill the agent has by name and description: the global
   ones in `~/.agents/skills` and the agent's own in its memory's `skills/` folder, each group under its folder, and
   the agent reads a skill's `SKILL.md` with `read` when it needs it. The chat folder's `AGENTS.md` (or `CLAUDE.md`) is a section of its
   own.
7. **Subagents (`daemon/subagents.ts`).** The `subagent` tool runs a helper in a child conversation that the call owns,
   with the parent's model, tools and folder; it asks under the parent chat's permission mode as that mode is at each
   call. Aborting the call aborts the helper. Helpers are not
   agent records, so they never appear in the Agents list, and they run no scripts. A helper knows what its parent
   writes in its brief and answers inside the parent's turn; a chat's advisor (item 15) is the other way round: a chat
   that outlives the call, on the agent's advisor model, that only reads, and answers later as a row.
   **Scripts (`daemon/scripts.ts`, plan 2026-11-11 scripts).** pi-durable's Code Mode on one daemon-wide QuickJS
   sandbox, with its limits as constants there (time, memory, scripts at once, the section's listing budget). The
   `loki.scripts` extension wraps the `codemode` tool so a script sees only the script-only tools (`callers:
   ["tools"]`, filtered per agent by `mcp.isEnabledFor`) and `read`, `write` and `edit`, runs one at a time in a round,
   and always has a deadline; its section shows stable namespaces (built-in plus configured enabled MCP servers) only
   where the tool is offered. Every chat that does not name its tools outright is offered `codemode` (plan 099), whose
   description is loki's own, shorter than Code Mode's. The release
   bundle carries the sandbox's worker (`codemode-worker.mjs`) and the QuickJS wasm beside `daemon.mjs`, and
   `daemon.mjs --check-scripts` runs one script for the smoke test.
8. **Background and scheduled tasks (`daemon/background.ts`, `daemon/schedule.ts`).** A background bash command
   keeps running after its turn; the agent reads its output, writes to it, waits on it or stops it, and its chat
   gets a `<task-notification>` when it ends. Scheduled prompts are kept in `~/.loki/state/crons.json` and checked
   once a minute; a slot missed while loki was closed fires once at the next start.
9. **The background passes (`daemon/passes.ts`).** Reflection (`daemon/reflection.ts`) keeps each agent's memory,
   atomic policies, and `shared/` preferences (reading edited/rejected reply proposals and Flow triage patterns since
   `signals_at` via `daemon/preference-signals.ts`, plus deterministic chat supervision friction and cap-pressure events
   logged to `state/friction-ledger.jsonl` via `daemon/friction-signals.ts`); Learn (`daemon/learn.ts`) writes the
   person's cards. Same process, different objectives: once a minute the runner looks
   over the chats, and a chat quiet for half an hour with new material past a pass's cursor is due for it (reflection
   also takes a chat right after its context is compacted). A run takes all of one agent's due chats at once, each
   chat's new stretch its own part, so a pass sees what recurs or conflicts across conversations; an agent gets a batch
   at most every two hours, so chats gather, unless a chat was compacted or the last batch left some behind. One chat's
   part is at most 24,000 characters (`MAX_MATERIAL_CHARS`), its oldest, and the rest waits for the next run; a batch
   reads at most 80,000 (`MAX_BATCH_CHARS`), and a chat that does not fit whole waits for the next batch. A stretch
   under 300 characters (`MIN_NEW_CHARS`), a thanks or an acknowledgement, is not worth a model call: its cursor moves
   on. Cursors stay per chat and move only when a run succeeds. Hidden chats are never due, so the passes leave helpers'
   and advisors' chats alone. A run works as the agent in that pass's hidden chat for
   the agent, cleared first, never while a chat in it is busy, one run at a time across all agents, and is measured
   (`pass_finished`, with the chats it read). The memory review (`/doctor`, `daemon/doctor.ts`) shares the queue and the
   hidden-chat run but reads the agent's whole memory instead of chats, and runs only when asked; its commits are
   authored "Doctor". Their settings and cursors are kept by `daemon/passes-state.ts`, in `~/.loki/state/passes.json`
   and `pass-cursors.json`.
   **Goals and Goal pulse (`daemon/goals-store.ts`, `daemon/goals.ts`, `daemon/goal-pulse.ts`).** `GoalsStore`
   persists goals, weekly lead habits, WOOP fields, progress entries, and pulse settings in `~/.loki/state/goals.json`
   (pure helpers and pace calculation live in `core/goals.ts`). `daemon/goals.ts` registers the `goals` prompt
   section and built-in `goal_list`, `goal_create`, and `goal_update` tools so every agent sees active goals, and
   Reflection feeds progress and `suggested` goals back after quiet chats. `GoalPulse` runs every five minutes
   (skipping quiet hours and unanswered nudges) to kick off daily focus or weekly review chats in Flow.
10. **The mod registry (`daemon/mods/`).** loki's mod API, version 1 (`daemon/mods/api.ts`): a mod registers tools and
    prompt sections, gets a say before a tool runs, transforms the person's message before it is sent, and listens to
    turn events. Each mod becomes one pi-durable extension shared by every agent's store, so one install reaches every
    chat (`registry.ts`). loki's own mod (`mod/index.ts`) is loaded first; then any file in `~/.loki/mods`, bundled
    afresh and watched (`files.ts`). Editing a mod reloads it in place: work already under way finishes on the old code
    and the next step uses the new. A mod that throws as it reloads is reported, and the one that was running is
    activated again. A mod built for a newer major API version is refused.
11. **MCP (`daemon/mcp/`).** One `@modelcontextprotocol/client` per server in `~/.loki/mcp.json` (read by `config.ts`,
    in the `mcpServers` shape other MCP clients use; legacy `alwaysLoad` fields are ignored; `servers.ts`: local over
    stdio, remote over Streamable HTTP, restarted with backoff, tools re-read when a server says they changed).
    `index.ts` registers every connected tool as `mcp__<server>__<tool>` in `loki.mcp` with `callers: ["tools"]`,
    raised `outputLimits` (16 MB / 500k lines), and `structuredOutputSchema` when the MCP tool declares an
    `outputSchema`. There is no `mcp_search`, `mcpKnown`, `McpTools.prepare()`, `McpProxy`, or `mcp` prompt section:
    scripts discover tools via `searchTools` / `describeTool` under stable config-derived `mcp_<server>` namespaces,
    keeping the prompt prefix invariant across reconnections. `mapScriptResult` (`results.ts`) saves image blocks to
    `tool-results/` and returns their paths for `read`, while leaving full text payloads in QuickJS RAM (errors are
    still trimmed with `trimError`). Outputs from scripts that call `mcp__*` are fenced with `fenceScriptAnswer`, and
    destructive calls set `first_call.destructive: true` on the script approval card. A remote server with no
    Authorization header signs in with OAuth (`oauth.ts`, the SDK's provider interface): an unauthorized connect is the
    `signin` state, Preferences opens the authorization page, and the browser comes back to the mod's loopback route
    (`oauthCallbackRoute` in `mod/server.ts`), which hands the code to `McpTools.finishAuth`.
12. **The chats (`daemon/chat-backend.ts`, `daemon/engine.ts`, `daemon/loki-engine.ts`, `daemon/chats.ts`,
    `daemon/chat-events.ts`).** `DaemonChats` runs chats for the mod's chat frames: open, send, steer, abort, approve,
    answer, models, agents, providers, the passes, memory and skills. It finds each chat's engine and hands every
    per-chat call to it through one interface (`Engine`), with two adapters: `LokiEngine` on pi-durable, and `AcpEngine`
    (item 14). `DaemonChats` serializes mutating per-chat operations (`model`, `open` with a mode, `send`, `sendHeld`,
    `deliver`, `command`, `folder`, `exportChat`) on one per-chat queue and enforces engine-switch rules
    (`engineSwitchRefused`): any eligible idle chat can switch in place between loki and any ACP agent, while busy,
    hidden, pass, helper, read-only or advisor chats refuse cross-harness switches. Switches on started chats stage
    `ChatInfo.pending_switch` (coalescing `A -> B -> C` and cancelling `A -> B -> A` cleanly without closing the origin
    session), map permission modes conservatively via `effectivePermissionMode` and `acpModeFor` in `core/chat-links.ts`,
    and commit on the first post-switch turn (or before paired-Mac export for `ACP -> loki` via `LokiEngine.flushPendingSwitch`
    or onto an ACP engine via `AcpChats.flushPendingSwitch`): `LokiEngine` resets its
    active model context (`pi.reset`) and MCP filter, appends a UI-only `loki.branch` switch divider (`<loki-switched/>`),
    closes the deferred origin ACP session, sets `ChatInfo.switched = true` (which activates `historyExtension` without
    touching `compactedSince`), and delivers a one-shot minimal handoff naming the stored row range. On loki's engine, a
    message sent while the chat is busy waits its turn, or with `steer` joins it;
    pi-durable's events become loki's chat events and are pushed to every socket. `ChatProjection` keeps a synchronous
    view of every chat (its details and its entries as thread steps), kept current from each store's commits. It exists
    because the mod asks about chats often and needs an answer at once (the chat list, the Flow, a thread's page,
    Learn's cursor), while pi-durable answers asynchronously. As it reads a message it writes each of the person's
    pictures (and tool-result images) once to `~/.loki/chat-images/`, named by its content, so a window loads a file
    instead of base64 (`daemon/chat-images.ts`), and tracks `pi.reset` boundaries (`hasReset`), per-agent image
    ownership (`ownsChatImage`), and on-demand uncapped SQLite reads (`fullThread`) for `history_search` and
    `history_read`. Each label's colour is kept by `daemon/labels.ts`. When a turn ends,
    `daemon/telemetry.ts` writes its `turn_finished` line, measured from what the store saved (`daemon/timing.ts`).
13. **The usage ledger (`daemon/usage.ts`).** What every model call cost, by hour, agent, model and origin (the
    person's chats, helpers, a background pass, or an advisor), in `state/usage.json`, for the usage page. The
    origin comes from the chat's id (`advisor-…` for an advisor, item 15) and, in `turn_finished`, the request id
    (`advisor:…`), since the ledger keeps a conversation's origin from the first time it sees it. pi-durable adds each
    call's tokens and cost into its conversation's `pi.usage` but keeps no time, so the ledger follows each store's
    commits and adds what grew to the commit's hour. It remembers each chat's last totals in the same file, so a
    restart counts nothing twice, and takes the totals of chats it has never seen as history. That history comes in
    once from analytics instead: on its first start the ledger reads the `turn_finished` lines from before it began
    (`seeded_until` in the file), their cost as `other` since a line has only the total.
14. **ACP agents (`daemon/acp/`, plan 020).** A chat whose engine is an ACP agent runs there instead of on pi-durable:
    its engine is `AcpEngine` (`daemon/acp/engine.ts`), which hands its send, stop, mode, model and commands to
    `AcpChats` (`chats.ts`). Each agent is one process (`process.ts`, on `@agentclientprotocol/sdk`, started on first
    use and again after it exits), offered no files or terminals; each chat is a session on it, resumed or loaded
    again after a restart (`resumeSession` / `loadSession`) and closed when leaving an ACP engine (`closeSession`). On a
    cross-harness switch, `AcpChats` defers the idle origin session so cancelling before sending restores it losslessly;
    on the first post-switch turn (or before paired-Mac export in `flushPendingSwitch`) it opens a fresh target session
    (enforcing mapped cold permission modes fail-closed),
    closes the deferred origin session and revokes only that origin agent's `LokiTools` bearer token, appends a
    `loki.branch` switch divider before `pi.user`, delivers a one-shot minimal handoff (or an honest notice when the
    agent lacks HTTP MCP support), and clears `pending_switch` only after `proc.prompt()` resolves cleanly. On moved
    ACP chats (`ChatInfo.moved`), `AcpChats.session()` falls back to `homeDir` when the source folder is missing on the
    destination Mac, and `movedNote()` adds a one-shot fresh-session handoff naming earlier rows for `history_search`
    / `history_read`. What
    the agent reports (`session/update`) becomes chat events and, as each message completes, `pi.user`,
    `pi.assistant`, `pi.tool-result` and `pi.compaction` entries in the chat's own store, written without pi
    (`AgentStore.appendEntries`), so the projection, the Flow, history and the passes read it as any chat; its reported
    usage (including `thoughtTokens` and running USD cost) goes into `pi.usage` for the ledger. Harness-specific wire
    quirks (`_meta.claudeCode`, `_meta["_claude/model"]`, Antigravity capability normalization, OpenCode
    `<server>_<tool>` normalization, and `mcp_<server>_<tool>` to `mcp__<server>__<tool>` normalization) live behind one
    adapter boundary (`daemon/acp/adapter.ts`). Its permission
    requests are filtered on loki's side by `shouldAutoAllow` (`NEVER_ASK`, read-only `allowedTools`, `unrestricted` mode,
    and `Approvals.isAlways`) before raising `Approvals.ask` cards, with a local `Always Allow` fallback when an ACP
    agent does not offer `allow_always`. The agent's persona,
    memory and skills go in its system prompt (`prompt.ts`). loki's own tools reach the session through `loki-tools.ts`
    (plan 044): one MCP endpoint on a random loopback port for the whole daemon, with a key per chat, kept in memory,
    that names the chat, running the same tool bodies as on pi-durable (`ChatTool`, `daemon/chat-tools.ts`); every
    agent's script-only tools (including `mcp__*` from `McpTools.chatTools()`, sharing loki's OAuth sign-in and token
    refresh) are served as one `script` tool instead of them, listed as read-only for the agent so it runs without
    asking first, run by `daemon/acp/scripts.ts` in the daemon's sandbox with `searchTools` (BM25 + `unavailableNote`),
    `describeTool`, the same one-card approval (with `first_call.destructive` highlighted), and the same fence. When
    `chat.only` is set (ACP `reflection` and `/doctor` passes), those tools are served directly. The built-in agents are
    Claude Code (through `bunx`, pinned), Cursor (`cursor-agent acp`),
    Antigravity (`agy acp`), Muse Code (`muse acp`), and OpenCode (`opencode acp`), plus the person's own in
    `state/acp.json` (`agents.ts`); what each last offered (models, via `configOptions` or `SessionModelState`,
    modes, commands) is kept in `state/acp-offered.json` for the picker. Settings › Engines shows how each stands and
    lets people configure custom `env`, `login`, and `auth_method`. Which agents there are, how each stands and what each
    offered is `AcpCatalog` (`catalog.ts`, plan 060), apart from running them: `AcpChats` tells it what a session
    offered and how a turn went.
15. **The advisor (plan 2026-11-22-2109).** A chat's second opinion, in a hidden chat of the agent's store with the id
    `advisor-<chat id>` and an `advisor_for` marker naming its chat (`core/advisor.ts` holds the id, the consult
    ledger's types, the cap and the blocks a consult and an answer travel in). Every advisor rule keys on
    `advisor_for` or the id, never on the chat's mode.
    - `daemon/advisor.ts`: `Advisors` makes the advisor chat at the first consult, single-flight per chat, through the
      store as the passes make theirs (never `DaemonChats.create`, which puts the person's usual model on top): on
      `advisorModel`'s choice (the agent's `advisor_model`, else its own model when that is loki's, else a refusal),
      in the chat's folder, in standard mode, with the tool list below and the `loki.advisor` extension, which only
      a chat that adds it gets (`ADDED_ONLY` in `daemon/kernel/`). The extension adds the advisor's prompt section,
      reads memory as read-only, drops the replies, accounts and MCP sections, and gives the advisor
      model-callable `ls`, `find` and `grep` that never follow links and history tools it calls without a script,
      since its list has no `codemode`. `followFolder` moves the advisor to its chat's folder before each consult;
      `adopt` remakes it from a moved record, re-applying what the record does not carry.
    - `daemon/advisor-gate.ts`: `ADVISOR_TOOLS`, the list by name, and `advisorRefusal`, which the approvals hook
      (item 4) runs first for a chat with `advisor_for` and turns into a block with a reason, never a card: a tool
      off the list, `bash` that `isReadOnlyCommand` refuses, and any path (each `bash` word, `~` and `file:` spelt
      out; the working folder when a file tool names none) that resolves, links followed, inside the data folder,
      other than the agent's memory and the advisor's own `tool-results`. A recursive search of a folder above the
      data folder, or one that follows links, is refused too.
    - `daemon/changes.ts`: `changes_read`, a deferred tool of its own extension that only the advisor's list offers,
      and `changeList`, which `/advisor` alone uses. git runs with the system and global config off, every program a
      folder's config can name switched off by `GIT_CONFIG_*` pairs (fsmonitor, hooks, pager, external diff,
      signature programs, every filter driver the config lists), and each kind's options from an allowlist, paths
      only after `--`. `daemon/advisor-changes.ts` turns the change list into a consult or a "Nothing to review"
      notice.
    - `daemon/advisor-consults.ts`: `AdvisorConsults`, the queue. Each chat's ledger (`advisor_consults` on its info)
      runs queued → running → answered, failed, stopped or dropped; the cap counts the agent's consults over the
      last hour on an injected clock (`agentConsultsInHour`). loki submits a consult only while the advisor is idle,
      with an `advisor:` request id, and reads the answer as the advisor's last text after the consult's input.
      Every end but dropped is delivered through `DaemonChats.advise`, which does what `send` does at the chat's own
      power (not the chat-link path's turn hold) but leaves the saved draft alone; an answer a Stop withdrew is
      written back as a row that starts no turn (`keepIfWithdrawn`). On start it re-attaches to a running consult
      whose run is live and ends the rest as "loki restarted". `drop` (archive) and `hold`/`release` (a move asked
      during an answer, `move_to` on the chat) are here too; `view` builds the strip's `AdvisorView`.
    - The daemon's side of the chat: `DaemonChats` runs `/advisor` in `command`, sends to an advisor chat without
      `steer`, archives the advisor with its chat, and carries it in a move (`daemon/chat-move.ts`'s
      `MovedAdvisor`). `chat_model` on an advisor chat leaves the agent's usual model alone (`mod/frames/chat.ts`).

## loki's own mod

`mod/index.ts` (`activateLoki`) is loki's product code: everything that is not a chat. It runs inside the daemon on the same mod API
any other mod uses, and the daemon hands it the chats as its host (`chats` to read, `chat` to run). The host also
hands it the memory repos and their queue (`memory`, plan 046), this Mac's install id
(`macId`), the keychain (`secrets`), the suggestions on each chat's record (`suggestions`), the link card (`askLink`), the dev reload's restart
and build (`daemon`) and the usage ledger (`usage`). Built-in product code and the daemon share the `daemon/daemon.mjs` bundle.

1. **The agent's tools.** `chat_list` (the agents and open chats on this Mac and the paired Macs, with each chat's purpose line and its
   links), `suggestion_create`, `chat_message` and `advisor_consult` (item 7). `chat_list` is scripts' only (plan
   099). These are marked
   read-only and listed in `NEVER_ASK` (`daemon/approvals.ts`), so no mode asks about them, and a call from a
   background pass fails, as does `advisor_consult` from an advisor chat; `chat_message` asks on its own link card
   instead.
2. **Suggestions** (`mod/suggestions.ts`). A chat's suggestions live on its own record, in its store on its home Mac,
   so they persist with no file of their own and move with the chat. That Mac carries out every action: a client
   sends `suggestion_decide` (send, draft, reject) or `suggestion_retarget`, routed by the chat like any chat frame;
   the mod moves the suggestion from pending to sending to its end in one step under the chat's lock, so the first
   action wins. A send is a `chat_send` request to the target's Mac that waits for its reply, with the suggestion's
   id as its `send_id` and a `<loki-suggested/>` mark in its context; a saved draft is a field on the target chat's
   record.
5. **Chat links** (`mod/chat-links.ts`, plan 067). A chat's leave to message another, kept in
   `~/.loki/state/chat-links.json` on each linked chat's Mac. `chat_message` with no live link asks through the host's
   `askLink`, the daemon's `Approvals.ask` with a question whose input is the link (the app draws it as the link card);
   an allow keeps the link here and sends `chat_link_put` to the other chat's Mac. The message is a `chat_message`
   request routed by its chat; the Mac it lands on checks its own copy of the link and the hourly cap, then sends it in
   with `ChatBackend.sendHeld`, which writes `turn_cap` on the chat's record before the message goes in. The approval
   gate runs a chat with a `turn_cap` in the stricter of it and the chat's mode; the person's next message to the chat
   while it is idle clears it.
6. **Learn.** The cards, leads and lessons on disk and the section's frames; the cards are written by the daemon's
   Learn pass, in a hidden chat of the agent's own, so no chat you read is touched.
7. **Goals (`mod/frames/goals.ts`).** Handles the `goals_*` frames for listing, creating, updating, deleting,
   recording progress, toggling weekly habits, changing Goal Pulse settings, running a pulse check-in now, and starting
   discovery or goal work chats (`goal_title` carried into chat metadata for Flow priority boost). Broadcasts
   `goals_changed` whenever `GoalsStore` mutates.
7. **The sockets.** The WebSocket server on `127.0.0.1:41414` for the desktop window and a browser tab, and the LAN
   listener on `0.0.0.0:41415` for paired phones (off by default). `mod/sockets.ts` holds both, and every push
   names who it is for: everyone, this Mac's tabs, or the paired Macs only (plan 052).
8. **The chat list and the inbox** (`mod/chat-listing.ts`). Which of this Mac's chats show, and what each row says.
   One rule decides which chats are the person's own: not hidden, not a background pass's, of an agent the person
   has, never a helper agent's. The chat list also shows archived chats and lessons; the
   inbox shows only open chats. Both lists, a paired Mac's view of this one and the `chat_meta` push read their
   rows here.
7. **The advisor** (`mod/advisor.ts`, `mod/chat-advisor.ts`; the daemon's side is item 15 above). `advisor_consult`
   (`mod/tools.ts`) is a mod tool, so a chat on an ACP agent reaches it through loki's tool server; it refuses in an
   advisor or pass chat, builds the change list for a call with no text, and hands the consult to the host's
   `ChatBackend.consult`. `mod/advisor.ts` holds the `advisor_consult` prompt section every other chat gets (when to
   consult, what to send, that the answer comes later, the cap, `Nothing new.`) and the tool's reply. The strip reads
   one whole-value `advisor` field on the chat's state: `withAdvisorOnOpen` adds it on open, and `AdvisorStrips`
   pushes it again as an `advisor` chat event when the ledger changes or the advisor chat's turn starts or ends. In
   the app, `app/src/chat/advisor-header.tsx` draws the strip, `AdvisorAnswerRow` in `chat/transcript.tsx` the answer
   row (`core/harness.ts` reads the `<loki-advisor-answer>` block into it), and `OpenAdvisor` is the context that
   opens the advisor chat by its runtime id, which hidden chats need: `desk/advisor-pane.tsx` in place of the chat's
   pane on the Mac, a conversation page on the phone.
8. **The exposed MCP server** (`mod/mcp-server.ts`). Off by default (`~/.loki/state/mcp-server.json`), with a
   dedicated 32-byte random hex Bearer token kept in `host.secrets`. Mounted at `MCP_SERVER_PATH` (`/mcp`) on the
   loopback server only (never on the LAN listener), sharing `McpHttpRelay` from `daemon/mcp/proxy.ts` with
   `LoopbackMcpHttp`. Exposes 7 read-only tools (`agent_list`, `chat_list`, `chat_read`, `chat_search`, `memory_list`,
   `memory_read`, `memory_search`) reusing `ChatListing` visibility rules, `daemon/history-tools.ts`, and
   `daemon/memory-search.ts`.

## The ports, and why there are two

Both listeners belong to loki's mod inside the daemon. Each is guarded.

| port | listener | trusts | serves |
| --- | --- | --- | --- |
| 41414 | loopback (`mod/server.ts`) | the token in `~/.loki/token`: in the WebSocket subprotocol on `/ws` (`loki.t.<token>`, `core/ws-auth.ts`), as `?t=` only for the GETs an `<img>` makes; a dedicated keychain Bearer token on `/mcp` | `/ws` (every frame), `/health` (no token), `/uploads`, `/chat-images/`, agent faces, the MCP sign-in's return, `/mcp` (read-only MCP server, off by default) |
| 41415 | LAN, off by default (`mod/lan.ts`) | a per-device `HttpOnly` cookie from pairing; a paired Mac's bearer token on `/peer/*` | the built web app as a single-page app, `/health`, `/pair`, `/me`, `/unpair`, and the same `/ws`, `/uploads`, `/chat-images/` and faces; for paired Macs, over the tailnet only, `/peer/pair`, `/peer/hello`, `/peer/unpair`, `/peer/uploads` and `/peer/chat-images/` |

1. **Why a socket at all.** The daemon runs in Node and the app runs in a browser context (the desktop window, a tab or a
   phone). A socket is the only bridge between them. Every client speaks the same protocol over it, chats included.
2. **Why the token.** The shell writes `~/.loki/token` (mode 0600) and hands it to the page before any script runs;
   the daemon is told its path with `--token-file`. Only something that can read your files can connect.
3. **Why a second port for the phone.** A token the shell hands the page is fine on one machine and useless on a
   network. The LAN listener serves the page to anyone (it is public code) but lets a device in only after `POST /pair`
   with a code from Settings › Phone, answered by a cookie the page's JavaScript never sees. The desktop token is
   refused there. From the app's side the difference is one flag: the served page carries
   `window.__LOKI__ = {lan: true}`, `boot.tsx` mounts `<Phone/>` instead of `<Shell/>`, and the same hooks connect to
   `/ws` with the cookie.
4. **Tailscale.** When Tailscale runs on the machine, the same 41415 listener is reached by the tailnet name, and
   `tailscale serve` can front it with https inside the tailnet. There is no third port of loki's own.

## One protocol

Every client speaks loki's frame protocol on `/ws`, and every frame is declared once in the frame table,
`core/frames.ts` (glossary.md: Frame, Frame table).

1. **Requests** (`history_get`, `chat_send`, `chat_approve`, `learn_grade` …) carry a `request_id` and are answered by
   their reply or by one `error`.
2. **Sends** (`seen_mark`, `lan_set` …) are answered by the pushes they cause.
3. **Pushes** (`chats`, `seen`, `chat_event`, `learn_changed` …) arrive unasked.

The table also says which frames a paired phone may send, and parses each frame before its handler sees it.
`mod/bridge.ts` routes a frame to its handler under `mod/frames/`; the chat frames' handler (`mod/frames/chat.ts`)
passes them to the daemon's `DaemonChats`. On the app's side, `FrameChatClient` (`core/attention/chat-client.ts`)
is the chat half of `useAttention`. One protocol replaced two: the desktop shell no longer relays anything, and a
browser tab and the phone no longer need a tunnel.

The Inbox's marks live here too: `seen_mark` and `seen_unmark` are done and not done, `viewed_mark` is a look, and
`focus_add` reports engagement the mod cannot see. Each change pushes `seen`, so the desktop and a phone read the
same marks from the mod's `attention.json`.

## Following one message

You type in the chat box and press Enter.

1. The page shows your words at once and records them as your own send, so the echo is not shown twice.
2. It sends a `chat_send` request on `/ws` with your text, any images, and a context note with the local time and
   working folder.
3. The mod's router hands it to `DaemonChats.send`, which hands it to the chat's engine. On loki's own (`LokiEngine`),
   every mod's message transform runs.
4. The kernel submits the message to the agent's Harness. pi-durable saves it, renders the prompt sections in the
   order their extensions were installed (MCP's `mcp`; the built-ins' `memory`, `skills`, `project` and, once the
   chat has been compacted, `history`; then each mod's own; and last the chat's `instructions`, which only a pass's
   hidden chat sets), keeps that order from turn to turn so the provider's prompt cache holds, and streams a request
   with the conversation after them to the provider through pi-ai.
5. The model streams back thinking, text or tool calls. pi-durable saves each step; the daemon turns its events into
   chat events and pushes them as `chat_event` to every client following the chat.
6. Before a tool runs, the approval hook checks the permission mode. If you are needed, an approval card appears on
   every client, and the first answer wins. The tool runs on your machine, and its result goes into the next request.
7. The page's ThreadModel folds the steps into rows: the reply types out, tool markers appear, the status updates.
8. When the turn ends, the chat's Inbox card and sidebar reflect it. Later, once the chat is quiet, reflection may
   update the agent's memory.

If the daemon dies mid-turn, the shell starts it again, the store reopens, and the turn resumes from its last saved
step. A tool that was mid-run and is not safe to repeat is reported to the model as interrupted.

## Several Macs

Plan 023 (`docs/plans/2026-10-18-023-feat-loki-multi-mac-plan.md`) lets one person's Macs share their agents. Each
Mac still runs its own daemon over its own `~/.loki`, and every chat still has exactly one writer: the Mac it lives
on, its **home**. The Macs talk to each other directly over the tailnet; there is no server. `mod/peering.ts` wires
every piece below once and hands the rest of the mod what it needs: the routes for the listener, the router for the
bridge, Preferences › Macs' frames, and the lists with the paired Macs' chats in them.

1. **Pairing** (`mod/peers.ts`). A Mac is named by its install id (`state/device-id`) and its own name. Two Macs pair
   with a code over the phone listener's port, tailnet only: each mints a token for the other, keeps its hash in
   `state/peers.json` and the other's token in the keychain. While any Mac is paired the listener stays up with the
   phone switch off (the phone's routes then answer 404), and the daemon holds `caffeinate -s` (`daemon/awake.ts`).
2. **The peer link** (`mod/peer-link.ts`). One socket from each Mac to every paired Mac's `/ws`, with a bearer token,
   reconnecting with backoff. Its first frame, `peer_ping`, also compares the peer protocol (`PEER_PROTOCOL`): a Mac
   on another one is "outdated" and asked nothing. A paired Mac's socket has its own allow-list (`PEER_FRAMES`, the
   `peer` flag in `core/frames.ts`), never the desktop's or the phone's.
3. **Agents** (`daemon/store/agent-sync.ts`, `mod/peer-agents.ts`). Agent ids are the same on every Mac. Each record
   field carries when and where it last changed and the later change wins; `home_mac` is one of them. A delete
   leaves a tombstone (`backend/tombstones.json`). Only an agent's home creates its main chat.
4. **Chats** (`mod/remote-chats.ts`, `mod/chat-directory.ts`, `mod/chat-router.ts`). A chat is a single-writer actor
   at its home; frames are its messages and the peer link carries them one hop. Each Mac lists its own chats and
   every paired Mac's, fetched over the link and marked with their home (`home`, `home_name`, `reachable` on desks and
   Inbox rows); the lists are for showing only. Where a chat lives is the chat directory's: this Mac's chats from its
   store, each paired Mac's from its own word (its list, its `chat_left`), and a chat no one claimed asked for
   (`peer_where`). A Mac that let a chat go keeps a forwarding note and answers a stale frame with an error carrying
   `moved_to`, which the asking Mac follows once. The bridge sends a chat frame about another Mac's chat
   there as it is (`route`) and passes back the pushes of the Mac the directory names for that chat, so Macs never
   echo each other. A new chat's home is its agent's while that Mac is in reach (`chat_create`'s `home`). Files
   attached here go to the home's uploads first. An advisor chat lives where its chat does: the directory answers for
   `advisor-<chat id>` as for the chat (`holderOf`), so the copy a move leaves hidden on the old Mac never answers.
5. **Memory** (`daemon/memory-sync.ts`, `mod/peer-memory.ts`). After a repo settles in its queue
   (`daemon/repo-queue.ts`) paired Macs are told (`memory_changed`) and fetch the commits they lack as a git bundle,
   merged in the same queue. A clash keeps the home's text and writes the other side to `conflicts/sync.md`, which
   reflection reads. Background passes read each chat on the Mac it lives on; a moved chat's cursors go with it.
6. **The person's state and config** (`mod/peer-state.ts`). One snapshot, pulled on connect, on `state_changed` and
   every five minutes: marks with times (`unseen` beside `seen`), focus per Mac summed (`combineFocus`), pins and
   label colours with change times, Learn and mods file by file (`mod/learn-sync.ts`), mcp.json entry by entry
   (`daemon/config-sync.ts`). A `state_changed` names the folders that changed (`learn`, `mods`), and only those of
   Learn's and the mods' files come with the small parts; on connect and every five minutes all of it comes.
7. **Moving chats** (`daemon/chat-move.ts`, `mod/chat-moves.ts`). Once after pairing, and when an agent's home is
   set, a Mac takes over the idle chats of agents homed on it: copied out, imported under the same id, then hidden on
   the old Mac with its schedules stopped and any live ACP session closed (`finishMove`). ACP chats carry
   `MovedChat.info.engine` sanitized with `session_id: null` (stripping local session ids and cost) so the destination
   Mac starts a fresh ACP session over the preserved thread history. `chat_move` moves one chat by hand: routed to the Mac it lives on, which
   asks the target to take it (`peer_chat_take`) the same way. `ChatMoves` holds both sides of a move and is the
   peer frames' `moves`; its tests join two of them with an in-memory link. A chat's advisor chat and its consult
   ledger go inside its moved record (`MovedAdvisor`). A chat whose advisor is answering is busy, so the hand-over
   skips it, and a move by hand is held instead: `AdvisorHolds.holdMove` saves the target on the chat (`move_to`),
   and `ChatMoves` starts the move when `onAnswerLanded` says the answer has landed and the chat is idle, or at
   start for a held move with nothing running. When the target is out of reach as the answer lands, the move is let
   go (`releaseMove`) so the chat's consults go on.
8. **What wakes each syncer** (`mod/peer-sync.ts`). The links hand every status and push to `PeerSync`, where each
   syncer (agents, memory, moves, state, group, directory) names the pushes that wake it, what it does when a Mac
   comes into reach, and the syncer it waits for: agents, then their memory, then the chats that move with them;
   the rest side by side. A failure is logged (`peers:sync-failed`) and stops no other syncer. A chat moved by hand, or started away from its agent's
   home, is `placed` (its ChatInfo) and the hand-over skips it. A chat coming back to a Mac that let it go sets the
   hidden copy aside under a new key first (`AgentStore.retireChat`). The Mac a chat leaves holds it (no message goes in) from the
   start of its copy until the other Mac says it has it; the hold is kept in `state/chat-moves.json` and never lapses
   (plan 096). When a Mac comes into reach, `ChatMoves.settle` asks it with `peer_where` about each chat held for it,
   before the hand-over runs: one it holds is let go here, one it never got takes messages again, and one the person
   kept here (`chat_move_keep`, while that Mac was out of reach) is let go there with `peer_chat_moved`.

## Where things live on disk

Everything is under `~/.loki` (`LOKI_DIR` overrides it, for tests and a second loki).

1. `token`: the capability token the shell, the page and the daemon share.
2. `daemon.lock`: the pid of the daemon serving this folder.
3. `daemon/`, `mod/`, `app/`: the installed daemon bundle, mod bundle and phone web app (release builds).
4. `stores/<agentId>.sqlite`: each agent's chats, in pi-durable's SQLite format; and `stores/backup-…/`, whole copies
   made before a migration.
5. `backend/`: agent records (`agents/`, each file named by the agent's id in base64) and memory repos
   (`memfs/<id>/memory/`).
6. `uploads/<date>/`: files attached to messages; `chat-images/`: the pictures in your messages, named by their
   content; `tool-results/<chat>/`: tool output too big for the chat, saved whole.
8. `recall/`: Learn's cards, leads and lessons; `scratch/`: where a pass on an ACP agent runs before the agent has a
   memory folder.
9. `mcp.json`: your MCP servers.
10. `state/`: small files: schedules (`crons.json`), pins (`pins.json`), the Inbox's marks (`attention.json`),
    "always allow" answers (`approvals.json`), label colours (`labels.json`), the usage ledger (`usage.json`), the
    passes' settings and cursors (`passes.json`, `pass-cursors.json`), ACP agents and what each offered (`acp.json`,
    `acp-offered.json`), the LAN switch (`lan.json`), paired phones
    (`devices.json`), paired Macs (`peers.json`), this install's id (`device-id`), recent models for the picker
    (`recent-models.json`), the chats held for a move to another Mac (`chat-moves.json`, plan 096), each agent's
    switched-off MCP servers (`mcp-agents.json`). For email and Slack (plan 067): the connected accounts and their owners (`accounts.json`), each
    account's thread records (`account-threads/<account id>.json`), the chats hand-offs made (`handoffs.json`),
    each chat's reply proposals (`reply-proposals.json`), the people each mailbox has mail with (`mail-people.json`,
    plan 076), and mail replies held for their undo (`outbox.json`).
11. `mods/`: mods of your own, loaded after loki's.
12. With paired Macs (plan 023): `state/peers.json` (the Macs and their token hashes), `backend/tombstones.json`
   (agents deleted anywhere), `state/mcp-sync.json` and `recall/.sync.json`, `mods/.sync.json` (what was seen last,
   to notice changes), and in each agent's memory `conflicts/sync.md` while a clash waits for reflection.
13. `logs/`: `daemon.log` (the daemon's output, appended across restarts, and set aside as `daemon.log.1` once past
    10 MB) and `events.jsonl` (the local usage events). The mod's trace log, `mod.log`, sits in `~/.loki` itself.
    A line of either log is the time in UTC, a severity (`info`, `warning` or `error`) and the message
    (`core/log-line.ts`); the daemon's lines also name its process, `loki-daemon[<pid>]:` (`daemon/report.ts`), since
    more than one daemon can write to the file over time. What Node prints by itself, a stack trace say, has neither.
14. `updates.json`: the update channel, Stable or Nightly, and the last install that failed as loki quit, which the
    shell keeps (`desktop/update/updates.ts`).

Outside it: the global skills in `~/.agents/skills`,
and provider credentials in the OS keychain. An account's Gmail tokens (and own Google app, if any) live only in the
keychain, under `account:<account id>`, never in a file, since agents can read `~/.loki`; so does a Jira site's, as
JSON of the site's API host, the person's email, the API token and, for a site on its own domain, the host its links
use; a Slack session lives only in the mod's memory, read again from the Slack desktop app when it is needed.

## One way per job

A few jobs come up everywhere. Each has one helper in `core/`, so code that does the job looks the same wherever it is
(plans 054 and 059). Lint flags a hand-written listener set and a hand-written error message; a queue or a burst
timer written by hand stays a convention, as its shape is also ordinary code:

1. **Telling others something changed**: `Listeners` (`core/listeners.ts`). `add` returns the way to stop, and `emit`
   tells everyone.
2. **Async work one piece at a time**: `serialQueue()`, or `keyedQueue()` for one queue per repo, chat or provider
   (`core/serial.ts`). A failure never blocks the next piece.
3. **A burst of calls as one run**: `coalesce` when a steady stream should still run every so often (a redraw, a
   write), `debounce` when it should wait for quiet (a folder still being written) (`core/timers.ts`). Per desk,
   `ScopeDebouncer` in `mod/lifecycle-events.ts`, one `debounce` per desk.
4. **Talking to the daemon from the app**: a chat's calls through `ChatStore`, settings through `daemonCalls`.
   What the mod's pushes leave in a tab is `applyPush` in `app/src/workspace/workspace-pushes.ts`, a pure fold (plan 058); the
   socket hook keeps only the socket and the effects a push asks for.
5. **An error in words**: `messageOf(err)` (`core/errors.ts`).
6. **Something with a real and a test version**: an interface it is given (a `Pick` of the real class, or a small
   interface), rather than a class it builds. `DaemonChats` still builds its two engines itself.

## Where the code lives

1. `daemon/`: the daemon. `main.ts` wires it; `kernel/` is the only door to pi-durable; `store/` the agent records;
   `mods/` the mod API and registry; the rest one file per capability
   (approvals, providers, memory, tools, skills, subagents, background, schedule, the passes, reflection, Learn, chats,
   the advisor).
2. `mod/`: loki's own mod. `index.ts` wires it, and `peering.ts` the paired Macs; `server.ts` and `lan.ts` hold the
   ports, and `sockets.ts` pushes to them; `bridge.ts` routes each frame to its handler under `frames/` (one module per
   feature: chats, seen marks, history, folders, Learn, suggestions, agents, the phone listener, the paired Macs,
   the daemon's restart and build, and usage; `context.ts` is what every handler works
   with); `chat-source.ts` reads chats from the daemon's projection;
   `seen.ts` keeps the done and viewed marks and the focus weights; `suggestions.ts` keeps the suggestions; `pins.ts`,
   `folders.ts`, `agents.ts`, `reflection.ts`, `skills.ts` and `recall.ts` back pins, folders, the Agents pages and
   Learn; `skill-sources.ts` says where each skill came from and refreshes the installed ones; `models.ts` keeps the
   recent models for the picker; `tools.ts` holds `chat_list`, suggestion, `chat_message` and
   `advisor_consult` tools; `advisor.ts` and `chat-advisor.ts` the advisor's prompt and strip; `requirements.ts` says
   what this Mac lacks to run a chat; `uploads.ts` and `chat-images.ts` serve attached files and the pictures in
   messages; `pairing.ts`, `devices.ts`, `tailscale.ts` and `static.ts` are the phone listener; `peer-group.ts` pairs
   every paired Mac with every other. Email, Slack and Jira
   in the Flow (plan 067): `accounts.ts` keeps the connected accounts and their owners (and asks paired Macs which they
   hold, so one account lives on one Mac), and `frames/accounts.ts` serves them to Preferences; `account-watcher.ts`
   is the one watcher, ticking every account's sync once a minute, each on its own, and marking an account failing for
   now after three failed ticks in a row; `gmail-sync.ts` and `slack-sync.ts` are those syncs, over the thin clients `gmail.ts` and `slack.ts`, whose send calls only
   `outside-threads.ts` reaches, for the person's own reply and their Send on an agent's proposal (the scripts' Gmail
   tool saves drafts, plan 2026-11-14-1530);
   `google-signin.ts` and `google-app.ts` are the Google loopback sign-in (for Gmail, Drive, Sheets, Docs and Calendar)
   and the shared Google app; `google-auth.ts` is one Google account's tokens, refreshed once for every caller, and its
   request layer, shared by the Gmail client and the Google tools; `google-tools/` holds the script-only `google_*`
   tools (plan 2026-11-11 scripts): `core.ts` checks the account at every call, keeps files in the chat's folder and
   full listings in its tool-results folder, then one file each for Gmail, Drive, Sheets, Docs, Calendar and
   `google_api`;
   `slack-session.ts` reads the Slack desktop app's session (with `slack-leveldb.ts` and `slack-snappy.ts` for its
   files); Jira (plan 2026-11-10-1451) has `jira.ts`, the client over `fetch`, whose one write is the person's comment;
   `jira-text.ts`, which turns Jira's document format into plain lines and back; `jira-sync.ts`, the sync of a site's
   watched tickets (an account id `jira:<API host>:<Atlassian account id>`; its watermark, a memo of each ticket's
   update time and the past fill's page token kept in the account record's backfill) and its write-back, which writes
   nothing to Jira; and `jira-view.ts`, which builds a Jira card's ticket (fields, description, changes) and its
   window of comments, or the older merged log of comments and changes when the app does not ask for the ticket, and
   the whole ticket for a hand-off and `jira_read`; `account-threads.ts` keeps each thread's record and yields the outside cards, and its `OutsideSource` is
   each provider's write-back (plan 070): `archive`, `markRead`, `markUnread`, `addLabels` and `restore`, each
   recording what it changed so `restore` puts back exactly that for undo, and `labels`, the account's Gmail labels
   for the picker. `gmail-sync.ts` and `slack-sync.ts` implement them (Slack's `markRead` and `archive` are the same
   clear, `SlackSync.archive`: it reads the card's thread or DM and its channel's unread Activity first, refuses when
   someone else wrote after the card in a DM or followed thread, then marks the DM, the followed thread and the
   Activity items read up to what the person has seen, plan 2026-11-20-1041; its `markUnread` writes nothing, and
   `restore` marks the thread and items unread again); `AccountThreads.reopen` opens an archived thread again as
   the same card when it is back in the Gmail inbox, by undo or by hand in Gmail; `handoff.ts` gives a thread to its
   owner's chat, then ends it out there through `AccountThreads.archiveHandedOff`; `outside-threads.ts` reads a card's
   whole thread and sends the person's own reply, then the move of the key that sent it (plans 068 and 070), with
   `google-tools/gmail.ts` the only callers of the clients' send calls; for mail it also answers what the recipients line starts from (`compose`) and
   writes the reply as Gmail does (plan 076), with `mail-compose.ts` (the body: signature, quote, forward),
   `mail-outbox.ts` (the 10-second hold for undo send) and `mail-people.ts` (the people each mailbox has mail with, fed
   by `gmail-sync.ts` and by what the person sends, its address headers read by `core/mail-header.ts`, which the card's
   thread in `app/src/workspace/mail-thread.tsx` reads too, plan 078); `inbox-ledger.ts` keeps the person's moves on outside cards with what each
   thread was (plan 069); `account-ops/` reads a thread from each service once, as loki's messages (`thread.ts`, `gmail.ts`,
   `slack.ts`; Jira's is `jira-view.ts`'s `jiraThreadText`), for hand-offs, cards and scripts alike, `fence.ts` fences
   other people's text for the model, and `script-tools.ts` gives scripts `slack_read`, `jira_read` and `flow_list`
   and the prompt's list of the owner's accounts without live connection status (plan 097, which removed `account_list`, `account_read` and
   `account_search`); and
   `reply-proposals.ts` holds `reply_propose`, and on the person's Send hands the reply to `outside-threads.ts`, whose outbox holds it 10 seconds and sends it.
3. `core/`: pure TypeScript both halves import (no I/O, no framework). `chat-scope.ts` (the shared vocabulary),
   `frames.ts` (the frame table) with `frame-types.ts`, `daemon-calls.ts` (the settings and agent calls over it),
   `harness.ts` (recognising harness markup in transcripts), `ws-auth.ts` (the token in the socket's subprotocol),
   `usage.ts` (the ledger's rows), `labels.ts` (the rules for a label's name),
   `models.ts` (the model picker's harnesses, models and efforts), `pairing-code.ts`, `attention/` (the Flow: the chat
   client, the attention model, queue and focus ranking, `rest.ts` for a card's read and later rests and the per-kind
   return times (`ReturnTimes`, kept on the daemon by `mod/seen.ts`), `chat-store.ts` with every
   chat's state and calls, and `useAttention` over it; `thread.ts` is the ThreadModel, `pi-steps.ts` reads Pi's messages
   as its steps, `transcript.ts` is one row as loki shows it, `content.ts` an outgoing message's attachments, and
   `commands.ts` the slash commands), `recall/` (Learn's cards and scheduling), and for email and Slack
   `mail-filter.ts` (whether an email is from a person, to you) and `account-refill.ts` (the most older items an account keeps open).
4. `app/src/`: the UI. `boot.tsx` picks the surface; `shell/` is the desktop frame (the sidebar with its places, ⌘K,
   keymap, Welcome, Preferences host); `workspace/` a chat's pane (Messages and Workers tabs) and the
   Inbox deck, whose `deck-moves.ts` makes read, later, archive, label and undo the same on every card and sends a
   typed reply with the key's move, beside `return-picker.tsx` and `label-picker.tsx`; `chat/` the
   thread, composer and suggestion cards; `agents/`, `recall/` (Learn) and `settings/` the other sections; `phone/` the
   phone; `shared/` logic both surfaces share; `components/` the chrome
   primitives (on the desktop, wrappers over `ui/`'s shadcn components, plan 2026-11-15-1035; the phone keeps their own
   markup); `kit/` the tokens (Liquid Glass, plan 2026-11-12-1505: one look, day and night). The desktop's chat pane and Flow's cards (plans 096 and 097) add three: `ui/` holds shadcn's components on Base UI and, in
   `ui/ai-elements/`, Vercel's AI Elements, both copied in and bent to loki's rules, imported as `@/ui/…`; `lib/utils.ts`
   is the one `cn`, which knows loki's type sizes and shadows; `item/` draws one item (a chat, a Slack thread, an email,
   a Jira ticket) from the `ItemView` its pure adapter `item-view.ts` builds, with the header, the moves, the timeline,
   the agent's turns, work, plan and thoughts, proposals and the Composer. The phone keeps its own thread and cards:
   `chat/conversation.tsx` draws the Timeline and the Composer unless it is given `touch`, and `workspace/outside-card.tsx`
   draws an outside thread with the item components only when asked (`items`).
5. `desktop/`: the Electron shell, TypeScript that `scripts/build-desktop.ts` bundles with `Bun.build` into
   `desktop/dist` (main and preload; `bun run start` and `bun run dev` rebuild it on every launch). Its modules take
   Electron's API as a parameter, so `bun test` runs them without Electron. `main.ts` wires it: the windows, the
   single-instance lock, the scheme, the commands the page calls, the tray and the updater; `windows.ts` the two
   windows and which links leave loki; `scheme.ts` serves the page; `preload.ts` and `ipc.ts` the
   page's bridge and main's checked side of it; `env.ts` the token file and `__LOKI__`'s values; `daemon.ts` starts,
   supervises and stops the daemon, writing its log through `daemon-log.ts`; `bun-search.ts` finds the machine's Bun
   and `bun-install.ts` downloads and verifies the official Bun release archive; `tools.ts` fetches PortableGit on Windows (pinned in
   `runtime.json`) and checks for git; `procs.ts` finds a leftover daemon; `install.ts` puts the bundles
   in place; `menus.ts` the Mac's menu bar and pop-up menus, where an action's Lucide icon, drawn by the page as a PNG,
   shows as a template image that follows dark mode and the highlight (the page sends the menu as data,
   `shell/native-menu.ts`, and gets back the index of the item chosen); `tray.ts` the tray, the dock badge, the
   global shortcut and where the traffic lights sit; `page-reload.ts` reloads the windows on a new page build;
   `update/` checks for, verifies and installs a newer release. `desktop/nsis/` and `desktop/linux/` hold the Windows
   installer's step that removes a Tauri install and the `.deb`'s AppArmor profile, which `electron-builder.yml`
   packages. The page's side of the bridge is `app/src/shell/desktop.ts`.
6. `scripts/`: `dev.ts` (`bun run start` and `bun run dev`), `build-desktop.ts` (the shell's bundle, and with
   `--stage` the app folder electron-builder packages), `build-mod.ts` (the daemon and mod bundles the app ships),
   `trial.ts` (the timing trial), `smoke.ts` (the built bundle in a scratch home), `check-pr-title.ts` (a PR title
   against the commit rules, run by `pr-title.yml`), `check-update-key.ts` (a release build's update signatures
   against the shell's update key, run by `release.yml`), `shrink-images.ts` (the pictures already in the stores),
   `springs.ts` (the kit's springs into `tokens.css`), `cask.ts` and `release.ts`.
7. `test/` (`bun test --parallel`) and `test-node/` (Node's own runner, for what needs real SQLite, sockets or processes:
   resuming after a crash, store backup, migration and images, mods from a folder, the LAN socket, and paired Macs'
   pairing, links, groups, agents, memory and remote chats).

## One codebase, three systems

Windows and Linux are preview builds of the same code, with a few seams where the systems differ. Each seam is one
place, and the Mac's side of it is what shipped first.

1. **The page learns the system once.** Main puts `os` (`macos`, `windows`, `linux`) in `window.__LOKI__`, which the
   preload asks for before the page's scripts run; `platform` in `app/src/workspace/env.ts` reads it, or a browser tab's
   user agent. Keys, chrome, copy and gating read that one value; `core/` stays system-free
   (`test/core-portability.test.ts`).
2. **Keys come from the keymap.** `formatKeys` in `app/src/shell/keymap.ts` writes ⌘ ⌥ ⇧ on the Mac and Ctrl,
   Alt, Shift elsewhere; a binding whose Mac key the other system keeps for itself carries its own keys there
   (`keysOn`), and a label that only fits there its own label (`labelOn`). `os-words.ts` holds the other
   per-system words (this Mac, this PC, this computer; Finder, File Explorer).
3. **Mac extras exist only on macOS.** The tray, dock badge, global shortcut, native menu bar and pop-up menus are
   set up only on the Mac (`mac` in `desktop/main.ts`; their commands do nothing elsewhere, and a pop-up menu
   refuses); dictation, phone pairing and Tailscale are hidden in the page, which says the feature "isn't on Windows
   yet" (or Linux) where it would appear.
4. **loki's own title strip.** The window is frameless on Windows and Linux; `TitleStrip` in
   `app/src/shell/sidebar.tsx` draws ☰ (the Mac's menu groups) and minimise, maximise and close. Electron's
   single-instance lock keeps one loki per user; a development build keeps its own user-data folder for each
   checkout, so it never takes the installed app's lock. Linux runs under XWayland (`--ozone-platform=x11` unless
   `ELECTRON_OZONE_PLATFORM_HINT` is set), since an undecorated window on native Wayland still has open bugs.
5. **Finding a leftover daemon.** `desktop/procs.ts` reads the process list with `ps` on the Mac and Linux and with
   PowerShell's `Get-CimInstance Win32_Process` on Windows, and matches the daemon's command line (`--loki-daemon`
   and loki's token file). Its loki is the process `--parent-pid` names, when that one started first; for a daemon a
   Tauri loki started, which has no `--parent-pid`, a parent process named `loki`. A pid that fails the check is
   never killed.
6. **Finding Node and other programs.** loki runs its daemon on the machine's Node and downloads no Node of its own
   (plan 2026-11-25-1029, which replaced the runtime download of plan 2026-11-15-2319). Before every daemon start, and
   on Welcome's Check Again, `desktop/bun-search.ts` looks at `LOKI_BUN_BIN`, then PATH, then `~/.bun/bin` and the folders a GUI app
   does not see on its short PATH: Homebrew's prefixes, Volta, bun, npm's global bin, `~/.local/bin`, nvm and fnm (on
   Linux `/usr/local/bin`, `/usr/bin` and Linuxbrew in Homebrew's place), and on Windows scoop, `~/.bun/bin`, npm's global folder, the
   nodejs.org installer's folder, Volta, nvm-windows, fnm. It takes the newest Bun at or above
   `BUN_MIN` (1.5, `package.json`'s `engines`), preferring one with `bunx` beside it. A Bun under `~/.loki/runtime`
   never counts, and a miss is never kept, so a Bun installed while loki runs is found without a
   restart. The daemon inherits a PATH that starts with that Bun's folder, with the remaining CLI directories appended so agents, MCP servers, background tasks
   and Claude Code's `bunx` all resolve cleanly.
   With none new enough, `DaemonStatus` carries `needsBun` (with the newest Bun that was too old, if any) and
   Welcome shows its Bun step. **Install Bun** calls `install_bun` (`desktop/bun-install.ts`, one install at a
   time): main fetches GitHub Releases' `SHASUMS256.txt` for Bun, downloads the archive for this OS/arch, verifies SHA-256 on stream write and again before unpacking, and installs `bun` and `bunx` into `~/.bun/bin`.
   checks it again just before it opens it (`open -W` on the Mac, `msiexec /i` on Windows), and when the installer
   closes searches again and starts the daemon. `msiexec`'s 0 and 3010 are installed, 1602 cancelled, anything else a
   failure Welcome shows. On Linux the step shows nvm's install commands and points at nodejs.org instead. loki never
   updates or removes a Node it installed.
   Then git: on Windows, when git or Git Bash is missing, a release build fetches PortableGit, the version and
   SHA-256 `desktop/runtime.json` pins, into `~/.loki/runtime/git-<version>-win-x64/`, hashed as it arrives and
   renamed into place whole. On the Mac it checks `xcode-select -p` and that its folder holds `usr/bin/git` (never
   running `/usr/bin/git`, which raises the system's install dialog), on Linux `git` on PATH. The sequence (git, the
   tools, Node, then the lock) runs beside the window, which opens at once; `DaemonStatus` carries the download's
   progress (`preparing`), the missing tools (`toolsMissing`), the missing Node (`needsNode`) or another loki still
   serving (`otherLoki`), sent to the page as `loki:runtime` events, and Welcome shows them; `retry_daemon` runs the
   sequence again and `install_tools` runs `xcode-select --install`. The mod finds `tailscale` through
   `mod/programs.ts`, which tries each `PATHEXT` name on Windows.
7. **Home and folders.** `~` is `USERPROFILE` on Windows (what Node's `os.homedir()` reads), `HOME` elsewhere; the
   old-root link and the skill link fall back to a junction where Windows refuses a symlink.
8. **Builds.** CI runs on a PR: the `bun test` and Node suites, the mod bundle and the smoke test on macOS, Ubuntu and
   Windows; types, formatting, lint and the page build once, on Ubuntu (`ci.yml`). `pr-title.yml` checks the PR's
   title and `react-doctor.yml`, advisory, scans a PR that touches `app/`. A release builds with electron-builder
   (`electron-builder.yml`) the `.dmg`, signed ad hoc, the per-user NSIS `-setup.exe`, and the AppImage and `.deb` on
   one runner each ([releasing.md](releasing.md)). The packaged app switches off Electron's fuses that would let it run
   as plain Node (`RunAsNode`, `NODE_OPTIONS`, `--inspect`).
