import { createHash, randomBytes } from "node:crypto";
import {
  auth,
  computeScopeUnion,
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  isStrictScopeSuperset,
  OAuthError,
  OAuthErrorCode,
  refreshAuthorization,
  selectResourceURL,
  UnauthorizedError,
  type AuthProvider,
  type AuthResult,
  type FetchLike,
  type InsufficientScopeError,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import { messageOf } from "../../core/errors.ts";
import { serialQueue } from "../../core/serial.ts";
import { DEFAULT_MOD_PORT, MCP_OAUTH_CALLBACK } from "../../mod/paths.ts";

export const callbackUrl = (port = Number(process.env.LOKI_PORT ?? DEFAULT_MOD_PORT)): string => `http://127.0.0.1:${port}${MCP_OAUTH_CALLBACK}`;

export const EXPIRY_MARGIN_MS = 60_000;

type Kind = "tokens" | "client" | "verifier";
type StoredTokens = StoredOAuthTokens & { expires_at?: number };

const INVALID_CLIENT_ERRORS = new Set<string>([OAuthErrorCode.InvalidClient, OAuthErrorCode.UnauthorizedClient]);
const PERMANENT_REFRESH_ERRORS = new Set<string>([OAuthErrorCode.InvalidGrant, OAuthErrorCode.InvalidClient, OAuthErrorCode.UnauthorizedClient]);

const issuersMatch = (a: string, b: string): boolean => a === b || (a.endsWith("/") && a.slice(0, -1) === b) || (b.endsWith("/") && b.slice(0, -1) === a);

export interface OauthSecrets {
  get(account: string): Promise<string | null>;
  set(account: string, value: string): Promise<void>;
  delete?(account: string): Promise<void>;
}

export interface McpAuthProvider extends OAuthClientProvider {
  transportAuth?: () => AuthProvider;
  trackedFetch?: () => FetchLike;
  stepUp?: (error: InsufficientScopeError) => Promise<AuthResult>;
  forceSignIn?: () => Promise<AuthResult>;
}

export interface ServerOauthOptions {
  redirect?: string;
  now?: () => number;
  fetch?: FetchLike;
  onTokensChanged?: (signedIn: boolean) => void;
}

export class OauthStore {
  private readonly memory = new Map<string, string>();
  private readonly cache = new Map<string, string | null>();
  private readonly secrets: OauthSecrets | null;

  constructor(secrets: OauthSecrets | null) {
    this.secrets = secrets;
  }

  private account = (server: string, kind: Kind) => `mcp-oauth.${server}.${kind}`;

  async get<T>(server: string, kind: Kind): Promise<T | undefined> {
    const account = this.account(server, kind);
    let raw: string | null;
    if (this.secrets) {
      if (this.cache.has(account)) {
        raw = this.cache.get(account) ?? null;
      } else {
        raw = await this.secrets.get(account);
        this.cache.set(account, raw);
      }
    } else {
      raw = this.memory.get(account) ?? null;
    }
    if (!raw) return undefined;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return undefined;
    }
  }

  async set(server: string, kind: Kind, value: unknown): Promise<void> {
    const account = this.account(server, kind);
    const raw = JSON.stringify(value);
    if (this.secrets) {
      await this.secrets.set(account, raw);
      this.cache.set(account, raw);
    } else {
      this.memory.set(account, raw);
    }
  }

  async delete(server: string, kinds: Kind[] = ["tokens", "client", "verifier"]): Promise<void> {
    const secrets = this.secrets;
    for (const kind of kinds) {
      const account = this.account(server, kind);
      this.memory.delete(account);
      this.cache.delete(account);
    }
    if (!secrets) return;
    await Promise.all(
      kinds.map((kind) => (secrets.delete ? secrets.delete(this.account(server, kind)) : secrets.set(this.account(server, kind), "")).catch(() => {})),
    );
  }
}

export const oauthKey = (server: string, url: string): string => `${server}.${createHash("sha256").update(url).digest("hex").slice(0, 12)}`;

