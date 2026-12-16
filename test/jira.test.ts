import { describe, expect, test } from "vitest";
import type { AccountStatus } from "../core/frame-types.ts";
import { JiraClient, JiraError, jiraUploadTimeoutMs } from "../mod/jira.ts";
import type { JiraEvent, JiraEventPage, JiraSecret, JiraTicket } from "../mod/jira.ts";
import { JIRA_ADA, JIRA_BOB, JIRA_MEDIA_HOST, JIRA_ME, JIRA_THUMBNAIL_BYTES, fakeJira } from "./fixtures/jira.ts";

const T0 = Date.parse("2026-11-10T10:00:00.000Z");
const at = (iso: string) => new Date(iso);

function setup(secret: Partial<JiraSecret> = {}) {
  const clock = { t: T0 };
  const jira = fakeJira({ now: () => new Date(clock.t) });
  const statuses: AccountStatus[] = [];
  const c = new JiraClient({
    secret: () => Promise.resolve({ site: jira.host, email: jira.state.email, token: "fixture-jira-token", ...secret }),
    setStatus: (s) => statuses.push(s),
    fetch: jira.fetch,
    now: () => new Date(clock.t),
  });
  return { c, jira, statuses, clock };
}

async function refusal(call: Promise<unknown>): Promise<JiraError> {
  const err = await call.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(err instanceof JiraError)) throw new Error(`expected a JiraError, got ${String(err)}`);
  return err;
}

describe("who the token belongs to and where the site lives", () => {
  test("the profile is asked of the site's own API with the email and token as basic auth", async () => {
    const { c, jira } = setup();
    expect(await c.myself()).toEqual({ account_id: "acc-me", display_name: "Mina Example", email: "mina@example.com" });
    expect(jira.requests.map((r) => [r.method, r.url.href, r.authorization])).toEqual([
      ["GET", "https://acme.atlassian.net/rest/api/3/myself", `Basic ${Buffer.from("mina@example.com:fixture-jira-token").toString("base64")}`],
    ]);
  });

  test("a site on a custom domain names its API address and the address people browse, and is asked without the token", async () => {
    const { c, jira } = setup({ site: "jira.example.org" });
    jira.state.display_url = "https://jira.example.org";
    expect(await c.serverInfo()).toEqual({ base_url: "https://acme.atlassian.net", display_url: "https://jira.example.org" });
    expect(jira.requests.map((r) => [r.url.href, r.authorization])).toEqual([["https://jira.example.org/rest/api/3/serverInfo", ""]]);
  });
});

describe("the watched-ticket search", () => {
  test("sends the watcher clause with the relative minutes, oldest change first, asks for the fields the sync needs and follows the page token to the end", async () => {
    const { c, jira } = setup();
    const ids = [
      jira.addTicket({ key: "OPS-1", summary: "Rotate the keys", at: at("2026-11-10T09:40:00.000Z"), assignee: JIRA_ME }),
      jira.addTicket({ key: "OPS-2", summary: "Fix the pager", at: at("2026-11-10T09:50:00.250Z") }),
      jira.addTicket({ key: "OPS-3", summary: "Trim the logs", at: at("2026-11-10T09:55:00.000Z"), assignee: JIRA_ADA }),
    ];
    jira.addTicket({ key: "OPS-4", summary: "Changed too long ago", at: at("2026-11-10T09:00:00.000Z") });
    jira.addTicket({ key: "OPS-5", summary: "Not watched", at: at("2026-11-10T09:58:00.000Z"), watchers: [JIRA_ADA] });

    const tickets: JiraTicket[] = [];
    let token: string | null = null;
    do {
      const page = await c.searchWatched({ sinceMinutes: 25, pageToken: token, limit: 2 });
      tickets.push(...page.tickets);
      token = page.next_page_token;
    } while (token !== null);

    expect(tickets).toEqual([
      { id: ids[0], key: "OPS-1", summary: "Rotate the keys", updated: "2026-11-10T09:40:00.000Z", assignee_account_id: "acc-me" },
      { id: ids[1], key: "OPS-2", summary: "Fix the pager", updated: "2026-11-10T09:50:00.250Z", assignee_account_id: null },
      { id: ids[2], key: "OPS-3", summary: "Trim the logs", updated: "2026-11-10T09:55:00.000Z", assignee_account_id: "acc-ada" },
    ]);
    expect(jira.requests).toHaveLength(2);
    const q = jira.requests[0].url.searchParams;
    expect(q.get("jql")).toBe("watcher = currentUser() AND updated >= -25m ORDER BY updated ASC");
    expect(q.get("fields")?.split(",").sort()).toEqual(["assignee", "summary", "updated"]);
  });

  test("with no minutes it lists every watched ticket, most recently changed first, for the past fill", async () => {
    const { c, jira } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Old", at: at("2025-03-01T08:00:00.000Z") });
    jira.addTicket({ key: "OPS-2", summary: "New", at: at("2026-11-09T08:00:00.000Z") });
    const page = await c.searchWatched({ sinceMinutes: null });
    expect(page.tickets.map((t) => t.key)).toEqual(["OPS-2", "OPS-1"]);
    expect(page.next_page_token).toBeNull();
    expect(jira.requests[0]?.url.searchParams.get("jql")).toBe("watcher = currentUser() ORDER BY updated DESC");
  });

  test("uses the current search endpoint and never the retired one", async () => {
    const { c, jira } = setup();
    await c.searchWatched({ sinceMinutes: 10 });
    await c.searchWatched({ sinceMinutes: null });
    expect(jira.requests.map((r) => r.url.pathname)).toEqual(["/rest/api/3/search/jql", "/rest/api/3/search/jql"]);
  });
});

