# Spike M0c: OAuth with CIMD and DCR, GitHub sign-in, whoami

## Result

One Worker serves OAuth 2.1, the `/mcp` endpoint and the consent page. `OAuthProvider` from `@cloudflare/workers-oauth-provider` is the outermost wrapper. An MCP client registers through a Client ID Metadata Document (CIMD) or Dynamic Client Registration (DCR), passes the consent page, signs in with GitHub, passes the allowlist and calls the `whoami` tool. `worker/test/auth.test.ts` and `worker/test/mcp.test.ts` prove each step in workerd, with no network.

Still open: the owner must connect claude.ai, ChatGPT and Grok to a deployed Worker and record what each client does. The steps are below.

## Package versions

| Package | Version | Note |
| --- | --- | --- |
| `@cloudflare/workers-oauth-provider` | 1.2.4 | |
| `agents` | 0.33.0 | 0.34.0 was published on 2026-11-20 and is inside the pnpm minimum release age. 0.33.0 declares the same `@modelcontextprotocol/server` peer. |
| `@modelcontextprotocol/server` | 2.4.0 | The exact peer version of `agents` 0.33.0. |
| `zod` | 4.6.7 | |
| `hono` | 4.13.19 | Already in the project. |
| `wrangler` | 4.165.0 | Already in the project. |
| `@cloudflare/vitest-plugin` | 1.8.5 | Already in the project. |

## Routes

| Route | Owner | Purpose |
| --- | --- | --- |
| `GET /.well-known/oauth-protected-resource/mcp` | library | RFC 9728 metadata. `resource` is `${PUBLIC_ORIGIN}/mcp`, `scopes_supported` is `["memory:read"]`. |
| `GET /.well-known/oauth-authorization-server` | library | RFC 8414 metadata. Advertises `client_id_metadata_document_supported: true`, `none` in `token_endpoint_auth_methods_supported`, the registration endpoint, `S256`, revocation and `iss` in responses. |
| `POST /oauth/register` | library | DCR (RFC 7591). The fallback for clients without CIMD. |
| `POST /oauth/token` | library | Code exchange with PKCE, rotating refresh tokens and revocation (RFC 7009). |
| `GET /authorize` | `src/auth/routes.ts` | Validates the request, then shows the consent page, or skips it for a remembered approval. |
| `POST /authorize` | `src/auth/routes.ts` | Allow or Deny. Allow goes to GitHub, or straight back to the client when a session exists. |
| `GET /oauth/github/callback` | `src/auth/routes.ts` | Finishes the GitHub sign-in, checks the allowlist and issues the grant. |
| `POST /mcp` | `src/mcp/handler.ts` | `createMcpHandler` behind the token check. Needs `memory:read` (or a scope that implies it). |
| `GET /api/health` | `src/index.ts` | Unchanged. |

## Flow

1. The client calls `/mcp` without a token and gets `401` with `WWW-Authenticate: Bearer ... resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp", scope="memory:read"`.
2. The client reads both metadata documents. It then uses its CIMD URL as `client_id`, or registers at `/oauth/register`.
3. The client opens `/authorize`. `parseAuthRequest()` resolves the client and matches the redirect URI exactly. A bad redirect URI shows a local `400` page and never redirects.
4. Kioku keeps only the requested scopes it knows (`memory:read`, `memory:write`, `memory:admin`). If none remain, it asks for `memory:read`.
5. If a valid `__Host-kioku_session` cookie exists and `isConsentRemembered()` is true for this client, redirect URI, resource, user and scopes, Kioku issues the grant at once.
6. Otherwise Kioku shows the consent page (`describeConsent()`, `beginConsent()`). The page shows the client name, the CIMD client domain or "Not verified" for DCR, the client ID, the redirect host, a warning for a loopback host, the signed-in login, the scopes as checkboxes and the vault `personal`. Hono's `html` template escapes every value.
7. Deny calls `denyConsent()` and redirects to the client with `error=access_denied`, `state` and `iss`.
8. Allow calls `approveConsent()` with the ticked scopes. With a session, it also remembers the approval and issues the grant. Without a session, it calls `beginUpstream()` with a PKCE verifier in `data` and redirects to GitHub with `state`, `code_challenge` and `code_challenge_method=S256`.
9. The callback calls `finishUpstream()`, which checks the `state` binding cookie and uses the state once. Kioku exchanges the code at GitHub with the verifier, calls `GET https://api.github.com/user` with a `User-Agent`, and checks the numeric `id` against `ALLOWED_GITHUB_IDS`. The GitHub token is then dropped.
10. A user not on the allowlist goes back to the client with `error=access_denied`. Kioku sets no session and stores no grant.
11. An allowed user gets a session cookie, and `completeAuthorization()` issues the grant with props `{ githubId, login, scopes, vaults: ['personal'] }`.
12. The client exchanges the code with its PKCE verifier and calls `/mcp`. `whoami` returns `structuredContent` `{ githubId, login, scopes, vaults, clientId }`. `scopes` and `clientId` come from the verified token.

