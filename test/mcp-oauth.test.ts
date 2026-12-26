import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, MemoryStorage } from "@earendil-works/pi-durable";
import { AgentStore } from "../daemon/kernel/index.ts";
import { McpTools } from "../daemon/mcp/index.ts";
import { EXPIRY_MARGIN_MS, OauthStore, oauthKey } from "../daemon/mcp/oauth.ts";
import { oauthCallbackRoute, oauthPage, startServer } from "../mod/server.ts";
import { answer, TOOLS } from "./fixtures/fake-mcp.mjs";
import { must } from "./fixtures/must.ts";

const ctx = BACKGROUND_CONTEXT;

const until = async (check: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
};

interface OauthServerOptions {
  rotateRefresh?: boolean;
  expiresIn?: number;
  customResourceMetadata?: boolean;
  useSessions?: boolean;
}

async function oauthServer(opts: OauthServerOptions = {}) {
  const codes = new Map<string, { challenge: string; redirect: string }>();
  const issued = new Set<string>();
  const activeRefreshes = new Set<string>();
  const spentRefreshes = new Set<string>();
  const activeSessions = new Set<string>();
  let sessionCount = 0;
  let nextRefreshFailure: { status: number; body: Record<string, string> } | null = null;
  const seen = { registrations: 0, tokenRequests: 0, refreshes: 0, mcpWithToken: 0, mcp401s: 0, mcp404s: 0, initializes: 0, bearers: [] as string[] };
  let base = "";
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", base);
    const body = await new Promise<string>((r) => {
      let b = "";
      req.on("data", (c: Buffer) => (b += c.toString()));
      req.on("end", () => r(b));
    });
    const json = (status: number, value: unknown, headers: Record<string, string> = {}) =>
      res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(value));
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      if (opts.customResourceMetadata) return res.writeHead(404).end();
      return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
    }
    if (opts.customResourceMetadata && url.pathname === "/custom-prm") {
      return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
    }
    if (url.pathname === "/.well-known/oauth-authorization-server")
      return json(200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      });
    if (url.pathname === "/register" && req.method === "POST") {
      seen.registrations++;
      return json(201, { ...(JSON.parse(body) as Record<string, unknown>), client_id: "loki-test-client" });
    }
    if (url.pathname === "/authorize") {
      const code = `code-${codes.size + 1}`;
      codes.set(code, { challenge: url.searchParams.get("code_challenge") ?? "", redirect: url.searchParams.get("redirect_uri") ?? "" });
      const back = new URL(must(url.searchParams.get("redirect_uri"), "a redirect_uri"));
      back.searchParams.set("code", code);
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      return res.writeHead(302, { location: back.href }).end();
    }
    if (url.pathname === "/token" && req.method === "POST") {
      seen.tokenRequests++;
      const p = new URLSearchParams(body);
      const grantType = p.get("grant_type");
      if (grantType === "refresh_token") {
        seen.refreshes++;
        if (nextRefreshFailure) {
          const failure = nextRefreshFailure;
          nextRefreshFailure = null;
          return json(failure.status, failure.body);
        }
        const refresh = p.get("refresh_token") ?? "";
        if (opts.rotateRefresh && spentRefreshes.has(refresh)) {
          issued.clear();
          activeRefreshes.clear();
          return json(400, { error: "invalid_grant", error_description: "refresh token reused" });
        }
        if (!activeRefreshes.has(refresh)) return json(400, { error: "invalid_grant" });
        if (opts.rotateRefresh) {
          activeRefreshes.delete(refresh);
          spentRefreshes.add(refresh);
        }
        const token = `token-${issued.size + seen.refreshes + 1}`;
        const nextRefresh = opts.rotateRefresh ? `refresh-${seen.tokenRequests + 1}` : refresh;
        issued.add(token);
        activeRefreshes.add(nextRefresh);
        return json(200, { access_token: token, token_type: "Bearer", expires_in: opts.expiresIn ?? 3600, refresh_token: nextRefresh });
      }
      const pending = codes.get(p.get("code") ?? "");
      const verified =
        createHash("sha256")
          .update(p.get("code_verifier") ?? "")
          .digest("base64url") === pending?.challenge && p.get("redirect_uri") === pending.redirect;
      if (!verified) return json(400, { error: "invalid_grant" });
      codes.delete(p.get("code") ?? "");
      const token = `token-${issued.size + 1}`;
      const refresh = `refresh-${issued.size + 1}`;
      issued.add(token);
      activeRefreshes.add(refresh);
      return json(200, { access_token: token, token_type: "Bearer", expires_in: opts.expiresIn ?? 3600, refresh_token: refresh });
    }
    if (url.pathname === "/mcp") {
      const bearer = req.headers.authorization?.replace(/^Bearer /, "");
      if (bearer) seen.bearers.push(bearer);
      if (!bearer || !issued.has(bearer)) {
        seen.mcp401s++;
        const prm = opts.customResourceMetadata ? `${base}/custom-prm` : `${base}/.well-known/oauth-protected-resource/mcp`;
        return res.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${prm}"` }).end();
      }
      if (req.method === "DELETE") return res.writeHead(200).end();
      if (req.method !== "POST") return res.writeHead(405).end();
      const msg = JSON.parse(body) as Record<string, unknown>;
      if (msg.method === "initialize") seen.initializes++;
      if (opts.useSessions) {
        if (msg.method === "initialize") {
          const sid = `session-${++sessionCount}`;
          activeSessions.add(sid);
          seen.mcpWithToken++;
          const reply = answer(msg);
          return reply ? json(200, reply, { "mcp-session-id": sid }) : res.writeHead(202, { "mcp-session-id": sid }).end();
        }
        const sidHeader = req.headers["mcp-session-id"];
        const sid = typeof sidHeader === "string" ? sidHeader : "";
        if (!activeSessions.has(sid)) {
          seen.mcp404s++;
          return res.writeHead(404).end("session expired");
        }
      }
      seen.mcpWithToken++;
      const reply = answer(msg);
      return reply ? json(200, reply) : res.writeHead(202).end();
    }
    res.writeHead(404).end();
  };
  const server: Server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    base,
    seen,
    issued,
    expireAccessTokens: () => issued.clear(),
    dropSessions: () => activeSessions.clear(),
    failNextRefresh: (status: number, body: Record<string, string>) => {
      nextRefreshFailure = { status, body };
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

function memoryKeychain(initial: Array<[string, string]> = []) {
  const store = new Map<string, string>(initial);
  const secrets = {
    get: (a: string) => Promise.resolve(store.get(a) ?? null),
    set: (a: string, v: string) => {
      store.set(a, v);
      return Promise.resolve();
    },
    delete: (a: string) => {
      store.delete(a);
      return Promise.resolve();
    },
  };
  return { store, secrets };
}

async function signInServer(mcp: McpTools, name = "issues") {
  await until(() => mcp.view().servers.find((s) => s.name === name)?.sign_in?.url != null);
  const url = must(mcp.view().servers.find((s) => s.name === name)?.sign_in?.url, "the sign-in page");
  const back = new URL(must((await fetch(new URL(url), { redirect: "manual" })).headers.get("location"), "a redirect"));
  const result = await mcp.finishAuth(Object.fromEntries(back.searchParams));
  expect(result).toMatchObject({ ok: true, server: name });
  await until(() => mcp.view().servers.find((s) => s.name === name)?.state === "connected");
}

describe("signing in to a remote MCP server (OAuth)", () => {
  test("it waits for a sign-in, the browser's return connects it, and signing out asks again", async () => {
    const fake = await oauthServer();
    const dir = mkdtempSync(join(tmpdir(), "loki-mcp-oauth-"));
    const { store: keychain, secrets } = memoryKeychain();
    const mcp = new McpTools({
      registry: createRegistry(),
      configPath: join(dir, "mcp.json"),
      lokiDir: dir,
      redirect: "http://127.0.0.1:41414/mcp/oauth/callback",
      secrets,
    });
    try {
      mcp.setServer("issues", { url: `${fake.base}/mcp`, headers: {} });
      await until(() => mcp.view().servers[0]?.sign_in?.url != null);
      const waiting = mcp.view().servers[0];
      expect(waiting).toMatchObject({ state: "signin", sign_in: { signed_in: false } });
      expect(fake.seen.registrations).toBe(1);
      expect(mcp.unavailableNote()).toContain("issues (needs sign-in");
      expect(mcp.scriptNamespaces()).toEqual([expect.objectContaining({ name: "mcp_issues", prefix: "mcp__issues__" })]);
      const page = new URL(must(waiting.sign_in?.url, "the sign-in page"));
      expect(page.origin + page.pathname).toBe(`${fake.base}/authorize`);
      expect(page.searchParams.get("code_challenge_method")).toBe("S256");
      expect(page.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:41414/mcp/oauth/callback");

      const back = new URL(must((await fetch(page, { redirect: "manual" })).headers.get("location"), "a redirect"));
      const params = Object.fromEntries(back.searchParams);
      expect(await mcp.finishAuth({ state: "not-ours", code: "x" })).toMatchObject({ ok: false, server: null });
      const done = await mcp.finishAuth(params);
      expect(done).toEqual({ ok: true, server: "issues", message: "Signed in to issues. You can close this tab and go back to loki." });
      await until(() => mcp.view().servers[0]?.state === "connected");
      expect(mcp.view().servers[0]).toMatchObject({ state: "connected", sign_in: { url: null, signed_in: true } });
      expect(mcp.view().servers[0].tools).toHaveLength(TOOLS.length);
      expect((await mcp.servers.call("mcp__issues__list_issues", { repo: "loki" })).content).toEqual([{ type: "text", text: 'list_issues {"repo":"loki"}' }]);
      expect(fake.seen.mcpWithToken).toBeGreaterThan(0);
      const tokens = `mcp-oauth.${oauthKey("issues", `${fake.base}/mcp`)}.tokens`;
      expect(JSON.parse(must(keychain.get(tokens), "the stored tokens"))).toMatchObject({ access_token: "token-1" });
      expect(await mcp.finishAuth(params)).toMatchObject({ ok: false, server: null });

      const client = `mcp-oauth.${oauthKey("issues", `${fake.base}/mcp`)}.client`;
      expect(keychain.has(client)).toBe(true);
      await mcp.signOut("issues");
      expect(keychain.has(tokens)).toBe(false);
      await until(() => mcp.view().servers[0]?.state === "signin" && mcp.view().servers[0]?.sign_in?.url != null);
      expect(fake.seen.registrations).toBe(2);
      expect(keychain.has(client)).toBe(true);

      mcp.setServer("issues", null);
      await until(() => ![...keychain.keys()].some((k) => k.startsWith("mcp-oauth.issues.")));
      expect([...keychain.keys()].filter((k) => k.startsWith("mcp-oauth.issues."))).toEqual([]);
    } finally {
      await mcp.close();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a server given a new address under its name is not sent the tokens the old address issued", async () => {
    const first = await oauthServer();
    const second = await oauthServer();
    const dir = mkdtempSync(join(tmpdir(), "loki-mcp-oauth-"));
    const { secrets } = memoryKeychain();
    const mcp = new McpTools({
      registry: createRegistry(),
      configPath: join(dir, "mcp.json"),
      lokiDir: dir,
      redirect: "http://127.0.0.1:41414/mcp/oauth/callback",
      secrets,
    });
    try {
      mcp.setServer("issues", { url: `${first.base}/mcp`, headers: {} });
      await signInServer(mcp);
      mcp.setServer("issues", { url: `${second.base}/mcp`, headers: {} });
      await until(() => mcp.view().servers[0]?.state === "signin" && mcp.view().servers[0]?.sign_in?.url != null);
      expect(second.seen.bearers).not.toContain("token-1");
      expect(mcp.view().servers[0].sign_in?.signed_in).toBe(false);
    } finally {
      await mcp.close();
      await first.close();
      await second.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a registration kept from a sign-in that never finished is not reused: the next sign-in registers again", async () => {
    const fake = await oauthServer();
    const dir = mkdtempSync(join(tmpdir(), "loki-mcp-oauth-"));
    const redirect = "http://127.0.0.1:41414/mcp/oauth/callback";
    const { secrets } = memoryKeychain([
      [`mcp-oauth.${oauthKey("issues", `${fake.base}/mcp`)}.client`, JSON.stringify({ client_id: "forgotten", redirect_uris: [redirect] })],
    ]);
    const mcp = new McpTools({
      registry: createRegistry(),
      configPath: join(dir, "mcp.json"),
      lokiDir: dir,
      redirect,
      secrets,
    });
    try {
      mcp.setServer("issues", { url: `${fake.base}/mcp`, headers: {} });
      await until(() => mcp.view().servers[0]?.sign_in?.url != null);
      const page = new URL(must(mcp.view().servers[0].sign_in?.url, "the sign-in page"));
      expect(fake.seen.registrations).toBe(1);
      expect(page.searchParams.get("client_id")).toBe("loki-test-client");
      const back = new URL(must((await fetch(page, { redirect: "manual" })).headers.get("location"), "a redirect"));
      expect(await mcp.finishAuth(Object.fromEntries(back.searchParams))).toMatchObject({ ok: true });
      await until(() => mcp.view().servers[0]?.state === "connected");
      expect(fake.seen.registrations).toBe(1);
    } finally {
      await mcp.close();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a server with its own Authorization header never signs in; an error from the server's page is said plainly", async () => {
    const fake = await oauthServer();
    const dir = mkdtempSync(join(tmpdir(), "loki-mcp-oauth-"));
    const mcp = new McpTools({
      registry: createRegistry(),
      configPath: join(dir, "mcp.json"),
      lokiDir: dir,
      redirect: "http://127.0.0.1:41414/mcp/oauth/callback",
    });
    try {
      mcp.setServer("token", { url: `${fake.base}/mcp`, headers: { Authorization: "Bearer wrong" } });
      await until(() => mcp.view().servers[0]?.state === "down");
      expect(mcp.view().servers[0]).toMatchObject({ state: "down", sign_in: null });
      mcp.setServer("token", null);
      mcp.setServer("issues", { url: `${fake.base}/mcp`, headers: {} });
      await until(() => mcp.view().servers[0]?.sign_in?.url != null);
      const state = must(new URL(must(mcp.view().servers[0].sign_in?.url, "the sign-in page")).searchParams.get("state"), "a state");
      expect(await mcp.finishAuth({ state, error: "access_denied", error_description: "You said no" })).toEqual({
        ok: false,
        server: "issues",
        message: "issues did not sign in: You said no",
      });
    } finally {
      await mcp.close();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the callback route answers GET with a page (its message escaped), refuses other methods, and leaves other paths alone", async () => {
    const calls: Array<Record<string, string>> = [];
    const srv = await startServer({
      port: 0,
      token: "t",
      routes: [oauthCallbackRoute("/mcp/oauth/callback", (p) => (calls.push(p), Promise.resolve({ ok: p.code === "good", message: `<b>${p.code}</b>` })))],
    });
    try {
      const base = `http://127.0.0.1:${srv.port}`;
      const ok = await fetch(`${base}/mcp/oauth/callback?code=good&state=s`);
      expect(ok.status).toBe(200);
      expect(ok.headers.get("cache-control")).toBe("no-store");
      const html = await ok.text();
      expect(html).toContain("Signed in");
      expect(html).toContain("&lt;b&gt;good&lt;/b&gt;");
      expect((await fetch(`${base}/mcp/oauth/callback?code=bad`)).status).toBe(400);
      expect((await fetch(`${base}/mcp/oauth/callback`, { method: "POST" })).status).toBe(405);
      expect((await fetch(`${base}/elsewhere`)).status).toBe(404);
      expect(calls).toEqual([{ code: "good", state: "s" }, { code: "bad" }]);
      expect(oauthPage(false, "x")).toContain("Not signed in");
    } finally {
      await srv.close();
    }
  });

  test("concurrent 401 responses serialize token refresh so single-use rotating refresh tokens are never double-spent", async () => {
    const fake = await oauthServer({ rotateRefresh: true });
    const dir = mkdtempSync(join(tmpdir(), "loki-mcp-oauth-"));
    const { store: keychain, secrets } = memoryKeychain();
    const mcp = new McpTools({
      registry: createRegistry(),
      configPath: join(dir, "mcp.json"),
      lokiDir: dir,
      redirect: "http://127.0.0.1:41414/mcp/oauth/callback",
      secrets,
    });
    try {
      mcp.setServer("issues", { url: `${fake.base}/mcp`, headers: {} });
      await signInServer(mcp);
      fake.expireAccessTokens();

      const results = await Promise.all([1, 2, 3].map((i) => mcp.servers.call("mcp__issues__list_issues", { repo: `r-${i}` })));
      expect(results.map((r) => r.content[0])).toEqual([
        { type: "text", text: 'list_issues {"repo":"r-1"}' },
        { type: "text", text: 'list_issues {"repo":"r-2"}' },
        { type: "text", text: 'list_issues {"repo":"r-3"}' },
      ]);
      expect(fake.seen.refreshes).toBe(1);
      const tokens = JSON.parse(must(keychain.get(`mcp-oauth.${oauthKey("issues", `${fake.base}/mcp`)}.tokens`), "the rotated tokens")) as {
        access_token: string;
        refresh_token: string;
      };
      expect(tokens.refresh_token).not.toBe("refresh-1");
      expect(mcp.view().servers[0]).toMatchObject({ state: "connected", sign_in: { signed_in: true } });
    } finally {
      await mcp.close();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an access token nearing expiry is refreshed proactively before the next request without hitting 401", async () => {
    let now = 1_000_000;
    const fake = await oauthServer({ rotateRefresh: true, expiresIn: 120 });
    const dir = mkdtempSync(join(tmpdir(), "loki-mcp-oauth-"));
    const { secrets } = memoryKeychain();
    const mcp = new McpTools({
      registry: createRegistry(),
      configPath: join(dir, "mcp.json"),
      lokiDir: dir,
      redirect: "http://127.0.0.1:41414/mcp/oauth/callback",
      secrets,
      now: () => now,
    });
    try {
      mcp.setServer("issues", { url: `${fake.base}/mcp`, headers: {} });
      await signInServer(mcp);
      const mcp401sBefore = fake.seen.mcp401s;
      now += 120_000 - EXPIRY_MARGIN_MS + 1000;
      const res = await mcp.servers.call("mcp__issues__list_issues", { repo: "proactive" });
      expect(res.content).toEqual([{ type: "text", text: 'list_issues {"repo":"proactive"}' }]);
      expect(fake.seen.refreshes).toBe(1);
      expect(fake.seen.mcp401s).toBe(mcp401sBefore);
    } finally {
      await mcp.close();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a transient 500 during token refresh keeps tokens, marks the server down, and recovers on retry without signing out", async () => {
    const fake = await oauthServer({ rotateRefresh: true });
    const dir = mkdtempSync(join(tmpdir(), "loki-mcp-oauth-"));
    const { store: keychain, secrets } = memoryKeychain();
    const mcp = new McpTools({
      registry: createRegistry(),
      configPath: join(dir, "mcp.json"),
      lokiDir: dir,
      redirect: "http://127.0.0.1:41414/mcp/oauth/callback",
      secrets,
    });
    try {
      mcp.setServer("issues", { url: `${fake.base}/mcp`, headers: {} });
      await signInServer(mcp);
      fake.expireAccessTokens();
      fake.failNextRefresh(500, { error: "server_error", error_description: "upstream busy" });

      mcp.restart("issues");
      await until(() => mcp.view().servers[0]?.state === "down");
      const tokenKey = `mcp-oauth.${oauthKey("issues", `${fake.base}/mcp`)}.tokens`;
      expect(keychain.has(tokenKey)).toBe(true);
      expect(mcp.view().servers[0].sign_in?.signed_in).toBe(true);

      await until(() => mcp.view().servers[0]?.state === "connected", 4000);
      expect(fake.seen.refreshes).toBe(2);
      expect((await mcp.servers.call("mcp__issues__list_issues", { repo: "recovered" })).content).toEqual([
        { type: "text", text: 'list_issues {"repo":"recovered"}' },
      ]);
    } finally {
      await mcp.close();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a permanent invalid_grant during a tool call clears tokens and moves the server to signin with its sign-in URL", async () => {
    const fake = await oauthServer();
    const dir = mkdtempSync(join(tmpdir(), "loki-mcp-oauth-"));
    const { store: keychain, secrets } = memoryKeychain();
    const mcp = new McpTools({
      registry: createRegistry(),
      configPath: join(dir, "mcp.json"),
      lokiDir: dir,
      redirect: "http://127.0.0.1:41414/mcp/oauth/callback",
      secrets,
    });
    try {
      mcp.setServer("issues", { url: `${fake.base}/mcp`, headers: {} });
      await signInServer(mcp);
      fake.expireAccessTokens();
      fake.failNextRefresh(400, { error: "invalid_grant", error_description: "revoked" });

      await expect(mcp.servers.call("mcp__issues__list_issues", { repo: "loki" })).rejects.toThrow();
      await until(() => mcp.view().servers[0]?.state === "signin" && mcp.view().servers[0]?.sign_in?.url != null);
      const tokenKey = `mcp-oauth.${oauthKey("issues", `${fake.base}/mcp`)}.tokens`;
      expect(keychain.has(tokenKey)).toBe(false);
      expect(mcp.view().servers[0]).toMatchObject({ state: "signin", sign_in: { signed_in: false } });
    } finally {
      await mcp.close();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an expired remote session (HTTP 404 on mcp-session-id) reconnects and retries the tool call transparently", async () => {
    const fake = await oauthServer({ useSessions: true });
    const dir = mkdtempSync(join(tmpdir(), "loki-mcp-oauth-"));
    const { secrets } = memoryKeychain();
    const mcp = new McpTools({
      registry: createRegistry(),
      configPath: join(dir, "mcp.json"),
      lokiDir: dir,
      redirect: "http://127.0.0.1:41414/mcp/oauth/callback",
      secrets,
    });
    try {
      mcp.setServer("issues", { url: `${fake.base}/mcp`, headers: {} });
      await signInServer(mcp);
      fake.dropSessions();

      const res = await mcp.servers.call("mcp__issues__list_issues", { repo: "reconnected" });
      expect(res.content).toEqual([{ type: "text", text: 'list_issues {"repo":"reconnected"}' }]);
      expect(fake.seen.mcp404s).toBe(1);
      expect(fake.seen.initializes).toBe(2);
      expect(mcp.view().servers[0]?.state).toBe("connected");
    } finally {
      await mcp.close();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("non-default resource_metadata discovery survives across the redirect via discoveryState", async () => {
    const fake = await oauthServer({ customResourceMetadata: true });
    const dir = mkdtempSync(join(tmpdir(), "loki-mcp-oauth-"));
    const { secrets } = memoryKeychain();
    const mcp = new McpTools({
      registry: createRegistry(),
      configPath: join(dir, "mcp.json"),
      lokiDir: dir,
      redirect: "http://127.0.0.1:41414/mcp/oauth/callback",
      secrets,
    });
    try {
      mcp.setServer("issues", { url: `${fake.base}/mcp`, headers: {} });
      await signInServer(mcp);
      expect((await mcp.servers.call("mcp__issues__list_issues", { repo: "prm" })).content).toEqual([{ type: "text", text: 'list_issues {"repo":"prm"}' }]);
    } finally {
      await mcp.close();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an earlier sign-in tab still completes after a restart generates a new sign-in URL", async () => {
    const fake = await oauthServer();
    const dir = mkdtempSync(join(tmpdir(), "loki-mcp-oauth-"));
    const { secrets } = memoryKeychain();
    const mcp = new McpTools({
      registry: createRegistry(),
      configPath: join(dir, "mcp.json"),
      lokiDir: dir,
      redirect: "http://127.0.0.1:41414/mcp/oauth/callback",
      secrets,
    });
    try {
      mcp.setServer("issues", { url: `${fake.base}/mcp`, headers: {} });
      await until(() => mcp.view().servers[0]?.sign_in?.url != null);
      const firstUrl = must(mcp.view().servers[0].sign_in?.url, "first sign-in url");
      const firstBack = new URL(must((await fetch(new URL(firstUrl), { redirect: "manual" })).headers.get("location"), "first redirect"));

      mcp.restart("issues");
      await until(() => {
        const u = mcp.view().servers[0]?.sign_in?.url;
        return u != null && u !== firstUrl;
      });

      expect(await mcp.finishAuth(Object.fromEntries(firstBack.searchParams))).toMatchObject({ ok: true, server: "issues" });
      await until(() => mcp.view().servers[0]?.state === "connected");
      expect((await mcp.servers.call("mcp__issues__list_issues", { repo: "after-restart" })).content).toEqual([
        { type: "text", text: 'list_issues {"repo":"after-restart"}' },
      ]);
    } finally {
      await mcp.close();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("signed-in OAuth remote servers are served to ACP chats via chatTools(), sharing token refresh and clearing on signOut", async () => {
    const fake = await oauthServer({ rotateRefresh: true });
    const dir = mkdtempSync(join(tmpdir(), "loki-mcp-oauth-"));
    const { secrets } = memoryKeychain();
    const registry = createRegistry();
    const mcp = new McpTools({
      registry,
      configPath: join(dir, "mcp.json"),
      lokiDir: dir,
      redirect: "http://127.0.0.1:41414/mcp/oauth/callback",
      secrets,
    });
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const store = await AgentStore.open({ storage: new MemoryStorage() }, { models, registry }, ctx);
    try {
      await store.setAgent({ id: "agent-a", name: "Ada" }, ctx);
      const chat = await store.createChat("c", { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } } }, ctx);
      mcp.setServer("issues", { url: `${fake.base}/mcp`, headers: {} });
      await until(() => mcp.view().servers[0]?.sign_in?.url != null);
      expect(mcp.chatTools()).toEqual([]);
      expect(mcp.unavailableNote("agent-a")).toContain("issues (needs sign-in");

      await signInServer(mcp);
      const tools = mcp.chatTools();
      expect(tools).toHaveLength(TOOLS.length);
      const listIssues = must(
        tools.find((t) => t.name === "mcp__issues__list_issues"),
        "list_issues chatTool",
      );
      expect(listIssues.callers).toEqual(["tools"]);

      fake.expireAccessTokens();
      const called = await listIssues.run(
        { repo: "acp" },
        { read: store.harness, conversationId: chat.id, callId: "c1", signal: new AbortController().signal, output: () => {} },
        ctx,
      );
      expect(called.output).toEqual([{ type: "text", text: 'list_issues {"repo":"acp"}' }]);
      expect(fake.seen.refreshes).toBe(1);

      await mcp.signOut("issues");
      await until(() => mcp.view().servers[0]?.state === "signin");
      expect(mcp.chatTools()).toEqual([]);
      expect(mcp.unavailableNote("agent-a")).toContain("issues (needs sign-in");
    } finally {
      await store.close(ctx);
      await mcp.close();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("OauthStore caches keychain reads and propagates keychain errors instead of erasing auth state", async () => {
    const backing = new Map<string, string>();
    let gets = 0;
    let locked = false;
    const store = new OauthStore({
      get: (a) => {
        gets++;
        if (locked) return Promise.reject(new Error("keychain is locked"));
        return Promise.resolve(backing.get(a) ?? null);
      },
      set: (a, v) => {
        backing.set(a, v);
        return Promise.resolve();
      },
      delete: (a) => {
        backing.delete(a);
        return Promise.resolve();
      },
    });

    await store.set("srv", "tokens", { access_token: "t1" });
    expect(await store.get("srv", "tokens")).toEqual({ access_token: "t1" });
    expect(await store.get("srv", "tokens")).toEqual({ access_token: "t1" });
    expect(gets).toBe(0);

    await store.delete("srv", ["tokens"]);
    expect(await store.get("srv", "tokens")).toBeUndefined();
    expect(await store.get("srv", "tokens")).toBeUndefined();
    expect(gets).toBe(1);

    locked = true;
    await expect(store.get("other", "tokens")).rejects.toThrow("keychain is locked");
  });
});