describe("a token Jira rejects", () => {
  test("a 401 sets sign_in_again once and throws", async () => {
    const { c, jira, statuses } = setup();
    jira.state.unauthorized = true;
    const err = await refusal(c.searchWatched({ sinceMinutes: 10 }));
    expect(err.code).toBe("rejected");
    expect(statuses).toEqual([{ disconnected: "sign_in_again" }]);
  });

  test("a token that is not the one the site accepts is rejected the same way", async () => {
    const { c, statuses } = setup({ token: "an-expired-token" });
    expect((await refusal(c.myself())).code).toBe("rejected");
    expect(statuses).toEqual([{ disconnected: "sign_in_again" }]);
  });

  test("a 200 answer carrying the failed-login header sets sign_in_again, although the body is empty", async () => {
    const { c, jira, statuses } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    jira.state.failed_login = true;
    expect((await refusal(c.comments("OPS-1"))).code).toBe("rejected");
    expect(statuses).toEqual([{ disconnected: "sign_in_again" }]);
  });

  test("a profile answer without an account id is a rejection", async () => {
    const { c, jira, statuses } = setup();
    jira.state.profile_without_id = true;
    expect((await refusal(c.myself())).code).toBe("rejected");
    expect(statuses).toEqual([{ disconnected: "sign_in_again" }]);
  });

  test("an account that keeps no token is a rejection, with nothing asked of Jira", async () => {
    const jira = fakeJira({ now: () => new Date(T0) });
    const statuses: AccountStatus[] = [];
    const c = new JiraClient({ secret: () => Promise.resolve(null), setStatus: (s) => statuses.push(s), fetch: jira.fetch });
    expect((await refusal(c.myself())).code).toBe("rejected");
    expect(statuses).toEqual([{ disconnected: "sign_in_again" }]);
    expect(jira.requests).toEqual([]);
  });
});

describe("a rate limit", () => {
  test("a 429 with a wait time holds every call until then without a request, and the account stays connected", async () => {
    const { c, jira, statuses, clock } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    jira.state.retry_after = 90;
    const first = await refusal(c.searchWatched({ sinceMinutes: 10 }));
    expect([first.code, first.retryAfterMs]).toEqual(["rate_limited", 90_000]);
    jira.state.retry_after = null;
    expect(jira.requests).toHaveLength(1);

    clock.t = T0 + 89_000;
    const held = await refusal(c.myself());
    expect([held.code, held.retryAfterMs]).toEqual(["rate_limited", 1_000]);
    expect((await refusal(c.comments("OPS-1"))).code).toBe("rate_limited");
    expect((await refusal(c.postComment("OPS-1", "hello"))).code).toBe("rate_limited");
    expect(jira.requests).toHaveLength(1);

    clock.t = T0 + 90_000;
    expect((await c.myself()).account_id).toBe("acc-me");
    expect(jira.requests).toHaveLength(2);
    expect(statuses).toEqual([]);
  });

  test("a 429 whose wait is missing, zero or not a number holds every call for 60 s", async () => {
    for (const retryAfter of [null, "0", "soon"]) {
      const { jira, statuses, clock } = setup();
      let limited = true;
      let asked = 0;
      const c = new JiraClient({
        secret: () => Promise.resolve({ site: jira.host, email: jira.state.email, token: "fixture-jira-token" }),
        setStatus: (s) => statuses.push(s),
        fetch: (input, init) => {
          asked += 1;
          if (!limited) return jira.fetch(input, init);
          limited = false;
          return Promise.resolve(new Response("{}", { status: 429, headers: retryAfter === null ? {} : { "retry-after": retryAfter } }));
        },
        now: () => new Date(clock.t),
      });
      const first = await refusal(c.myself());
      expect([retryAfter, first.code, first.retryAfterMs]).toEqual([retryAfter, "rate_limited", 60_000]);

      clock.t = T0 + 59_999;
      expect([retryAfter, (await refusal(c.myself())).retryAfterMs]).toEqual([retryAfter, 1]);
      expect(asked).toBe(1);

      clock.t = T0 + 60_000;
      expect((await c.myself()).account_id).toBe("acc-me");
      expect(asked).toBe(2);
      expect(statuses).toEqual([]);
    }
  });
});

