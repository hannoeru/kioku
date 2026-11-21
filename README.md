# Kioku

Kioku (記憶, "memory") is a remote MCP memory server that you deploy to your own Cloudflare account. Claude, ChatGPT, Grok, Claude Code and other MCP clients connect to one endpoint and share one memory that they can search, read and edit.

Each note is Markdown with frontmatter. A SQLite Durable Object holds each vault and gives keyword search in English and Japanese. A Queue job copies every note to R2 as a Markdown file, so you can read or export your memory at any time.

> **Status:** early. Milestone M1 (the MVP) is complete and tested locally. Semantic search (M2) and the dashboard (M3) are not built yet. Expect breaking changes.

## Features

- **Seven MCP tools:** `memory_search`, `memory_read`, `memory_context`, `memory_write`, `memory_edit`, `memory_list` and `memory_forget`. Each tool returns `structuredContent` with an output schema.
- **Safe writes:** a write checks for duplicates first. A note replaces an older one only when the write asks for it. An edit needs the current version number, so two agents cannot overwrite each other without a warning.
- **History:** every change keeps a version and an audit row. Forget can archive a note or delete it, and a delete leaves a tombstone that blocks a re-import.
- **Secret scanning:** writes that contain API keys, tokens or private keys are rejected.
- **Japanese and English keyword search:** two SQLite FTS5 indexes (`porter unicode61` and `trigram`) fused with reciprocal rank fusion.
- **Markdown mirror in R2:** one file per note at `notes/<vault>/<path>.md`.
- **Sign-in with GitHub only:** OAuth 2.1 with Client ID Metadata Documents (CIMD) and Dynamic Client Registration as a fallback. Only the numeric GitHub user IDs on your allowlist can sign in.
- **Personal access tokens** for headless agents and scripts, and `GET /api/context` for a Claude Code `SessionStart` hook.
- **Abuse limits:** the OAuth endpoints that anyone can call have a burst limit per address and daily caps, so strangers cannot use up the KV write budget. See [Abuse limits](#abuse-limits).

## How it works

```
MCP client ──HTTPS + OAuth──▶ Worker ──RPC──▶ Vault Durable Object (SQLite, FTS5)
                               │                     │
                               │                     └─▶ Queue ──▶ consumer ──▶ R2 Markdown mirror
                               └─ KV (OAuth grants, personal access tokens)
```

One Worker does all the work. `@cloudflare/workers-oauth-provider` wraps it. `/mcp` uses `createMcpHandler` from the Agents SDK with MCP SDK v2. Hono serves the consent page, the GitHub callback and the token page.

## Requirements

- A Cloudflare account. The Workers Paid plan is recommended, because OAuth and Markdown parsing can go past the 10 ms CPU limit of the Free plan.
- Node 26 and pnpm. The repository pins Node in `mise.toml`.
- Two GitHub Apps with no permissions: one for local development and one for production.

## Run locally

1. Install the tools and the packages:

   ```sh
   mise install
   pnpm install
   ```

2. Create a GitHub App (GitHub, Settings, Developer settings, GitHub Apps, New GitHub App):
   - Callback URL: `http://localhost:8788/oauth/github/callback`
   - Webhook: off
   - Permissions: none

3. Copy `worker/.dev.vars.example` to `worker/.dev.vars` and fill it in:
   - `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` from the GitHub App.
   - `COOKIE_SECRET`: 32 or more random characters, for example from `openssl rand -base64 48`.
   - `ALLOWED_GITHUB_IDS`: your numeric GitHub user ID (`gh api user --jq .id`). Separate more IDs with commas.

4. Start the dev server:

   ```sh
   cd worker
   pnpm dev
   ```

5. Open http://localhost:8788/api/health. It must show `"trigram": true`.

6. Connect a client to `http://localhost:8788/mcp`, for example:

   ```sh
   claude mcp add --transport http kioku http://localhost:8788/mcp
   ```

   Use Chrome or Firefox for the sign-in page, because the session cookies use the `__Host-` prefix.

## Deploy

Run these commands in `worker/`.

Kioku uses the [`cf` CLI](https://developers.cloudflare.com/cf/) and `worker/cloudflare.config.ts`. Sign in once with `pnpm exec cf auth login`.

1. Create the resources that `cloudflare.config.ts` names:

   ```sh
   pnpm exec cf kv namespaces create --title kioku-oauth
   pnpm exec cf r2 buckets create --name kioku-mirror
   pnpm exec cf queues create --queue-name kioku-index
   pnpm exec cf vectorize create --name kioku-notes --index-config-dimensions 1024 --index-config-metric cosine
   pnpm exec cf vectorize metadata-index create kioku-notes --property-name type --index-type string
   pnpm exec cf vectorize metadata-index create kioku-notes --property-name status --index-type string
   pnpm exec cf vectorize metadata-index create kioku-notes --property-name path_prefix --index-type string
   ```

   Put the KV namespace `id` into the `OAUTH_KV` binding: `bindings.kv({ id: '<id>' })`. The Vectorize index is for M2, but the binding needs it now. Create the metadata indexes before any vector is inserted.

2. Choose your public origin, for example `https://kioku.example.com`. `cf build` and `cf deploy` use the `production` mode, which reads the origin from the `KIOKU_PUBLIC_ORIGIN` environment variable. The value must be an `https` origin with no path. They stop with an error when the variable is missing or invalid, so a build never ships `localhost`. Set the variable in your shell, because `cf` does not read it from `.env` files. `pnpm dev` and the tests use `http://localhost:8788` and do not need it.

3. Create a second GitHub App with the callback URL `https://<your-host>/oauth/github/callback`.

4. Put the production secrets in `worker/.env.secrets` in `.env` format, with the same names as `.dev.vars`. Git ignores the file.

5. Deploy with the secrets, then check `https://<your-host>/api/health`:

   ```sh
   KIOKU_PUBLIC_ORIGIN=https://kioku.example.com pnpm run deploy --secrets-file .env.secrets
   ```

   Later deploys keep the secrets, so `KIOKU_PUBLIC_ORIGIN=<origin> pnpm run deploy` is enough. Delete `.env.secrets` when you no longer need it. To change one secret, run `pnpm exec cf workers secrets update <NAME> --worker kioku --type secret_text --text '<value>'`.

Use only the `PUBLIC_ORIGIN` host. The `workers.dev` URL gets a different OAuth issuer, and `/mcp` refuses it.

The `BURST_LIMITER` rate-limit binding uses the namespace `1001`. Two bindings with the same namespace in one account share their counters, so change the value if another Worker in your account uses `1001`.

## Abuse limits

Some OAuth endpoints write to KV before anyone signs in. The Workers Free plan allows 1,000 KV writes a day, so Kioku limits these endpoints:

| Limit | Applies to | Value | Answer |
| --- | --- | --- | --- |
| Burst | `POST /oauth/register`, `/authorize`, `/login`, per client address and route | 10 requests in 60 seconds | `429` with `Retry-After: 60` |
| New clients | Dynamic Client Registration, all addresses together | 20 per UTC day | `429` with `{"error":"temporarily_unavailable"}` |
| Sign-in starts | `/authorize` and `/login` without a valid session cookie, all addresses together | 100 per UTC day | `429` with `Retry-After` until 00:00 UTC |

- `/mcp`, `/oauth/token` (code exchange and token refresh), `/api/context` and requests from a signed-in owner are never limited. A client that registered earlier keeps working when the cap is reached.
- The burst limit uses the Workers rate-limit binding. Its counts are approximate and apply separately in each Cloudflare location. The daily caps are strict, because one Durable Object (`DailyLimits`) counts them.
- When the sign-in cap is reached, you can still sign in from a browser that has a Kioku session. A session lasts 12 hours.

## Connect clients

- **claude.ai:** Settings, Connectors, Add custom connector, with the URL `https://<your-host>/mcp`.
- **ChatGPT:** turn on Developer mode, then create a connector with the same URL and OAuth.
- **Claude Code and scripts:** create a personal access token at `https://<your-host>/tokens`, then follow [docs/tokens.md](docs/tokens.md).

Ask the agent to call `whoami` to check the connection.

## Documentation

- [docs/tools.md](docs/tools.md): the tools, their arguments and output, the scopes and the server instructions.
- [docs/tokens.md](docs/tokens.md): personal access tokens, the context endpoint and the Claude Code hook.
- [docs/mirror-format.md](docs/mirror-format.md): the Markdown file format and the R2 layout.
- [docs/secret-scanning.md](docs/secret-scanning.md): the secret-scanning rules.
- [docs/spikes/](docs/spikes): the M0 findings for FTS5, Vectorize and OAuth.
- [CONTEXT.md](CONTEXT.md): the domain terms.

## Development

```sh
pnpm check   # lint, typecheck and tests
pnpm lint:fix
```

Tests run in workerd through `@cloudflare/vitest-plugin` and need no Cloudflare account. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
