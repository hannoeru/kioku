# Connect and authenticate

A client finds Kioku's OAuth server from a 401 on `/mcp`, registers, sees a per-client consent page, and then calls tools. A headless agent uses a PAT instead. Scopes limit what each connection can do.

## Sub-features

- `health` reports that both FTS tables exist and that the migrations ran.
- `challenge` answers an unauthenticated `/mcp` request with 401 and a `resource_metadata` pointer.
- `discovery` advertises CIMD, DCR and S256 PKCE.
- `register` accepts Dynamic Client Registration.
- `consent` answers the consent request as JSON, and the dashboard page `/authorize` shows it as text, unframeable, with the client's trust level.
- `pat` accepts a `kioku_pat_` token, and `memory_status` shows its scopes, `pat:<id>` and the note counts.
- `scope-refusal` refuses a write over a read-only token with a tool error that names the scope.

## How to get to it (user POV)

- Open `/api/health` in a browser or monitor.
- Add `<origin>/mcp` as a connector in claude.ai, ChatGPT or Claude Code, which starts OAuth discovery.
- Configure an agent with `Authorization: Bearer kioku_pat_...`.

## Driving it with kioku-verify

Preconditions:

- Baseline from the README. The token from `$V token $RUN` exists.

- **Health.** Run `$V http $RUN GET /api/health`. The body is `{"ok":true,"trigram":true}`. The dashboard gets the state of the vault from `GET /api/v1/health` with a session.
- **Challenge.** Run `$V http $RUN POST /mcp`. The status is `401`, and `WWW-Authenticate` holds `resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp", scope="memory:read memory:write"`.
- **Discovery.** Run `$V http $RUN GET /.well-known/oauth-authorization-server`. The JSON has `client_id_metadata_document_supported: true`, `registration_endpoint: <origin>/oauth/register` and `code_challenge_methods_supported: ["S256"]`.
- **Register.** Run `$V http $RUN POST /oauth/register -H 'content-type: application/json' -d '{"client_name":"Verify <b>Client</b>","redirect_uris":["http://127.0.0.1:9999/cb"],"token_endpoint_auth_method":"none"}'`. The status is `201`, with a `client_id`.
- **Consent.** Use that `client_id`, any S256 challenge, `scope=memory%3Aread` and `resource=<origin>%2Fmcp`. Run `$V http $RUN GET "/oauth/consent?response_type=code&client_id=<id>&redirect_uri=http%3A%2F%2F127.0.0.1%3A9999%2Fcb&code_challenge=<S256>&code_challenge_method=S256&state=s1&scope=memory%3Aread&resource=<origin>%2Fmcp"`. Expect all of these:
  - status `200` and `Cache-Control: no-store`
  - a `__Host-oauth-consent-` cookie with `Max-Age=600`
  - JSON with `kind: "consent"`, a `handle`, `client.name` `Verify <b>Client</b>`, `client.domain: null`, `client.redirectHost` `127.0.0.1`, `client.redirectIsLoopback: true` and `scopes: ["memory:read"]`
  - no vault field

  Then open `/authorize?<the same query>` in a browser. Expect the heading `Allow Verify <b>Client</b> to use Kioku?` as text, `Not verified.`, the warning about `127.0.0.1` and a ticked `memory:read` box.
- **Allow and token exchange.** Run `$V session $RUN` and give the browser the cookie (the [dashboard](./dashboard.md) recipe). Start a small HTTP listener on `127.0.0.1:9999` that writes each request URL to a file in the run directory, because the browser tool hides query values. Open `/authorize` with a new `state`, check `Signed in as verify.` and select **Allow**. The listener gets `/cb?code=...&state=<state>&iss=<origin>`. Send `POST /oauth/token` with `grant_type=authorization_code`, the code, the redirect URI, the client ID, the PKCE verifier and `resource`. Expect `200` with `scope` and a refresh token. Then `KIOKU_VERIFY_TOKEN=<access token> $V mcp $RUN memory_status` names the registered client. Open `/authorize` again with another `state`: the page goes straight to the listener (remembered consent). A new client and **Deny** give `/cb?error=access_denied&state=<state>&iss=<origin>`.
- **Recovery.** In a browser with no cookie, open `/recover`. A wrong token shows `Wrong token.` (`POST /api/recover` answers `403`). The run's `BREAK_GLASS_TOKEN` from `.dev.vars` (do not print it) gives `204`, and the page opens `/notes` signed in as `break-glass`.
- **PAT.** Run `$V mcp $RUN memory_status`. The `structuredContent` is `{"githubId":1,"login":"verify","scopes":[...3 scopes],"clientId":"pat:<uuid>","clientName":"verify","notes":{...},"waiting_for_vectors":<n>,"collections":[]}`. `verify` is the name the helper gives each PAT. The text names the client as `Client: "verify".`
- **Scope refusal.** Run `RO=$($V token $RUN memory:read)`, then `KIOKU_VERIFY_TOKEN=$RO $V mcp $RUN memory_write '{"title":"x","body":"y","type":"note"}'`. The result has `isError: true` and text that starts with `Refused: memory_write needs the memory:write scope`.

## Gotchas

- The vite dev server does not apply `packages/dashboard/public/_headers`, so `/authorize` and `/recover` have no `frame-ancestors` header locally. In production the asset server applies the `/*` rule to these pages. `packages/dashboard/test/sign-in.test.ts` checks the rule.
- The GitHub step after Allow without a session cannot run locally, because it needs a real GitHub App. The browser goes to `https://github.com/login/oauth/authorize`; block that host in the browser and check the request. Report the GitHub callback and `/login` as unverified here. `packages/worker/test/auth.test.ts` and `pat.test.ts` cover them with mocked GitHub. The token page is the dashboard's `/settings/tokens`; drive it with the [dashboard](./dashboard.md) recipe.
- Requests must use the run's `localhost:<port>` origin. Another host gets a different OAuth issuer, and `/mcp` refuses it.
- `token` writes to local KV while the server runs. Use a token right after minting it. If you get a 401, mint it again only after `doctor` passes.