describe("a ticket the person cannot see", () => {
  test("answers not found, which the client reports as a refusal of that ticket and not of the account", async () => {
    const { c, jira, statuses } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    jira.addTicket({ key: "SEC-9", summary: "Out of sight" });
    jira.hide("SEC-9");
    for (const call of [c.comments("SEC-9"), c.history("SEC-9"), c.postComment("SEC-9", "hello")]) {
      const err = await refusal(call);
      expect([err.code, err.status]).toEqual(["not_found", 404]);
    }
    expect(statuses).toEqual([]);
    expect((await c.comments("OPS-1")).events).toEqual([]);
  });
});

describe("a ticket's events", () => {
  test("a comment carries who wrote it, when in UTC, its document, and an id of its time, c and its padded number", async () => {
    const { c, jira } = setup();
    const id = jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    const body = { version: 1, type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "On it." }] }] };
    jira.comment("OPS-1", { at: "2026-11-10T14:35:27.259+0530", author: JIRA_ADA, body, id: "30417" });
    const expected: JiraEvent[] = [
      {
        id: "2026-11-10T09:05:27.259Z:c000000030417",
        kind: "comment",
        jira_id: "30417",
        created: "2026-11-10T09:05:27.259Z",
        author: { account_id: "acc-ada", display_name: "Ada Lovelace" },
        body,
      },
    ];
    expect((await c.comments("OPS-1")).events).toEqual(expected);
    expect((await c.comments(id)).events).toEqual(expected);
  });

  test("a comment's author carries their 48 px picture when Jira gives one, and only a web address (plan 091)", async () => {
    const { c, jira } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    const avatar = "https://avatar-management.example/ada/48";
    jira.comment("OPS-1", { at: at("2026-11-10T09:00:00.000Z"), author: { ...JIRA_ADA, avatar }, text: "On it.", id: "1" });
    jira.comment("OPS-1", { at: at("2026-11-10T09:01:00.000Z"), author: { ...JIRA_BOB, avatar: "javascript:alert(1)" }, text: "Me too.", id: "2" });
    const [ada, bob] = (await c.comments("OPS-1")).events;
    expect(ada.author).toEqual({ account_id: "acc-ada", display_name: "Ada Lovelace", avatar });
    expect(bob.author).toEqual({ account_id: "acc-bob", display_name: "Bob Stone" });
  });

  test("a history entry carries its changed fields by the values Jira shows, and an id with h", async () => {
    const { c, jira } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    jira.change("OPS-1", {
      at: at("2026-11-10T09:06:00.000Z"),
      author: JIRA_BOB,
      id: "50712",
      items: [
        { field: "status", from: "To Do", to: "In Progress" },
        { field: "assignee", from: null, to: "Bob Stone" },
      ],
    });
    expect((await c.history("OPS-1")).events).toEqual([
      {
        id: "2026-11-10T09:06:00.000Z:h000000050712",
        kind: "history",
        jira_id: "50712",
        created: "2026-11-10T09:06:00.000Z",
        author: { account_id: "acc-bob", display_name: "Bob Stone" },
        items: [
          { field: "status", from: "To Do", to: "In Progress" },
          { field: "assignee", from: null, to: "Bob Stone" },
        ],
      },
    ]);
  });

  test("ids sort by creation time across comments and history, with two in one millisecond and a +0530 time among them", async () => {
    const { c, jira } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    jira.change("OPS-1", { at: at("2026-11-10T09:00:00.000Z"), author: JIRA_ADA, id: "900", items: [{ field: "status", from: "To Do", to: "Done" }] });
    jira.comment("OPS-1", { at: at("2026-11-10T09:00:00.500Z"), author: JIRA_ADA, text: "same instant", id: "1000" });
    jira.change("OPS-1", { at: at("2026-11-10T09:00:00.500Z"), author: JIRA_BOB, id: "85", items: [{ field: "Rank", from: null, to: "Ranked higher" }] });
    jira.comment("OPS-1", { at: "2026-11-10T14:30:01.000+0530", author: JIRA_BOB, text: "from Pune", id: "99" });
    jira.comment("OPS-1", { at: at("2026-11-10T09:00:02.000Z"), author: JIRA_ADA, text: "last", id: "100000" });
    const events = [...(await c.comments("OPS-1")).events, ...(await c.history("OPS-1")).events];
    const sorted = events.map((e) => e.id).sort();
    expect(sorted.map((id) => events.find((e) => e.id === id)?.jira_id)).toEqual(["900", "1000", "85", "99", "100000"]);
    expect(new Set(sorted).size).toBe(5);
  });

  test("a history answer is read under either known list name", async () => {
    const { c, jira } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    jira.change("OPS-1", { at: at("2026-11-10T09:06:00.000Z"), author: JIRA_BOB, id: "50712", items: [{ field: "status", from: "To Do", to: "Done" }] });
    jira.state.history_list = "values";
    expect((await c.history("OPS-1")).events.map((e) => e.jira_id)).toEqual(["50712"]);
    jira.state.history_list = "histories";
    expect((await c.history("OPS-1")).events.map((e) => e.jira_id)).toEqual(["50712"]);
  });

  test.each(["comments", "history"] as const)("%s are read from the end in pages, each oldest first, until the start", async (kind) => {
    const { c, jira } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    for (let i = 1; i <= 7; i++) {
      const when = at(`2026-11-10T09:0${i}:00.000Z`);
      if (kind === "comments") jira.comment("OPS-1", { at: when, author: JIRA_ADA, text: `c${i}`, id: String(i) });
      else jira.change("OPS-1", { at: when, author: JIRA_ADA, id: String(i), items: [{ field: "status", from: "a", to: "b" }] });
    }
    const pages: string[][] = [];
    let before: number | null = null;
    do {
      const page: JiraEventPage = await c[kind]("OPS-1", { limit: 3, before });
      pages.push(page.events.map((e) => e.jira_id));
      before = page.earlier;
    } while (before !== null);
    expect(pages).toEqual([["5", "6", "7"], ["2", "3", "4"], ["1"]]);
  });

  test("a ticket with fewer events than a page is read whole in one request", async () => {
    const { c, jira } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    jira.comment("OPS-1", { at: at("2026-11-10T09:01:00.000Z"), author: JIRA_ADA, text: "one" });
    jira.comment("OPS-1", { at: at("2026-11-10T09:02:00.000Z"), author: JIRA_BOB, text: "two" });
    const page = await c.comments("OPS-1", { limit: 3 });
    expect([page.events.length, page.earlier]).toEqual([2, null]);
    expect(jira.requests).toHaveLength(1);
  });
});

