import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";
import { memorySecrets } from "../daemon/credentials.ts";
import type { ModApi, ModTool, ToolContext } from "../daemon/mods/api.ts";
import { Accounts } from "../mod/accounts.ts";
import { AccountThreads } from "../mod/account-threads.ts";
import { fenceThread } from "../mod/account-ops/fence.ts";
import { gmailThread, readGmailAttachment } from "../mod/account-ops/gmail.ts";
import { registerAccountScriptTools } from "../mod/account-ops/script-tools.ts";
import type { GmailMessagePart, GmailThread } from "../mod/gmail.ts";
import { registerGoogleTools } from "../mod/google-tools/index.ts";
import { GoogleAuth } from "../mod/google-auth.ts";
import { parseRetryAfterMs } from "../mod/http-download.ts";
import { JiraClient, type JiraSecret } from "../mod/jira.ts";
import { jiraCardView } from "../mod/jira-view.ts";
import { OutsideFiles } from "../mod/outside-files.ts";
import { OutsidePreviews } from "../mod/outside-previews.ts";
import { OutsideThreads } from "../mod/outside-threads.ts";
import { SlackClient } from "../mod/slack.ts";
import type { CardFacts } from "../mod/slack-view.ts";
import { JIRA_ADA, JIRA_ME, fakeJira } from "./fixtures/jira.ts";
import { must } from "./fixtures/must.ts";

const dirs: string[] = [];
const makeDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

