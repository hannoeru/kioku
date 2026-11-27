# Abuse limits

Unauthenticated requests to the OAuth endpoints write to `OAUTH_KV`. Two layers keep them from using up the KV write budget: a burst limit per address and route, and global daily caps in the `DailyLimits` Durable Object.

## Sub-features

- `burst` answers 429 with `Retry-After: 60` after 10 requests in a minute from one address to one of `/oauth/register`, `/oauth/consent` or `/login`. `/oauth/register` gets the RFC 7591 JSON error shape, and `/oauth/consent` and `/api/recover` get `{ error: "rate_limited", message }`.
- `not-limited` never limits `/oauth/token` or `/mcp`.
- `registration-cap` refuses the 21st Dynamic Client Registration of a UTC day with 429 `temporarily_unavailable`.
- `existing-client` still shows the consent page to a client that registered before the cap, and PAT calls to `/mcp` still work.
- `sign-in-cap` refuses the 101st sign-in start without a session (`/oauth/consent` or `/login`) of a UTC day with 429 and `Retry-After` set to the seconds until 00:00 UTC.
- `owner-exempt` lets a request with a valid session cookie through when the sign-in cap is reached.

## How to get to it (user POV)

- An MCP client registers at `/oauth/register` and sends the owner to `/authorize`, whose page calls `/oauth/consent`. The owner opens `/login` to sign in to the dashboard.

## Driving it with kioku-verify

Preconditions:

- Baseline from the README. Use a fresh run, because the daily counters count every request of the run.
- `cf dev` sets `CF-Connecting-IP` to the client address and passes a value that the client sends. Send `-H 'CF-Connecting-IP: <address>'` to act as different addresses. In production Cloudflare sets the header, and a client cannot change it.

Let `REG='{"client_name":"Verify limits","redirect_uris":["http://127.0.0.1:9999/cb"],"token_endpoint_auth_method":"none"}'`.

- **Burst.** Send 10 `POST /oauth/register` with `-H 'CF-Connecting-IP: 198.51.100.1' -d "$REG"`. All are 201. Keep the first `client_id`. The 11th, through `$V http $RUN POST /oauth/register -H 'content-type: application/json' -H 'CF-Connecting-IP: 198.51.100.1' -d "$REG"`, is 429 with `Retry-After: 60` and `{"error":"temporarily_unavailable","error_description":"Too many requests from this address. Try again in a minute."}`.
- **Not limited.** From the same address, send 15 `POST /oauth/token` with a bad refresh token and 15 `POST /mcp` with no token. All are 401, none is 429.
- **Registration cap.** Send registrations 11 to 20 from the addresses `198.51.100.11` to `198.51.100.20`. All are 201. The 21st, from `198.51.100.21`, is 429 with `This server accepts 20 new client registrations per UTC day.`
- **Existing client.** Send `GET /oauth/consent` for the first `client_id` (the consent recipe in [connect.md](./connect.md)) from a new address. The status is 200 and `client.name` is `Verify limits`. Then `$V mcp $RUN memory_status` still answers 200.
- **Sign-in cap.** Send `GET /login?return_to=%2Ftokens` from a new address each time until the first 429. Count the 302 answers. The 302 answers plus the earlier `/login` and `/oauth/consent` requests of the run add up to 100. The 429 has `Retry-After` with the seconds until 00:00 UTC and the body `This server accepts 100 new sign-in attempts per UTC day. Try again after 00:00 UTC.`
- **Owner exempt.** Sign a session cookie with `generateSignedCookie` from `hono/cookie` (run node in `packages/worker/`), the run's `COOKIE_SECRET` from `.verify-runs/<run>/.dev.vars`, the name `kioku_session` with `prefix: 'host'`, and the value `{"sid":"verify-session","githubId":1,"login":"verify","expiresAt":<now + 3600>}`. Do not print the secret. `GET /login?return_to=%2Fsettings%2Ftokens` with that cookie is 302 to `/settings/tokens`. Replace the cookie value in the evidence file with `<signed session cookie>`.

## Gotchas

- The reset at 00:00 UTC cannot be shown on a live run. `packages/worker/test/limits.test.ts` covers it with a fake clock. Report it as unverified here.
- The burst limit counts per minute. After a burst check, use another address, or wait for the next minute.
- A request with no `CF-Connecting-IP` header skips the burst limit. Only local and test requests have no header.