describe("a ticket's fields for its card (plan 089)", () => {
  test("the issue read asks for the card's fields and the sprint field, found by name once per site", async () => {
    const { c, jira } = setup();
    jira.addTicket({
      key: "OPS-1",
      summary: "Rotate the keys",
      at: at("2026-11-10T08:00:00.000Z"),
      assignee: JIRA_ADA,
      reporter: JIRA_BOB,
      type: "Task",
      project: "Operations",
      status: "In Progress",
      priority: "High",
      labels: ["security", "q4"],
      sprints: [
        { name: "Sprint 11", state: "closed" },
        { name: "Sprint 12", state: "active" },
      ],
      description: "Rotate every key.\nThen tell the team.",
    });
    const issue = await c.issue("OPS-1");
    expect(issue).toEqual({
      id: expect.any(String) as string,
      key: "OPS-1",
      summary: "Rotate the keys",
      type: "Task",
      project: "Operations",
      status: "In Progress",
      assignee: "Ada Lovelace",
      reporter: "Bob Stone",
      priority: "High",
      sprint: "Sprint 12",
      labels: ["security", "q4"],
      description: expect.objectContaining({ type: "doc" }) as unknown,
      created: "2026-11-10T08:00:00.000Z",
    });
    await c.issue("OPS-1");
    expect(jira.requests.map((r) => r.url.pathname)).toEqual(["/rest/api/3/field", "/rest/api/3/issue/OPS-1", "/rest/api/3/issue/OPS-1"]);
    expect(jira.requests[1].url.searchParams.get("fields")?.split(",")).toEqual(
      expect.arrayContaining(["summary", "issuetype", "project", "status", "assignee", "reporter", "priority", "labels", "description", "customfield_10020"]),
    );
  });

  test("a site without a sprint field shows none, and asks for its fields only once", async () => {
    const { c, jira } = setup();
    jira.state.has_sprints = false;
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    const issue = await c.issue("OPS-1");
    expect(issue).toMatchObject({ sprint: null, status: null, assignee: null, labels: [], description: null });
    await c.issue("OPS-1");
    expect(jira.requests.filter((r) => r.url.pathname === "/rest/api/3/field")).toHaveLength(1);
    expect(jira.requests[1].url.searchParams.get("fields")).not.toMatch(/customfield/);
  });

  test("a failed look for the sprint field is asked again on the next read", async () => {
    const { c, jira } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    jira.state.unauthorized = true;
    await refusal(c.issue("OPS-1"));
    jira.state.unauthorized = false;
    expect((await c.issue("OPS-1")).key).toBe("OPS-1");
    expect(jira.requests.filter((r) => r.url.pathname === "/rest/api/3/field")).toHaveLength(2);
  });
});