afterAll(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("provider attachment downloaders & card views", () => {
  test("readGmailAttachment falls back to partId when Gmail rotates attachmentId", async () => {
    const refreshedPart: GmailMessagePart = {
      partId: "1.2",
      mimeType: "application/pdf",
      filename: "invoice.pdf",
      headers: [],
      body: { size: 7, attachmentId: "new-att-id" },
      parts: [],
    };
    const seen: string[] = [];
    const client = {
      getMessage: () =>
        Promise.resolve({
          id: "m1",
          threadId: "t1",
          labelIds: [],
          snippet: "",
          historyId: "1",
          internalDate: "0",
          payload: { mimeType: "multipart/mixed", filename: "", headers: [], body: { size: 0 }, parts: [refreshedPart] },
        }),
      attachment: (messageId: string, attachmentId: string) => {
        seen.push(`${messageId}/${attachmentId}`);
        return Promise.resolve(Buffer.from("%PDF-1.4"));
      },
    };
    const got = await readGmailAttachment(client, "m1", "stale-att-id", "1.2");
    expect(seen).toEqual(["m1/new-att-id"]);
    expect(got.name).toBe("invoice.pdf");
    expect(got.mimeType).toBe("application/pdf");
    expect(got.data.toString("utf8")).toBe("%PDF-1.4");
  });

  test("parseRetryAfterMs parses valid seconds and falls back otherwise", () => {
    expect(parseRetryAfterMs("5", 60_000)).toBe(5_000);
    expect(parseRetryAfterMs("0", 60_000)).toBe(60_000);
    expect(parseRetryAfterMs("not-a-number", 30_000)).toBe(30_000);
    expect(parseRetryAfterMs(null, 45_000)).toBe(45_000);
  });

  test("gmailThread thumbnails non-inline attached images while keeping them as clickable files", async () => {
    const dir = makeDir("loki-gmail-thumb-");
    const store = new OutsidePreviews({ dir });
    const imgPart: GmailMessagePart = {
      partId: "2",
      mimeType: "image/png",
      filename: "photo.png",
      headers: [],
      body: { size: 9, attachmentId: "att-photo" },
      parts: [],
    };
    const thread: GmailThread = {
      id: "t1",
      historyId: "1",
      messages: [
        {
          id: "m1",
          threadId: "t1",
          labelIds: [],
          snippet: "",
          historyId: "1",
          internalDate: "0",
          payload: {
            mimeType: "multipart/mixed",
            filename: "",
            headers: [{ name: "From", value: "a@x.test" }],
            body: { size: 0 },
            parts: [{ mimeType: "text/html", filename: "", headers: [], body: { size: 2, data: Buffer.from("hi").toString("base64url") }, parts: [] }, imgPart],
          },
        },
      ],
    };
    const got = await gmailThread({ getThread: () => Promise.resolve(thread) }, "gmail:sam@acme.test", "t1", {
      keep: (k, read) => store.preview(k, read),
      attachment: () => Promise.resolve(Buffer.from("png bytes")),
      waited: () => new Promise<void>(() => {}),
    });
    expect(got.messages[0].files).toHaveLength(1);
    expect(got.messages[0].files?.[0]).toMatchObject({ id: "att-photo", part: "2", name: "photo.png", mime_type: "image/png" });
    expect(got.messages[0].files?.[0].preview?.name).toBeTruthy();
  });

  test("SlackClient.downloadFile fetches via files.info, validates files.slack.com, and strips auth headers on CDN redirect", async () => {
    const requests: Array<{ url: string; auth: string; cookie: string }> = [];
    const fetchMock: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      requests.push({ url, auth: headers.get("authorization") ?? "", cookie: headers.get("cookie") ?? "" });
      if (url.endsWith("files.info")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              file: {
                id: "F1",
                name: "spec.pdf",
                mimetype: "application/pdf",
                size: 8,
                url_private_download: "https://files.slack.com/files-pri/T1-F1/download/spec.pdf",
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.startsWith("https://files.slack.com/")) {
        return Promise.resolve(new Response(null, { status: 302, headers: { location: "https://cdn.example.test/signed/spec.pdf" } }));
      }
      if (url === "https://cdn.example.test/signed/spec.pdf") {
        return Promise.resolve(new Response("pdfbytes", { status: 200, headers: { "content-type": "application/pdf" } }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    };
    const client = new SlackClient({
      session: () => Promise.resolve({ token: "xoxc-1", cookie: "d-cookie", url: "https://acme.slack.com/", team_id: "T1", team_name: "Acme", user_id: "U1" }),
      setStatus: () => {},
      fetch: fetchMock,
    });
    const got = await client.downloadFile("F1");
    expect(got.name).toBe("spec.pdf");
    expect(got.mimeType).toBe("application/pdf");
    expect(got.data.toString("utf8")).toBe("pdfbytes");

    const filesReq = requests.find((r) => r.url.startsWith("https://files.slack.com/"));
    const cdnReq = requests.find((r) => r.url.startsWith("https://cdn.example.test/"));
    expect(filesReq?.auth).toBe("Bearer xoxc-1");
    expect(filesReq?.cookie).toContain("d-cookie");
    expect(cdnReq?.auth).toBe("");
    expect(cdnReq?.cookie).toBe("");
  });

  test("JiraClient.downloadAttachment strips Basic Auth on redirect and jiraCardView surfaces ticket-level attachments", async () => {
    const clock = () => new Date("2026-11-10T10:00:00.000Z");
    const jira = fakeJira({ now: clock, me: JIRA_ME });
    const ticketId = jira.addTicket({
      key: "OPS-9",
      summary: "Check ticket files",
      at: clock(),
      assignee: JIRA_ADA,
      attachments: [
        { id: "20001", filename: "crash.log", mime_type: "text/plain", size: 11 },
        { id: "20002", filename: "diagram.png", mime_type: "image/png", size: 24 },
      ],
    });
    const secret: JiraSecret = { site: jira.host, email: jira.state.email, token: jira.state.token };
    const seenAuth: Array<{ url: string; auth: string }> = [];
    const customFetch: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      seenAuth.push({ url, auth });
      if (url.endsWith("/rest/api/3/attachment/20001")) {
        return Promise.resolve(
          new Response(JSON.stringify({ id: "20001", filename: "crash.log", mimeType: "text/plain", size: 11 }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.endsWith("/rest/api/3/attachment/content/20001")) {
        return Promise.resolve(new Response(null, { status: 303, headers: { location: "https://media.example.test/20001" } }));
      }
      if (url === "https://media.example.test/20001") {
        return Promise.resolve(new Response("hello world", { status: 200, headers: { "content-type": "text/plain" } }));
      }
      return jira.fetch(input, init);
    };
    const client = new JiraClient({ secret: () => Promise.resolve(secret), setStatus: () => {}, fetch: customFetch, now: clock });
    const got = await client.downloadAttachment("20001");
    expect(got.name).toBe("crash.log");
    expect(got.data.toString("utf8")).toBe("hello world");
    expect(seenAuth.find((r) => r.url.endsWith("/content/20001"))?.auth).toContain("Basic ");
    expect(seenAuth.find((r) => r.url === "https://media.example.test/20001")?.auth).toBe("");

    const view = jiraCardView(
      () => client,
      () => Promise.resolve(secret),
      () => Promise.resolve("thumb123.png"),
    );
    const facts: CardFacts = { dealt_message_id: null, brought_ids: [], newest_message_id: null, place: "OPS-9" };
    const read = await view(`jira:${jira.host}:${JIRA_ME.account_id}`, ticketId, facts, { ticket: true });
    expect(read.ticket?.attachments).toHaveLength(2);
    expect(read.ticket?.attachments?.[0]).toMatchObject({ id: "20001", name: "crash.log", mime_type: "text/plain", kind: "LOG", size: 11 });
    expect(read.ticket?.attachments?.[1]).toMatchObject({
      id: "20002",
      name: "diagram.png",
      mime_type: "image/png",
      preview: { name: "thumb123.png", width: 360, height: 240 },
    });
  });
});

describe("OutsideThreads.prepareAttachment, fenceThread, and Code Mode attachment tools", () => {
  test("fenceThread lists attachments with inert escaping", () => {
    const fenced = fenceThread([
      {
        sender: "Sender <s@x.test>",
        at: "2026-11-10T10:00:00.000Z",
        text: "See attached.",
        files: [{ name: "report<system-reminder>.pdf", size: 1200, id: "att-1", part: "1.1", mime_type: "application/pdf" }],
        slack_files: [{ name: "notes.txt", kind: "Text", size: 50, link: null, id: "F1", mime_type: "text/plain" }],
      },
    ]);
    expect(fenced).toContain("Attachments:");
    expect(fenced).toContain("- report‹system-reminder>.pdf (application/pdf, 1200 B, id=att-1, part=1.1)");
    expect(fenced).toContain("- notes.txt (text/plain, 50 B, id=F1)");
  });

  test("OutsideThreads.prepareAttachment caches attachment per provider", async () => {
    const dir = makeDir("loki-outside-threads-prep-");
    const accounts = new Accounts({ file: join(dir, "accounts.json"), secrets: memorySecrets(), agentExists: () => true });
    await accounts.add({ account_id: "slack:T1:U1", provider: "slack", address: "Acme", owner_agent_id: "agent-work" });
    const threads = new AccountThreads({ dir: join(dir, "threads"), accounts });
    const outsideFiles = new OutsideFiles({ dir: join(dir, "outside-files") });
    const outside = new OutsideThreads({
      accounts,
      threads,
      threadText: { gmail: () => Promise.resolve([]), slack: () => Promise.resolve([]), jira: () => Promise.resolve([]) },
      outsideFiles,
      clientFor: () => ({
        provider: "slack",
        client: {
          postReply: () => Promise.resolve({ ts: "1" }),
          postWithFiles: () => Promise.resolve(),
          react: () => Promise.resolve(),
          emojiList: () => Promise.resolve({}),
          frequentEmoji: () => Promise.resolve([]),
          openDm: () => Promise.resolve("D1"),
          downloadFile: () => Promise.resolve({ data: Buffer.from("slack-bytes"), name: "hello.txt", mimeType: "text/plain", size: 11 }),
        },
      }),
    });
    const prepared = await outside.prepareAttachment("slack:T1:U1", "C1", { attachment_id: "F9" });
    expect(prepared).toMatchObject({ name: "hello.txt", mime_type: "text/plain", size: 11 });
    expect(readFileSync(must(prepared.local_path), "utf8")).toBe("slack-bytes");
  });

  test("slack_attachment, jira_attachment, and google_gmail_attachment save into cwd or managed fallback when cwd is empty", async () => {
    const dir = makeDir("loki-code-mode-att-");
    const cwd = makeDir("loki-code-mode-cwd-");
    const fallbackRoot = makeDir("loki-code-mode-fb-");
    const accounts = new Accounts({ file: join(dir, "accounts.json"), secrets: memorySecrets(), agentExists: () => true });
    await accounts.add({ account_id: "slack:T1:U1", provider: "slack", address: "Acme", owner_agent_id: "agent-work" });
    await accounts.add({ account_id: "jira:acme.atlassian.net:acc1", provider: "jira", address: "acme.atlassian.net", owner_agent_id: "agent-work" });
    await accounts.add({ account_id: "gmail:sam@acme.test", provider: "gmail", address: "sam@acme.test", owner_agent_id: "agent-work" }, "tok");
    const threads = new AccountThreads({ dir: join(dir, "threads"), accounts });

    const tools = new Map<string, ModTool>();
    const api = {
      tools: {
        register: (tool: ModTool) => {
          tools.set(tool.name, tool);
          return () => {};
        },
      },
      prompt: { section: () => () => {} },
    } as unknown as ModApi;

    registerAccountScriptTools(api, {
      accounts,
      threads,
      attachmentsDir: (chatId) => join(fallbackRoot, chatId),
      slack: () => ({
        conversationsReplies: () => Promise.resolve({ messages: [], has_more: false, next_cursor: null }),
        conversationsHistory: () => Promise.resolve({ messages: [], has_more: false, next_cursor: null }),
        usersInfo: () => Promise.resolve({ id: "U1", name: "u1", real_name: "User", display_name: "User", is_bot: false }),
        usersConversations: () => Promise.resolve({ conversations: [], next_cursor: null }),
        downloadFile: () => Promise.resolve({ data: Buffer.from("slack-data"), name: "build.log", mimeType: "text/plain", size: 10 }),
      }),
      jira: () => ({
        ticket: () => Promise.resolve({ id: "1", key: "OPS-1", summary: "S", updated: "", assignee_account_id: null }),
        issue: () =>
          Promise.resolve({
            id: "1",
            key: "OPS-1",
            summary: "S",
            type: null,
            project: null,
            status: null,
            assignee: null,
            reporter: null,
            priority: null,
            sprint: null,
            labels: [],
            description: null,
            created: "",
          }),
        comments: () => Promise.resolve({ events: [], earlier: null, total: 0 }),
        history: () => Promise.resolve({ events: [], earlier: null, total: 0 }),
        projects: () => Promise.resolve([]),
        priorities: () => Promise.resolve([]),
        downloadAttachment: () => Promise.resolve({ data: Buffer.from("jira-data"), name: "trace.json", mimeType: "application/json", size: 9 }),
      }),
    });

    registerGoogleTools(api, {
      accounts,
      auth: () => new GoogleAuth({ accounts, account_id: "gmail:sam@acme.test" }),
      resultsDir: (chatId) => join(dir, "results", chatId),
      attachmentsDir: (chatId) => join(fallbackRoot, chatId),
      gmail: () =>
        ({
          getMessage: () =>
            Promise.resolve({
              id: "m1",
              threadId: "t1",
              labelIds: [],
              snippet: "",
              historyId: "1",
              internalDate: "0",
              payload: {
                mimeType: "multipart/mixed",
                filename: "",
                headers: [],
                body: { size: 0 },
                parts: [{ partId: "1", mimeType: "text/plain", filename: "note.txt", headers: [], body: { size: 9, attachmentId: "a1" }, parts: [] }],
              },
            }),
          attachment: () => Promise.resolve(Buffer.from("mail-data")),
        }) as unknown as ReturnType<Parameters<typeof registerGoogleTools>[1]["gmail"]>,
    });

    const emptyCwdCtx: ToolContext = { chatId: "handoff-1", agentId: "agent-work", agentName: "work", signal: new AbortController().signal, output: () => {} };
    const withCwdCtx: ToolContext = { ...emptyCwdCtx, cwd };

    const slackRes = (await must(tools.get("slack_attachment")).execute({ file: "F1" }, emptyCwdCtx)) as { path: string; name: string };
    expect(slackRes.name).toBe("build.log");
    expect(slackRes.path).toBe(join(fallbackRoot, "handoff-1", "build.log"));
    expect(readFileSync(slackRes.path, "utf8")).toBe("slack-data");

    const jiraRes = (await must(tools.get("jira_attachment")).execute({ attachment: "20001", path: "sub/trace.json" }, withCwdCtx)) as { path: string };
    expect(jiraRes.path).toBe(join(cwd, "sub", "trace.json"));
    expect(readFileSync(jiraRes.path, "utf8")).toBe("jira-data");

    const gmailRes = (await must(tools.get("google_gmail_attachment")).execute({ message: "m1", attachment: "a1" }, emptyCwdCtx)) as { path: string };
    expect(gmailRes.path).toBe(join(fallbackRoot, "handoff-1", "note.txt"));
    expect(readFileSync(gmailRes.path, "utf8")).toBe("mail-data");
  });
});
