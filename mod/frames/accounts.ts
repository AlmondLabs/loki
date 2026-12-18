import type { OutsideChange } from "../../core/frame-types.ts";
import type { MacAccountView } from "../../core/frames.ts";
import type { AccountThreads } from "../account-threads.ts";
import { accountIdOf, accountView, type Accounts } from "../accounts.ts";
import { JiraClient, JiraError, type JiraSecret } from "../jira.ts";
import type { Handoff } from "../handoff.ts";
import type { FlowLedger } from "../flow-ledger.ts";
import type { OutsideThreads } from "../outside-threads.ts";
import type { GoogleSignIn } from "../google-signin.ts";
import type { SlackSessions } from "../slack-session.ts";
import { SlackClient } from "../slack.ts";
import { guard, reply, trying, type FrameHandlers } from "./context.ts";

export interface AccountConnectDeps {
  agentExists: (agentId: string) => boolean;
  googleSignIn: Pick<GoogleSignIn, "start">;
  slackSessions: Pick<SlackSessions, "available" | "workspaces" | "get">;
  slackFetch?: typeof fetch;
  jiraFetch?: typeof fetch;
}

export type ThreadWrites = Pick<AccountThreads, "archive" | "markRead" | "markUnread" | "addLabels" | "restore" | "labels">;

export interface AccountsDeps {
  accounts?: Pick<Accounts, "list" | "get" | "add" | "setSecret" | "setStatus" | "moveOwner" | "disconnect">;
  threads?: ThreadWrites;
  handoff?: Pick<Handoff, "propose" | "handOff">;
  outside?: Pick<OutsideThreads, "read" | "reply" | "compose" | "unsend" | "resend" | "discardUnsent" | "react" | "searchEmoji" | "searchPeople"> &
    Partial<Pick<OutsideThreads, "prepareAttachment">>;
  ledger?: Pick<FlowLedger, "record">;
  connect?: AccountConnectDeps;
  otherMacs?: () => MacAccountView[];
}

const NO_OWNER = "an account needs an owner: pick the agent it belongs to";
const NO_THREADS = "Flow accounts are not available in this mod";

/** Where every Jira Cloud site's API lives: a name under atlassian.net, with no port of its own. */
const JIRA_CLOUD_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.atlassian\.net$/;