describe("the person's comment", () => {
  test("posts paragraphs with line breaks to the ticket and returns the new comment's id", async () => {
    const { c, jira } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    const { id } = await c.postComment("OPS-1", "Looks good.\nShip it.\n\nThanks");
    expect(jira.posted).toEqual([
      {
        key: "OPS-1",
        id,
        body: {
          version: 1,
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Looks good." }, { type: "hardBreak" }, { type: "text", text: "Ship it." }] },
            { type: "paragraph", content: [{ type: "text", text: "Thanks" }] },
          ],
        },
      },
    ]);
    expect(id).toMatch(/^\d+$/);
    expect((await c.comments("OPS-1")).events.map((e) => [e.jira_id, e.author.account_id])).toEqual([[id, "acc-me"]]);
  });
});

describe("a ticket's files (plan 093)", () => {
  const SHOT = { id: "10001", filename: "shot.png", mime_type: "image/png", size: 48_000 };
  const REPORT = { id: "10002", filename: "report.pdf", mime_type: "application/pdf", size: 120_500 };
  const basic = `Basic ${Buffer.from("mina@example.com:fixture-jira-token").toString("base64")}`;

  test("the attachment list gives each file's id, name, type and size, read from the issue's attachment field", async () => {
    const { c, jira } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys", attachments: [SHOT, REPORT] });
    expect(await c.attachments("OPS-1")).toEqual([
      { id: "10001", filename: "shot.png", mime_type: "image/png", size: 48_000 },
      { id: "10002", filename: "report.pdf", mime_type: "application/pdf", size: 120_500 },
    ]);
    expect(jira.requests.map((r) => [r.url.pathname, r.url.searchParams.get("fields"), r.authorization])).toEqual([
      ["/rest/api/3/issue/OPS-1", "attachment", basic],
    ]);
  });

  test("a ticket without files gives an empty list", async () => {
    const { c, jira } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    expect(await c.attachments("OPS-1")).toEqual([]);
  });

  test("an entry without an id or a name is skipped", async () => {
    const { jira, statuses } = setup();
    const c = new JiraClient({
      secret: () => Promise.resolve({ site: jira.host, email: jira.state.email, token: "fixture-jira-token" }),
      setStatus: (s) => statuses.push(s),
      fetch: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              id: "1",
              key: "OPS-1",
              fields: {
                attachment: [null, "shot.png", { filename: "no-id.png" }, { id: "7" }, { id: "8", filename: "notes.txt", mimeType: "text/plain", size: 12 }],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
    });
    expect(await c.attachments("OPS-1")).toEqual([{ id: "8", filename: "notes.txt", mime_type: "text/plain", size: 12 }]);
  });

  test("a thumbnail is the picture's bytes and type, asked of the site with redirect=false, basic auth and no redirect followed", async () => {
    const { c, jira, statuses } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys", attachments: [SHOT] });
    expect(await c.thumbnail("10001")).toEqual({ data: JIRA_THUMBNAIL_BYTES, type: "image/png" });
    expect(jira.requests.map((r) => [r.method, r.url.href, r.authorization, r.redirect])).toEqual([
      ["GET", "https://acme.atlassian.net/rest/api/3/attachment/thumbnail/10001?redirect=false", basic, "manual"],
    ]);
    expect(statuses).toEqual([]);
  });

  test("a thumbnail answered with a redirect gives none, and nothing is asked of the redirect's host", async () => {
    const { c, jira, statuses } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys", attachments: [SHOT] });
    jira.state.thumbnail = "redirect";
    expect(await c.thumbnail("10001")).toBeNull();
    expect(jira.requests.map((r) => r.url.host)).toEqual(["acme.atlassian.net"]);
    expect(jira.requests.some((r) => r.url.host === JIRA_MEDIA_HOST)).toBe(false);
    expect(statuses).toEqual([]);
  });

  test("a refused thumbnail gives none and the account stays connected", async () => {
    const { c, jira, statuses } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys", attachments: [SHOT] });
    jira.state.thumbnail = "unauthorized";
    expect(await c.thumbnail("10001")).toBeNull();
    jira.state.thumbnail = "image";
    jira.state.unauthorized = true;
    expect(await c.thumbnail("10001")).toBeNull();
    expect(statuses).toEqual([]);
  });

  test("an answer that is not a picture, or is over 1 MB, gives none", async () => {
    const { c, jira, statuses } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys", attachments: [SHOT] });
    jira.state.thumbnail = "not_image";
    expect(await c.thumbnail("10001")).toBeNull();
    jira.state.thumbnail = "oversize";
    expect(await c.thumbnail("10001")).toBeNull();
    expect(statuses).toEqual([]);
  });

  test("while the site asks for a wait no thumbnail is asked, and a thumbnail's own 429 holds every call", async () => {
    const { c, jira, statuses, clock } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys", attachments: [SHOT] });
    jira.state.retry_after = 30;
    expect((await refusal(c.myself())).code).toBe("rate_limited");
    jira.state.retry_after = null;
    expect(await c.thumbnail("10001")).toBeNull();
    expect(jira.requests).toHaveLength(1);

    clock.t = T0 + 30_000;
    jira.state.retry_after = 30;
    expect(await c.thumbnail("10001")).toBeNull();
    jira.state.retry_after = null;
    expect((await refusal(c.myself())).code).toBe("rate_limited");
    expect(jira.requests).toHaveLength(2);
    expect(statuses).toEqual([]);
  });

  test("a thumbnail whose request fails gives none", async () => {
    const { jira, statuses } = setup();
    const c = new JiraClient({
      secret: () => Promise.resolve({ site: jira.host, email: jira.state.email, token: "fixture-jira-token" }),
      setStatus: (s) => statuses.push(s),
      fetch: () => Promise.reject(new TypeError("fetch failed")),
    });
    expect(await c.thumbnail("10001")).toBeNull();
    expect(statuses).toEqual([]);
  });
});

interface AttachRequest {
  url: URL;
  headers: Headers;
  form: FormData;
  signal: AbortSignal | null;
}

function attachSetup(answer?: (req: AttachRequest) => Promise<Response>) {
  const base = setup();
  const attaches: AttachRequest[] = [];
  const c = new JiraClient({
    secret: () => Promise.resolve({ site: base.jira.host, email: base.jira.state.email, token: "fixture-jira-token" }),
    setStatus: (s) => base.statuses.push(s),
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (!url.pathname.endsWith("/attachments")) return base.jira.fetch(input, init);
      await base.jira.fetch(input, init);
      if (!(init?.body instanceof FormData)) throw new Error("the attach request sent no multipart body");
      const req: AttachRequest = { url, headers: new Headers(init.headers), form: init.body, signal: init.signal ?? null };
      attaches.push(req);
      if (answer) return answer(req);
      const files = req.form
        .getAll("file")
        .map((f, i) => ({ id: String(20001 + i), filename: f instanceof File ? f.name : "", size: f instanceof File ? f.size : 0 }));
      return new Response(JSON.stringify(files), { status: 200, headers: { "content-type": "application/json" } });
    },
    now: () => new Date(base.clock.t),
  });
  return { ...base, c, attaches };
}

