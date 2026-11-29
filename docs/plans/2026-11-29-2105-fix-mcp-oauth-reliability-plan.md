# Fix MCP OAuth & Remote Server Reliability

Date: 2026-11-29

## Root Causes

1. **Concurrent `401` refresh race**: Neither `ServerOauth` nor `StreamableHTTPClientTransport` serialized token refreshes or refreshed proactively before expiry. Parallel tool calls or SSE `GET` reconnects racing a `POST` call hit `401` together and double-spent single-use rotating refresh tokens, causing `invalid_grant` and deleting the freshly saved tokens.
2. **Transient refresh failures treated as sign-out**: When `refreshAuthorization` failed with a network error or `5xx` `server_error`, the MCP SDK fell through to `redirectToAuthorization` and threw `UnauthorizedError`, leaving the server stuck in `"signin"` with no backoff retry even though its refresh token was still valid.
3. **Unhandled runtime errors and expired sessions on Streamable HTTP**: `McpServers` did not wire `client.onerror`, did not detect expired `mcp-session-id` (`404`) responses to re-initialize the session, and did not transition `state` to `"signin"` when a tool call failed with `UnauthorizedError` or a post-refresh `401`.
4. **Missing `discoveryState` and `alwaysLoad` reconnects**: `ServerOauth` did not persist `discoveryState` across redirects (losing non-default `resource_metadata` URLs and bypassing callback-leg issuer binding), `pendingStates` invalidated previous open browser tabs on retries, and `sameServer` treated `alwaysLoad` edits as connection changes.
5. **Keychain error propagation & ACP OAuth gap**: `OauthStore` hit the keychain on every request and swallowed errors as `null`, `keychain()` could throw synchronously before returning a rejected Promise, and `McpTools.acpServers()` passed unauthenticated remote OAuth URLs to ACP engines.

## Changes

- **`daemon/credentials.ts`**: Wrap synchronous `@napi-rs/keyring` `Entry` calls in `attempt()` so keychain errors always reject as Promises.
- **`daemon/mcp/oauth.ts`**: Add in-memory caching and error propagation to `OauthStore`; add proactive expiry tracking (`EXPIRY_MARGIN_MS`), `serialQueue` refresh serialization, `WeakMap`-based `trackedFetch()` `401` token deduplication, transient vs permanent refresh error handling, `discoveryState` persistence, `stepUp`, `forceSignIn`, and `useCodeVerifier` support on `ServerOauth`.
- **`daemon/mcp/config.ts` & `daemon/mcp/servers.ts`**: Exclude `alwaysLoad` from `sameServer` reconnection checks; wire `client.onerror`, `404` session-expiration reconnect + single retry in `call()`, and auth/step-up state transitions across `start()`, `onerror`, and `call()`.
- **`daemon/mcp/proxy.ts` & `daemon/mcp/index.ts`**: Add loopback `McpProxy` for signed-in OAuth remote servers in `acpServers()`, preserve bounded TTL `pendingStates` with paired verifiers, and wire token-change tracking through `onTokensChanged`.
- **`docs/manual.md` & `docs/architecture.md`**: Document proactive token renewal, transient-error retries, session reconnection, and the ACP OAuth proxy.
- **`test/mcp-oauth.test.ts` & `test/credentials.test.ts`**: Add tests covering concurrent `401` refresh races, proactive refresh, transient `500` vs permanent `invalid_grant`, `404` session expiry recovery, custom `resource_metadata` discovery, multi-attempt sign-in states, `alwaysLoad` non-reconnect, `OauthStore` caching/error propagation, ACP proxy end-to-end calls + `signOut` revocation, and synchronous `keychain()` error wrapping.