export class ServerOauth implements McpAuthProvider {
  private lastState: string | null = null;
  private lastVerifier: string | null = null;
  private overrideVerifier: string | null = null;
  private registered = false;
  private discovery: OAuthDiscoveryState | undefined = undefined;
  private requestedScope: string | undefined = undefined;
  readonly server: string;
  private readonly serverUrl: string;
  private readonly key: string;
  private readonly store: OauthStore;
  private readonly onRedirect: (server: string, url: URL, state: string) => void;
  private readonly redirect: string;
  private readonly now: () => number;
  private readonly baseFetch: FetchLike;
  private readonly onTokensChanged: ((signedIn: boolean) => void) | undefined;
  private readonly serial = serialQueue();
  private readonly sentTokens = new WeakMap<Response, string>();

  constructor(
    server: string,
    serverUrl: string,
    store: OauthStore,
    onRedirect: (server: string, url: URL, state: string) => void,
    redirectOrOpts: string | ServerOauthOptions = callbackUrl(),
  ) {
    const opts = typeof redirectOrOpts === "string" ? { redirect: redirectOrOpts } : redirectOrOpts;
    this.server = server;
    this.serverUrl = serverUrl;
    this.key = oauthKey(server, serverUrl);
    this.store = store;
    this.onRedirect = onRedirect;
    this.redirect = opts.redirect ?? callbackUrl();
    this.now = opts.now ?? (() => Date.now());
    this.baseFetch = opts.fetch ?? ((input, init) => fetch(input, init));
    this.onTokensChanged = opts.onTokensChanged;
  }

  get redirectUrl(): string {
    return this.redirect;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "loki",
      redirect_uris: [this.redirect],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  state(): string {
    this.lastState = randomBytes(16).toString("hex");
    return this.lastState;
  }

  /**
   * loki's registration with the server, used only while it is known good: tokens were issued to it, or this daemon
   * made it for the sign-in under way. One kept from a sign-in that never finished may since have been forgotten by the
   * server, which says so only on its own page in the browser, where loki never hears of it; so a new sign-in registers
   * again. A registration made for another callback address (loki on another port) is not this client either.
   */
  async clientInformation(): Promise<StoredOAuthClientInformation | undefined> {
    const client = await this.store.get<StoredOAuthClientInformation & { redirect_uris?: string[] }>(this.key, "client");
    if (client?.redirect_uris && !client.redirect_uris.includes(this.redirect)) return undefined;
    if (client && !this.registered && !(await this.store.get(this.key, "tokens"))) return undefined;
    return client;
  }

  async saveClientInformation(info: StoredOAuthClientInformation): Promise<void> {
    await this.store.set(this.key, "client", { redirect_uris: [this.redirect], ...info });
    this.registered = true;
  }

  async tokens(): Promise<StoredTokens | undefined> {
    const t = await this.store.get<StoredTokens>(this.key, "tokens");
    this.onTokensChanged?.(t !== undefined);
    return t;
  }

  async saveTokens(tokens: StoredOAuthTokens): Promise<void> {
    const prior = (tokens as StoredTokens).expires_at;
    const expiresAt =
      typeof tokens.expires_in === "number" && Number.isFinite(tokens.expires_in) && tokens.expires_in > 0 ? this.now() + tokens.expires_in * 1000 : prior;
    const stored: StoredTokens = { ...tokens, ...(expiresAt !== undefined ? { expires_at: expiresAt } : {}) };
    await this.store.set(this.key, "tokens", stored);
    this.onTokensChanged?.(true);
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.discovery;
  }

  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.discovery = state;
  }

  redirectToAuthorization(url: URL): void {
    this.onRedirect(this.server, url, this.lastState ?? url.searchParams.get("state") ?? "");
  }

  async saveCodeVerifier(verifier: string): Promise<void> {
    this.lastVerifier = verifier;
    await this.store.set(this.key, "verifier", verifier);
  }