## What the tests prove

| Requirement | Test |
| --- | --- |
| Metadata advertises CIMD (`client_id_metadata_document_supported` and `none`), DCR, S256 and revocation | `mcp.test.ts` discovery |
| `/mcp` without a token gives `401` pointing at the resource metadata | `mcp.test.ts` |
| Full DCR flow to `tools/call whoami` | `auth.test.ts` "registers, shows consent ..." |
| Wrong PKCE verifier at the token endpoint is refused | `auth.test.ts` |
| Refresh tokens rotate; an old refresh token stops working; revocation ends access | `auth.test.ts` |
| `insufficient_scope` for a token without `memory:read`; `memory:admin` implies `memory:read` | `auth.test.ts` |
| CIMD flow with a mocked metadata document, and the client domain on the page | `auth.test.ts` |
| Loopback warning | `auth.test.ts` |
| A user whose ID is not allowed is denied, also with the owner's login; an empty allowlist admits nobody | `auth.test.ts` allowlist |
| Replayed state, expired state (the KV record has a 600 second TTL, and the test deletes it), state from another browser, redirect URI with one wrong character, consent form from another browser | `auth.test.ts` state checks |
| Deny gives `access_denied` and makes no call to GitHub | `auth.test.ts` consent |
| A second client with a session still sees consent; after approval it skips it; a wider scope request shows it again | `auth.test.ts` consent |
| A session cookie signed with another secret is ignored | `auth.test.ts` consent |
| The GitHub token is in no response, header, cookie, KV value or prop | `auth.test.ts` token handling |

Outbound requests to GitHub and to CIMD documents are mocked with `vi.spyOn(globalThis, 'fetch')`. The tests call the Worker's default export in the test isolate, so the spy sees the Worker's `fetch` calls.

## Local origin

`PUBLIC_ORIGIN` (a wrangler var) sets the resource (`${PUBLIC_ORIGIN}/mcp`), the authorization server in the resource metadata, the GitHub callback URL and the host that `createMcpHandler` accepts. zod checks it at startup. A bad value stops the Worker.

The library accepts `http` for the resource and issuer only on a loopback host (`localhost`, `127.0.0.0/8`, `::1`). So `http://localhost:8788` works for dev and tests, and every other host needs `https`. The tests also pass with `PUBLIC_ORIGIN=https://kioku.example.com`.

The issuer is the origin of the request (`OAuthProvider` derives it). Use only the `PUBLIC_ORIGIN` URL. A request to another hostname, such as the `workers.dev` URL, gets a different issuer, and `/mcp` refuses its `Host` header.

`__Host-` cookies need `Secure`. Chrome and Firefox keep `Secure` cookies on `http://localhost`. Safari did not in the past (not tested here), so use Chrome or Firefox for local sign-in.

## Local development

1. Create a GitHub App for development: GitHub, Settings, Developer settings, GitHub Apps, New GitHub App.
   - Homepage URL: `http://localhost:8788`.
   - Callback URL: `http://localhost:8788/oauth/github/callback`.
   - Webhook: clear "Active".
   - Permissions: none.
   - Where can this app be installed: only on this account.
2. Copy the Client ID. Generate a client secret.
3. Get your numeric GitHub user ID: `gh api user --jq .id`.
4. Create `worker/.dev.vars` from `worker/.dev.vars.example`:
   - `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` from step 2.
   - `COOKIE_SECRET`: 32 or more characters, for example from `openssl rand -base64 48`.
   - `ALLOWED_GITHUB_IDS`: your numeric ID. Separate more IDs with commas.
5. Run `pnpm dev` in `worker/`.
6. Connect a client to `http://localhost:8788/mcp`. For example, run `npx @modelcontextprotocol/inspector`, choose Streamable HTTP and use the OAuth flow. Or add the URL to Claude Code with `claude mcp add --transport http kioku http://localhost:8788/mcp`.

## Deploy and connect hosted clients

The owner does these steps. The other M0 spikes cover the remaining bindings in `wrangler.jsonc`. The client menu names below can change; I did not check them against the live apps.