function hostOf(address: string): string | null {
  const typed = address.trim();
  if (!typed) return null;
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`).host || null;
  } catch {
    return null;
  }
}

export function accountFrames(deps: AccountsDeps): FrameHandlers {
  const need = () => {
    if (!deps.accounts) throw new Error(NO_THREADS);
    return deps.accounts;
  };
  const listed = () => reply({ accounts: need().list().map(accountView) });
  const changed = (accountId: string, threadId: string, write: (threads: ThreadWrites) => Promise<OutsideChange | null>) =>
    guard(deps.threads, NO_THREADS, async (threads) => ({ account_id: accountId, thread_id: threadId, change: await write(threads) }));
  const withOutside = <R>(whyOff: string, work: (outside: NonNullable<AccountsDeps["outside"]>) => Promise<R> | R) => guard(deps.outside, whyOff, work);
  const connectFor = <R>(provider: string, ownerAgentId: string, work: (connect: AccountConnectDeps) => R | Promise<R>) =>
    guard(deps.connect, `connecting ${provider} is not available in this mod`, (c) => {
      if (!c.agentExists(ownerAgentId)) throw new Error(NO_OWNER);
      return work(c);
    });
  return {
    account_list: () => reply({ accounts: need().list().map(accountView), other_macs: deps.otherMacs?.() ?? [] }),
    peer_accounts_get: listed,
    account_connect_gmail: ({ owner_agent_id: ownerAgentId, own_app: ownApp, account_id: accountId }) =>
      connectFor("Gmail", ownerAgentId, (c) => {
        if (accountId && need().get(accountId)?.provider !== "gmail") throw new Error("that Google account is not connected on this Mac");
        return {
          url: c.googleSignIn.start({
            owner_agent_id: ownerAgentId,
            ...(ownApp ? { own_app: ownApp } : {}),
            ...(accountId ? { account_id: accountId } : {}),
          }),
        };
      }),
    account_connect_slack: ({ owner_agent_id: ownerAgentId, team_id: teamId }) =>
      connectFor("Slack", ownerAgentId, async (c) => {
        const available = c.slackSessions.available();
        if (!available.supported) throw new Error(available.reason);
        if (!teamId) return { workspaces: await c.slackSessions.workspaces(), account: null };
        const client = new SlackClient({
          session: (fresh) => c.slackSessions.get(teamId, fresh),
          setStatus: () => {},
          ...(c.slackFetch ? { fetch: c.slackFetch } : {}),
        });
        const me = await client.authTest();
        const accounts = need();
        const accountId = accountIdOf({ provider: "slack", team_id: me.team_id, user_id: me.user_id });
        const existing = accounts.get(accountId);
        const account =
          existing && existing.status !== "connected"
            ? accounts.setStatus(accountId, "connected")
            : await accounts.add({ account_id: accountId, provider: "slack", address: me.team || teamId, owner_agent_id: ownerAgentId });
        return { workspaces: [], account: accountView(account) };
      }),
    account_connect_jira: ({ owner_agent_id: ownerAgentId, site, email, token, account_id: reconnecting }) =>
      connectFor("Jira", ownerAgentId, async (c) => {
        const typed = hostOf(site);
        if (!typed) throw new Error("that is not a site address: enter it as in acme.atlassian.net");
        const asking = (secret: JiraSecret) =>
          new JiraClient({ secret: () => Promise.resolve(secret), setStatus: () => {}, ...(c.jiraFetch ? { fetch: c.jiraFetch } : {}) });
        const accounts = need();
        const info = await asking({ site: typed, email: "", token: "" })
          .serverInfo()
          .catch(() => null);
        const host = info ? hostOf(info.base_url) : null;
        // Outside (Jira): Jira Cloud's API lives under atlassian.net even for a site with its own domain, so an answer naming any other
        // host is not a Cloud site, and the token must not go there.
        if (!info || !host || !JIRA_CLOUD_HOST.test(host)) throw new Error(`${typed} did not answer as a Jira Cloud site: check the site address`);
        const linkHost = hostOf(info.display_url);
        const secret: JiraSecret = { site: host, email, token, ...(linkHost && linkHost !== host ? { link_host: linkHost } : {}) };
        let me: Awaited<ReturnType<JiraClient["myself"]>>;
        try {
          me = await asking(secret).myself();
        } catch (err) {
          if (err instanceof JiraError && err.code === "rejected") throw new Error("Jira did not accept that email and API token");
          throw err;
        }
        const accountId = accountIdOf({ provider: "jira", host, account_id: me.account_id });
        if (reconnecting && reconnecting !== accountId)
          throw new Error("that site and API token belong to another Jira account than the one being reconnected: nothing was changed");
        const existing = accounts.get(accountId);
        if (existing && existing.status !== "connected") {
          await accounts.setSecret(accountId, JSON.stringify(secret));
          accounts.setStatus(accountId, "connected");
        } else await accounts.add({ account_id: accountId, provider: "jira", address: host, owner_agent_id: ownerAgentId }, JSON.stringify(secret));
        return { accounts: accounts.list().map(accountView) };
      }),
    account_move: ({ account_id: accountId, owner_agent_id: ownerAgentId }) =>
      trying(() => {
        need().moveOwner(accountId, ownerAgentId);
        return { accounts: need().list().map(accountView) };
      }),
    account_thread_archive: ({ account_id: accountId, thread_id: threadId }) => changed(accountId, threadId, (threads) => threads.archive(accountId, threadId)),
    account_thread_mark_read: ({ account_id: accountId, thread_id: threadId }) =>
      changed(accountId, threadId, (threads) => threads.markRead(accountId, threadId)),
    account_thread_mark_unread: ({ account_id: accountId, thread_id: threadId }) =>
      changed(accountId, threadId, (threads) => threads.markUnread(accountId, threadId)),
    account_thread_label: ({ account_id: accountId, thread_id: threadId, labels }) =>
      changed(accountId, threadId, (threads) => threads.addLabels(accountId, threadId, labels)),
    account_thread_restore: ({ account_id: accountId, thread_id: threadId, change }) =>
      changed(accountId, threadId, async (threads) => {
        await threads.restore(accountId, threadId, change);
        return null;
      }),
    account_labels_list: ({ account_id: accountId }) =>
      guard(deps.threads, NO_THREADS, async (threads) => ({ account_id: accountId, labels: await threads.labels(accountId) })),
    account_thread_read: ({ account_id: accountId, thread_id: threadId, view, thread_ts: threadTs, direction, from, shown_from: shownFrom, ticket }) =>
      withOutside("reading threads is not available in this mod", async (outside) => {
        const ask = {
          ...(view ? { view } : {}),
          ...(threadTs ? { thread_ts: threadTs } : {}),
          ...(direction ? { direction } : {}),
          ...(from ? { from } : {}),
          ...(shownFrom ? { shown_from: shownFrom } : {}),
          ...(ticket ? { ticket } : {}),
        };
        const read = await outside.read(accountId, threadId, ask);
        return {
          account_id: accountId,
          thread_id: threadId,
          messages: read.messages,
          ...(read.window ? { window: read.window } : {}),
          ...(read.link ? { link: read.link } : {}),
          ...(read.ticket ? { ticket: read.ticket } : {}),
        };
      }),
    account_attachment_prepare: ({ account_id: accountId, thread_id: threadId, attachment_id: attachmentId, message_id: messageId, part, name }, ctx) =>
      withOutside("reading attachments is not available in this mod", async (outside) => {
        if (!outside.prepareAttachment) throw new Error("reading attachments is not available in this mod");
        const prepared = await outside.prepareAttachment(accountId, threadId, {
          attachment_id: attachmentId,
          message_id: messageId,
          part,
          name,
        });
        const remote = Boolean(ctx.client.deviceId || ctx.client.peerId);
        const file = remote ? { key: prepared.key, name: prepared.name, mime_type: prepared.mime_type, size: prepared.size } : prepared;
        return { account_id: accountId, thread_id: threadId, file };
      }),
    account_thread_reply: ({ account_id: accountId, thread_id: threadId, text, then, mail, outbox_id: outboxId, thread_ts: threadTs, mentions }) =>
      withOutside("replying is not available in this mod", async (outside) => ({
        account_id: accountId,
        thread_id: threadId,
        ...(await outside.reply(accountId, threadId, text, then, mail, outboxId, threadTs, mentions)),
      })),
    account_thread_compose: ({ account_id: accountId, thread_id: threadId }) =>
      withOutside("replying is not available in this mod", async (outside) => ({
        account_id: accountId,
        thread_id: threadId,
        ...(await outside.compose(accountId, threadId)),
      })),
    account_thread_react: ({ account_id: accountId, thread_id: threadId, message_id: messageId, name, on }) =>
      withOutside("reacting is not available in this mod", async (outside) => {
        await outside.react(accountId, threadId, messageId, name, on);
        return { account_id: accountId, thread_id: threadId, message_id: messageId, name, on };
      }),
    account_emoji_search: ({ account_id: accountId, query }) =>
      withOutside("reacting is not available in this mod", async (outside) => ({ account_id: accountId, emoji: await outside.searchEmoji(accountId, query) })),
    account_people_search: ({ account_id: accountId, query }) =>
      withOutside("mentioning is not available in this mod", async (outside) => ({
        account_id: accountId,
        people: await outside.searchPeople(accountId, query),
      })),
    account_thread_unsend: ({ account_id: accountId, outbox_id: outboxId }) =>
      withOutside("replying is not available in this mod", (outside) => ({
        account_id: accountId,
        outbox_id: outboxId,
        undone: outside.unsend(accountId, outboxId),
      })),
    account_thread_resend: ({ account_id: accountId, thread_id: threadId, outbox_id: outboxId }) =>
      withOutside("replying is not available in this mod", async (outside) => ({
        account_id: accountId,
        thread_id: threadId,
        ...(await outside.resend(accountId, outboxId)),
      })),
    account_thread_discard: ({ account_id: accountId, outbox_id: outboxId }) =>
      withOutside("replying is not available in this mod", (outside) => ({
        account_id: accountId,
        outbox_id: outboxId,
        discarded: outside.discardUnsent(accountId, outboxId),
      })),
    account_thread_move: ({
      account_id: accountId,
      thread_id: threadId,
      action,
      via,
      dwell_ms: dwellMs,
      return_at: returnAt,
      labels,
      picked,
      after_reply: afterReply,
    }) => {
      const move = { action, via, dwell_ms: dwellMs, return_at: returnAt, labels, picked, after_reply: afterReply };
      const kept = deps.ledger?.record(accountId, threadId, move) ?? null;
      return reply({ account_id: accountId, thread_id: threadId, kept: kept !== null });
    },
    account_thread_handoff_propose: ({ account_id: accountId, thread_id: threadId }) =>
      guard(deps.handoff, "handing off is not available in this mod", (handoff) => handoff.propose(accountId, threadId)),
    account_thread_handoff: ({ account_id: accountId, thread_id: threadId, conversation_id: conversationId }) =>
      guard(deps.handoff, "handing off is not available in this mod", async (handoff) => ({
        account_id: accountId,
        thread_id: threadId,
        ...(await handoff.handOff(accountId, threadId, { conversation_id: conversationId })),
      })),
    account_disconnect: ({ account_id: accountId }) =>
      trying(async () => {
        if (!(await need().disconnect(accountId))) throw new Error("that account is not connected on this Mac");
        return { accounts: need().list().map(accountView) };
      }),
  };
}