  latestCodeVerifier(): string | null {
    return this.lastVerifier;
  }

  withCodeVerifier<T>(verifier: string | null, fn: () => Promise<T>): Promise<T> {
    return this.serial(async () => {
      this.overrideVerifier = verifier;
      try {
        return await fn();
      } finally {
        this.overrideVerifier = null;
      }
    });
  }

  async codeVerifier(): Promise<string> {
    if (this.overrideVerifier) return this.overrideVerifier;
    const v = await this.store.get<string>(this.key, "verifier");
    if (!v) throw new Error("no sign-in is under way for this server; start it again from Preferences › MCP servers");
    return v;
  }

  async signOut(): Promise<void> {
    this.registered = false;
    this.discovery = undefined;
    this.requestedScope = undefined;
    this.lastVerifier = null;
    this.overrideVerifier = null;
    this.onTokensChanged?.(false);
    await this.store.delete(this.key, ["tokens", "verifier", "client"]);
  }

  async invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): Promise<void> {
    if (scope === "discovery") {
      this.discovery = undefined;
      return;
    }
    if (scope === "all") {
      this.discovery = undefined;
      this.registered = false;
      this.onTokensChanged?.(false);
    } else if (scope === "tokens") {
      this.onTokensChanged?.(false);
    } else if (scope === "client") {
      this.registered = false;
    }
    await this.store.delete(this.key, scope === "all" ? ["tokens", "client", "verifier"] : [scope]);
  }

  trackedFetch(): FetchLike {
    return async (input, init) => {
      const res = await this.baseFetch(input, init);
      if (res.status === 401) {
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        const bearer = headers.get("authorization")?.replace(/^Bearer\s+/i, "");
        if (bearer) this.sentTokens.set(res, bearer);
      }
      return res;
    };
  }

  transportAuth(): AuthProvider {
    return {
      token: async () => {
        const current = await this.tokens();
        if (!current) return undefined;
        if (current.refresh_token && current.expires_at !== undefined && current.expires_at - EXPIRY_MARGIN_MS <= this.now()) {
          return this.serial(async () => {
            const latest = await this.tokens();
            if (!latest) return undefined;
            if (latest.access_token !== current.access_token) return latest.access_token;
            try {
              const refreshed = await this.refreshWithStored(latest, { serverUrl: this.serverUrl });
              return refreshed ? refreshed.access_token : latest.access_token;
            } catch {
              return latest.access_token;
            }
          });
        }
        return current.access_token;
      },
      onUnauthorized: async (ctx) => {
        const failedToken = this.sentTokens.get(ctx.response);
        await this.serial(async () => {
          const current = await this.tokens();
          if (failedToken && current?.access_token && current.access_token !== failedToken) return;
          const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(ctx.response);
          if (scope) this.requestedScope = computeScopeUnion(this.requestedScope, scope);
          if (current?.refresh_token) {
            try {
              const refreshed = await this.refreshWithStored(current, {
                serverUrl: ctx.serverUrl,
                resourceMetadataUrl,
                fetchFn: ctx.fetchFn,
              });
              if (refreshed) return;
            } catch (error) {
              if (error instanceof OAuthError && PERMANENT_REFRESH_ERRORS.has(error.code)) {
                if (INVALID_CLIENT_ERRORS.has(error.code)) {
                  await this.invalidateCredentials("client");
                  await this.invalidateCredentials("discovery");
                }
                await this.invalidateCredentials("tokens");
              } else {
                // Transient errors (offline, 5xx) keep the refresh token intact so backoff retries recover without signing out.
                throw new Error(`could not refresh sign-in: ${messageOf(error)}`, { cause: error });
              }
            }
          }
          const discovery = await this.ensureDiscovery(ctx.serverUrl, resourceMetadataUrl, ctx.fetchFn);
          const effectiveScope =
            this.requestedScope ??
            (!discovery.resourceMetadata?.scopes_supported?.length && discovery.authorizationServerMetadata?.scopes_supported?.includes("offline_access")
              ? "offline_access"
              : undefined);
          const result = await auth(this, {
            serverUrl: ctx.serverUrl,
            ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}),
            ...(effectiveScope ? { scope: effectiveScope } : {}),
            fetchFn: ctx.fetchFn,
          });
          if (result !== "AUTHORIZED") throw new UnauthorizedError();
        });
      },
    };
  }

  stepUp(error: InsufficientScopeError): Promise<AuthResult> {
    return this.serial(async () => {
      const tokens = await this.tokens();
      const unionScope = computeScopeUnion(this.requestedScope, tokens?.scope, error.requiredScope);
      this.requestedScope = unionScope;
      const forceReauthorization = isStrictScopeSuperset(unionScope, tokens?.scope);
      return auth(this, {
        serverUrl: this.serverUrl,
        ...(error.resourceMetadataUrl ? { resourceMetadataUrl: error.resourceMetadataUrl } : {}),
        ...(unionScope ? { scope: unionScope } : {}),
        forceReauthorization,
        fetchFn: this.baseFetch,
      });
    });
  }

  forceSignIn(): Promise<AuthResult> {
    return this.serial(async () => {
      await this.invalidateCredentials("tokens");
      await this.invalidateCredentials("discovery");
      return auth(this, {
        serverUrl: this.serverUrl,
        ...(this.requestedScope ? { scope: this.requestedScope } : {}),
        fetchFn: this.baseFetch,
      });
    });
  }

  private async ensureDiscovery(serverUrl: string | URL, resourceMetadataUrl?: URL, fetchFn?: FetchLike): Promise<OAuthDiscoveryState> {
    if (this.discovery && (!resourceMetadataUrl || this.discovery.resourceMetadataUrl === resourceMetadataUrl.toString())) {
      return this.discovery;
    }
    const serverInfo = await discoverOAuthServerInfo(serverUrl, {
      ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}),
      fetchFn: fetchFn ?? this.baseFetch,
    });
    const state: OAuthDiscoveryState = {
      authorizationServerUrl: serverInfo.authorizationServerUrl,
      ...(resourceMetadataUrl ? { resourceMetadataUrl: resourceMetadataUrl.toString() } : {}),
      resourceMetadata: serverInfo.resourceMetadata,
      authorizationServerMetadata: serverInfo.authorizationServerMetadata,
    };
    this.saveDiscoveryState(state);
    return state;
  }

  private async refreshWithStored(
    tokens: StoredTokens,
    opts: { serverUrl: string | URL; resourceMetadataUrl?: URL; fetchFn?: FetchLike },
  ): Promise<StoredTokens | null> {
    if (!tokens.refresh_token) return null;
    const discovery = await this.ensureDiscovery(opts.serverUrl, opts.resourceMetadataUrl, opts.fetchFn);
    const issuer = discovery.authorizationServerMetadata?.issuer ?? discovery.authorizationServerUrl;
    if (tokens.issuer && !issuersMatch(tokens.issuer, issuer)) return null;
    const clientInfo = await this.clientInformation();
    if (!clientInfo || (clientInfo.issuer && !issuersMatch(clientInfo.issuer, issuer))) return null;
    const selectedResource = await selectResourceURL(opts.serverUrl, this, discovery.resourceMetadata);
    const resource = selectedResource && discovery.resourceMetadata ? discovery.resourceMetadata.resource : selectedResource;
    const refreshed = await refreshAuthorization(discovery.authorizationServerUrl, {
      metadata: discovery.authorizationServerMetadata,
      clientInformation: clientInfo,
      refreshToken: tokens.refresh_token,
      ...(resource ? { resource } : {}),
      fetchFn: opts.fetchFn ?? this.baseFetch,
    });
    const next: StoredTokens = { ...refreshed, issuer };
    await this.saveTokens(next);
    return next;
  }
}