1. Choose the public origin, for example `https://kioku.<your-domain>`. Set `vars.PUBLIC_ORIGIN` in `worker/wrangler.jsonc` to it. Put `PUBLIC_ORIGIN=http://localhost:8788` in `worker/.dev.vars` so local dev keeps working. Run `pnpm cf-typegen`.
2. Create the `OAUTH_KV` namespace (`wrangler kv namespace create OAUTH_KV`) and put its `id` in the binding, unless your wrangler version provisions it on deploy.
3. Create a second GitHub App as in local development, with the callback URL `https://<your-host>/oauth/github/callback`.
4. Set the secrets: `wrangler secret put GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `COOKIE_SECRET` and `ALLOWED_GITHUB_IDS`.
5. Deploy: `pnpm deploy` in `worker/`. Then check `https://<your-host>/.well-known/oauth-authorization-server`.
6. claude.ai: Settings, Connectors, Add custom connector. URL `https://<your-host>/mcp`. Then ask Claude to call `whoami`.
7. ChatGPT: Settings, Apps and Connectors, Advanced, turn on Developer mode. Create a connector with URL `https://<your-host>/mcp` and OAuth authentication. Then call `whoami`.
8. Grok: add a custom connector with URL `https://<your-host>/mcp` (see https://docs.x.ai/grok/connectors). Then call `whoami`.

## What to record for each client

The consent page tells you the registration method:

- CIMD: the page shows "Client domain: ..." and the client ID is an `https://` URL.
- DCR: the page shows "Not verified" and the client ID is a random string. Workers Logs also show a `POST /oauth/register` just before.

For claude.ai, ChatGPT and Grok, record:

1. The registration method (CIMD or DCR), the client ID, the client name and the redirect host from the consent page.
2. The scopes the client requested (the ticked boxes).
3. Whether `whoami` returned the right `githubId`, `login` and `clientId`.
4. Whether the connection still works after one hour, when the access token expires and the client must use its refresh token.
5. Any error page, with the time, so you can find it in Workers Logs.

Grok's registration method is the open M0 question. Record items 1 and 4 for Grok first.

## Deviations from the design

1. **Approvals live in a cookie, not on the server.** The design says Kioku remembers approvals server-side. The library keeps them in a signed `__Host-oauth-approvals` cookie for 30 days, bound to the client ID, redirect URI, resource and user (`github:<id>`), and covering only the approved scopes. This spike uses the library. Effect: another browser, or cleared cookies, shows the consent page again, and the dashboard cannot list or revoke approvals. Revoking a client's grants (`deleteClient()` or `revokeGrant()`) still works.
2. **The first approval of a client is not remembered.** Kioku learns the user only after GitHub sign-in, but `approveConsent()` stores the approval before that. An approval without a user would belong to the browser, not to the owner. So the first connection of a client shows consent, and the next connection shows it again, now with a session, and remembers it. To remove the second page, sign in before consent (the consent page would then come after GitHub), or keep approvals server-side as the design says.
3. **Grant user ID is `github%3A<id>`.** The library refuses `:` in `userId`, because it separates the parts of its KV keys. It recommends `encodeURIComponent`. The subject for remembered approvals is the plain `github:<id>`.
4. **No `offline_access` scope.** The library issues refresh tokens without it. Claude asks for `offline_access` only when the server lists it. Kioku drops scopes it does not know, so a client that asks for it still gets a refresh token.
5. **`agents` 0.33.0, not the latest 0.34.0.** See the version table.
6. **`pnpm-workspace.yaml` has `allowBuilds: { core-js-pure: false }`.** This file is outside the brief's file list. `agents` depends on `mimetext`, which depends on `@babel/runtime-corejs3` and `core-js-pure`. `core-js-pure` has a postinstall script, and pnpm 12 fails every install, including `pnpm install --frozen-lockfile` in CI, until the script is allowed or denied. The entry denies it. The script only prints a message.
7. **Outbound fetch mocks use `vi.spyOn`, not `@msw/cloudflare`.** Cloudflare's docs name `@msw/cloudflare` (with `msw`) as the way to mock outbound requests. Those are new dev dependencies and need the owner's approval. The spy works because the tests call the Worker's default export in the test isolate.
8. **Tests pass the secrets in the `env` argument.** `vitest.config.ts` is outside the brief's file list, so the tests call `worker.fetch(request, { ...env, GITHUB_CLIENT_ID: ... }, ctx)`. `exports.default.fetch()` has no secrets, so `/authorize` answers `500` there. That is the fail-closed path.
9. **The consent page cannot add scopes or choose vaults.** It shows only the requested scopes, and the user can untick them. The vault is always `personal` in M0.
10. **The GitHub token is dropped, not revoked.** Kioku never stores it. A GitHub App user token expires after 8 hours when token expiry is on, which is the GitHub default. Kioku could also call `DELETE /applications/{client_id}/token` after the user lookup.
11. **A session ends when its ID leaves the allowlist.** Each use of the session cookie checks the allowlist again.
12. **The break-glass admin token is not built.** It is outside M0.

## Notes for M1

- Personal access tokens: `src/index.ts` keeps the default export as a plain `fetch` that calls `oauthProvider.fetch()`, so a `kioku_pat_` check can run first. The library also has `resolveExternalToken`, which runs only for bearer tokens that are not in its KV and keeps the `401` challenge and `ctx.auth` the same for both token kinds. I propose to use it for PATs instead of an outer check.
- The design's Development and testing section names `@cloudflare/vitest-pool-workers`. The repository uses its replacement, `@cloudflare/vitest-plugin`.
- `createMcpHandler` needs a `Host` header. Real requests have one. Tests that build a `Request` by hand must set it.
