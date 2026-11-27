# Connect and authenticate

A client finds Kioku's OAuth server from a 401 on `/mcp`, registers, sees a per-client consent page, and then calls tools. A headless agent uses a PAT instead. Scopes limit what each connection can do.

## Sub-features

- `health` reports that both FTS tables exist and that the migrations ran.
- `challenge` answers an unauthenticated `/mcp` request with 401 and a `resource_metadata` pointer.
- `discovery` advertises CIMD, DCR and S256 PKCE.
- `register` accepts Dynamic Client Registration.
- `consent` shows an escaped, unframeable consent page with the client's trust level.
- `pat` accepts a `kioku_pat_` token, and `memory_status` shows its scopes, `pat:<id>` and its vaults.
- `scope-refusal` refuses a write over a read-only token with a tool error that names the scope.

## How to get to it (user POV)

- Open `/api/health` in a browser or monitor.
- Add `<origin>/mcp` as a connector in claude.ai, ChatGPT or Claude Code, which starts OAuth discovery.
- Configure an agent with `Authorization: Bearer kioku_pat_...`.

## Driving it with kioku-verify

Preconditions:

- Baseline from the README. The token from `$V token $RUN` exists.

- **Health.** Run `$V http $RUN GET /api/health`. The body is `{"ok":true,"trigram":true,"vaults":1}`, with no vault names. The dashboard gets the state of each vault from `GET /api/v1/health` with a session.
- **Challenge.** Run `$V http $RUN POST /mcp`. The status is `401`, and `WWW-Authenticate` holds `resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp", scope="memory:read memory:write"`.
- **Discovery.** Run `$V http $RUN GET /.well-known/oauth-authorization-server`. The JSON has `client_id_metadata_document_supported: true`, `registration_endpoint: <origin>/oauth/register` and `code_challenge_methods_supported: ["S256"]`.
- **Register.** Run `$V http $RUN POST /oauth/register -H 'content-type: application/json' -d '{"client_name":"Verify <b>Client</b>","redirect_uris":["http://127.0.0.1:9999/cb"],"token_endpoint_auth_method":"none"}'`. The status is `201`, with a `client_id`.
- **Consent.** Open the page with that `client_id`. Use any S256 challenge, `scope=memory%3Aread` and `resource=<origin>%2Fmcp`. Run `$V http $RUN GET "/authorize?response_type=code&client_id=<id>&redirect_uri=http%3A%2F%2F127.0.0.1%3A9999%2Fcb&code_challenge=<S256>&code_challenge_method=S256&state=s1&scope=memory%3Aread&resource=<origin>%2Fmcp"`. Expect all of these:
  - status `200`
  - `Content-Security-Policy: frame-ancestors 'none'`
  - a `__Host-` cookie with `Max-Age=600`
  - the title `Allow Verify &lt;b&gt;Client&lt;/b&gt; to use Kioku?`
  - `Not verified.`
  - the warning about `127.0.0.1`
  - a checked `memory:read` box
  - `Vault: personal`
- **PAT.** Run `$V mcp $RUN memory_status`. The `structuredContent` is `{"githubId":1,"login":"verify","scopes":[...3 scopes],"clientId":"pat:<uuid>","clientName":"verify","vaults":[{"name":"personal","description":"","notes":{...},"waiting_for_vectors":<n>,"collections":[]}]}`. `verify` is the name the helper gives each PAT. The text names the client as `Client: "verify".`
- **Scope refusal.** Run `RO=$($V token $RUN memory:read)`, then `KIOKU_VERIFY_TOKEN=$RO $V mcp $RUN memory_write '{"title":"x","body":"y","type":"note"}'`. The result has `isError: true` and text that starts with `Refused: memory_write needs the memory:write scope`.

## Gotchas

- The GitHub step after Allow cannot run locally, because it needs a real GitHub App. Report Allow, the GitHub callback and `/login` as unverified here. `packages/worker/test/auth.test.ts` and `pat.test.ts` cover them with mocked GitHub. The token page is the dashboard's `/settings/tokens`; drive it with the [dashboard](./dashboard.md) recipe.
- Requests must use the run's `localhost:<port>` origin. Another host gets a different OAuth issuer, and `/mcp` refuses it.
- `token` writes to local KV while the server runs. Use a token right after minting it. If you get a 401, mint it again only after `doctor` passes.