const bytes = (text: string) => new TextEncoder().encode(text);

describe("files attached to a ticket", () => {
  test("two files go in one multipart request with the no-check header and the file field, and both names come back", async () => {
    const { c, jira, attaches } = attachSetup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    const names = await c.attachFiles("OPS-1", [
      { name: "shot.png", data: bytes("png bytes") },
      { name: "report.pdf", data: bytes("pdf bytes") },
    ]);
    expect(names).toEqual(["shot.png", "report.pdf"]);
    expect(attaches).toHaveLength(1);
    const [req] = attaches;
    expect(req.url.href).toBe("https://acme.atlassian.net/rest/api/3/issue/OPS-1/attachments");
    expect(req.headers.get("x-atlassian-token")).toBe("no-check");
    expect(req.headers.get("authorization")).toBe(`Basic ${Buffer.from("mina@example.com:fixture-jira-token").toString("base64")}`);
    // Outside (Node): fetch gives a multipart body its own content type, with the boundary in it.
    expect(req.headers.get("content-type")).toBeNull();
    const sent = await Promise.all(req.form.getAll("file").map(async (f) => (f instanceof File ? [f.name, await f.text()] : [])));
    expect(sent).toEqual([
      ["shot.png", "png bytes"],
      ["report.pdf", "pdf bytes"],
    ]);
    expect(jira.writes().map((r) => [r.method, r.url.pathname])).toEqual([["POST", "/rest/api/3/issue/OPS-1/attachments"]]);
  });

  test("an answer without file names gives back the names sent", async () => {
    const { c, jira } = attachSetup(() => Promise.resolve(new Response("[{}]", { status: 200 })));
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    expect(await c.attachFiles("OPS-1", [{ name: "shot.png", data: bytes("png") }])).toEqual(["shot.png"]);
  });

  test("a large upload is given longer than other requests: at least 120 s at 17 MB", () => {
    expect(jiraUploadTimeoutMs(0)).toBe(20_000);
    expect(jiraUploadTimeoutMs(17 * 1024 * 1024)).toBeGreaterThanOrEqual(120_000);
  });

  test("a failed attach reports Jira's error, asked once", async () => {
    const { c, jira, attaches } = attachSetup(() =>
      Promise.resolve(new Response(JSON.stringify({ errorMessages: ["The file is too large."] }), { status: 413 })),
    );
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    const err = await refusal(c.attachFiles("OPS-1", [{ name: "big.zip", data: bytes("zip") }]));
    expect([err.message, err.code, err.status]).toEqual(["The file is too large.", "http_413", 413]);
    expect(attaches).toHaveLength(1);
  });

  test("an attach that times out says the files may be on the ticket, asked once", async () => {
    const { c, jira, attaches } = attachSetup(() => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError")));
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    const err = await refusal(c.attachFiles("OPS-1", [{ name: "shot.png", data: bytes("png") }]));
    expect(err.message).toMatch(/the files may be on the ticket: check before sending again/);
    expect(err.code).toBe("timeout");
    expect(attaches).toHaveLength(1);
  });
});

describe("the user searches (plan 2026-11-14-1530, U2)", () => {
  test("each scope asks its own GET: the site, who can see a ticket, who can browse a project, who can be assigned", async () => {
    const { c, jira } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    await c.searchUsers({ kind: "site" }, { query: "ada" });
    await c.searchUsers({ kind: "ticket", ticket: "OPS-1" }, { query: "ada" });
    await c.searchUsers({ kind: "project", project: "OPS" }, { query: "ada" });
    await c.searchUsers({ kind: "assignee", ticket: "OPS-1" }, { query: "ada" });
    await c.searchUsers({ kind: "assignee", project: "OPS" }, { account_id: "acc-ada" });
    expect(jira.requests.map((r) => [r.method, r.url.pathname, Object.fromEntries(r.url.searchParams)])).toEqual([
      ["GET", "/rest/api/3/user/search", { query: "ada", maxResults: "50" }],
      ["GET", "/rest/api/3/user/viewissue/search", { issueKey: "OPS-1", query: "ada", maxResults: "50" }],
      ["GET", "/rest/api/3/user/permission/search", { permissions: "BROWSE_PROJECTS", projectKey: "OPS", query: "ada", maxResults: "50" }],
      ["GET", "/rest/api/3/user/assignable/search", { issueKey: "OPS-1", query: "ada", maxResults: "50" }],
      ["GET", "/rest/api/3/user/assignable/search", { project: "OPS", accountId: "acc-ada", maxResults: "50" }],
    ]);
  });

  test("people come back with their id, name and shared address; apps and deactivated people are left out", async () => {
    const { c, jira } = setup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys" });
    jira.addUser({ account_id: "acc-vr", display_name: "Vivek Rao", email: "vivek.rao@acme.com" });
    jira.addUser({ account_id: "acc-bot", display_name: "Vivek Bot", app: true });
    jira.addUser({ account_id: "acc-old", display_name: "Vivek Old", inactive: true });
    jira.addUser({ account_id: "acc-vs", display_name: "Vivek Shah", blind: ["OPS-1"] });
    expect(await c.searchUsers({ kind: "site" }, { query: "vivek" })).toEqual([
      { account_id: "acc-vr", display_name: "Vivek Rao", email: "vivek.rao@acme.com" },
      { account_id: "acc-vs", display_name: "Vivek Shah", email: null },
    ]);
    expect((await c.searchUsers({ kind: "ticket", ticket: "OPS-1" }, { query: "vivek" })).map((u) => u.account_id)).toEqual(["acc-vr"]);
  });
});

const WRITES = /post|send|add|attach(?!ment)|create|update|edit|delete|remove|assign|transition|watch(?!ed)|set|put|move|mark/i;

const PRIVATE = ["now", "sprintField", "call", "request", "page", "rejected", "rateLimited", "hold"];

describe("the only things the client writes are the person's comment, its files and a new ticket", () => {
  test("postComment, attachFiles and createIssue are the only client methods whose names suggest writing", () => {
    const names = Object.getOwnPropertyNames(JiraClient.prototype).filter((n) => n !== "constructor");
    expect(names).toContain("postComment");
    expect(names.filter((n) => WRITES.test(n)).sort()).toEqual(["attachFiles", "createIssue", "postComment"]);
  });

  test("every other call is a GET, and the attach and the comment are the only requests that are not", async () => {
    const { c, jira } = attachSetup();
    jira.addTicket({ key: "OPS-1", summary: "Rotate the keys", attachments: [{ id: "10001", filename: "shot.png", mime_type: "image/png", size: 10 }] });
    await c.myself();
    await c.serverInfo();
    await c.searchWatched({ sinceMinutes: 10 });
    await c.comments("OPS-1");
    await c.history("OPS-1");
    await c.ticket("OPS-1");
    await c.issue("OPS-1");
    await c.ticketFacts("OPS-1");
    await c.attachments("OPS-1");
    await c.downloadAttachment("10001");
    await c.thumbnail("10001");
    await c.searchUsers({ kind: "site" }, { query: "ada" });
    await c.searchUsers({ kind: "ticket", ticket: "OPS-1" }, { query: "ada" });
    await c.searchUsers({ kind: "project", project: "OPS" }, { query: "ada" });
    await c.searchUsers({ kind: "assignee", ticket: "OPS-1" }, { account_id: "acc-ada" });
    await c.projects();
    await c.priorities();
    await c.formFields("OPS", "10001");
    expect(jira.writes()).toEqual([]);
    await c.attachFiles("OPS-1", [{ name: "notes.txt", data: bytes("notes") }]);
    await c.postComment("OPS-1", "hello");
    await c.createIssue({ project: "OPS", type_id: "10001", title: "Rotate the keys", description: "" });
    expect(jira.writes().map((r) => [r.method, r.url.pathname])).toEqual([
      ["POST", "/rest/api/3/issue/OPS-1/attachments"],
      ["POST", "/rest/api/3/issue/OPS-1/comment"],
      ["POST", "/rest/api/3/issue"],
    ]);
    const called = Object.getOwnPropertyNames(JiraClient.prototype).filter((n) => !["constructor", "postComment", "attachFiles", "createIssue"].includes(n));
    expect(
      called.filter(
        (n) =>
          ![
            "myself",
            "serverInfo",
            "searchWatched",
            "comments",
            "history",
            "ticket",
            "issue",
            "ticketFacts",
            "attachments",
            "downloadAttachment",
            "thumbnail",
            "searchUsers",
            "search",
            "projects",
            "priorities",
            "formFields",
          ].includes(n) && !PRIVATE.includes(n),
      ),
    ).toEqual([]);
  });
});

describe("new tickets (plan 2026-11-14-1530, U10)", () => {
  test("the projects the person can create in, with their types, are read page by page", async () => {
    const { c } = attachSetup();
    expect((await c.projects()).map((p) => [p.key, p.name, p.types.map((t) => t.name)])).toEqual([
      ["OPS", "Operations", ["Task", "Bug", "Sub-task"]],
      ["SUP", "Support", ["Request"]],
    ]);
    expect(await c.priorities()).toEqual([
      { id: "2", name: "High" },
      { id: "3", name: "Medium" },
    ]);
  });

  test("every page of a type's create form is read, and its required fields without a default are named", async () => {
    const { c } = attachSetup();
    const fields = await c.formFields("SUP", "10101");
    expect(fields.filter((f) => f.required && !f.has_default).map((f) => f.name)).toEqual(["Project", "Issue Type", "Summary", "Team"]);
  });

  test("a ticket is created with its fields and the mentions in its description; a refusal names the missing field", async () => {
    const { c, jira } = attachSetup();
    expect(
      await c.createIssue({
        project: "OPS",
        type_id: "10002",
        title: "Login times out",
        description: "@Ada Lovelace can you look",
        mentions: [{ display: "Ada Lovelace", id: "acc-ada" }],
        assignee: "acc-ada",
        priority_id: "2",
        labels: ["auth"],
        parent: "OPS-1",
      }),
    ).toEqual({ id: expect.any(String) as string, key: "OPS-100" });
    expect(jira.created[0]?.fields).toMatchObject({
      project: { key: "OPS" },
      issuetype: { id: "10002" },
      summary: "Login times out",
      assignee: { accountId: "acc-ada" },
      priority: { id: "2" },
      labels: ["auth"],
      parent: { key: "OPS-1" },
    });
    expect(JSON.stringify(jira.created[0]?.fields.description)).toContain('{"type":"mention","attrs":{"id":"acc-ada","text":"@Ada Lovelace"}}');
    const refused = await c.createIssue({ project: "SUP", type_id: "10101", title: "Help", description: "" }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(JiraError);
    expect((refused as JiraError).fields).toEqual({ customfield_10500: "Team is required." });
  });
});
