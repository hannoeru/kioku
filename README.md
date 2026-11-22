<h1 align="center">🧠 Kioku</h1>

<p align="center">記憶 · One shared, searchable memory for all your AI tools, self-hosted on Cloudflare.</p>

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

One Worker does all the work. `@cloudflare/workers-oauth-provider` wraps it. `/mcp` uses `createMcpHandler` from the Agents SDK with MCP SDK v2. Hono serves the consent page and the GitHub callback. The Worker also serves the dashboard as static assets.

## Requirements

- A Cloudflare account. The Workers Paid plan is recommended, because OAuth and Markdown parsing can go past the 10 ms CPU limit of the Free plan.
- Node 26 and pnpm. The repository pins Node in `mise.toml`.
- One GitHub App for sign-in and Git sync. It holds the callback URLs for local development and for production. It has the repository permission `contents: write` and the `push` event for Git sync ([docs/sync.md](docs/sync.md)). You install it only on your vault repositories, so the write access reaches only those. Sign-in does not use the permission: the Worker drops your GitHub user token right after `GET /user`.

## Run locally

1. Install the tools and the packages:

   ```sh
   mise install
   pnpm install
   ```

2. Create a GitHub App (GitHub, Settings, Developer settings, GitHub Apps, New GitHub App):
   - Callback URL: `http://localhost:8788/oauth/github/callback`. Add the production callback to the same app when you deploy.
   - Webhook and permissions: as in [Manual steps](#manual-steps), step 3. Sign-in works without them, and Git sync needs them.

3. Copy `packages/worker/.dev.vars.example` to `packages/worker/.dev.vars` and fill it in:
   - `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` from the GitHub App.
   - `COOKIE_SECRET`: 32 or more random characters, for example from `openssl rand -base64 48`.
   - `ALLOWED_GITHUB_IDS`: your numeric GitHub user ID (`gh api user --jq .id`). Separate more IDs with commas.

4. Start the dev server:

   ```sh
   cd packages/worker
   pnpm dev
   ```

5. Open http://localhost:8788/api/health. Each vault must show `"trigram": true`.

6. Connect a client to `http://localhost:8788/mcp`, for example:

   ```sh
   claude mcp add --transport http kioku http://localhost:8788/mcp
   ```

   Use Chrome or Firefox for the sign-in page, because the session cookies use the `__Host-` prefix.

## Deploy

### With `kioku init`

Run these commands from the repository root:

```sh
mise install
pnpm install
pnpm --dir worker exec cf auth login
pnpm kioku init
```

`kioku init` does the manual steps below in order. It asks for the Cloudflare account and the public origin, creates the Vectorize index, opens a page that creates the GitHub App (you click once on GitHub), uploads the secrets with the first deploy and checks the result. If you run it again, it skips each part that exists. Use `pnpm kioku init --dry-run` to see each command before it changes your account. To also deploy on each push, add `--builds`. [docs/cli.md](docs/cli.md) describes each step and flag.

### Manual steps

Use these steps if you cannot use `kioku init`, or to see what it does. Kioku uses the [`cf` CLI](https://developers.cloudflare.com/cf/) and `packages/worker/cloudflare.config.ts`. Run the commands in `packages/worker/`. Sign in once with `pnpm exec cf auth login`.

1. **Choose the public origin.** Use your `workers.dev` URL (`https://kioku.<subdomain>.workers.dev`) or a custom domain, for example `https://kioku.example.com`. `cf build` and `cf deploy` read it from the `KIOKU_PUBLIC_ORIGIN` environment variable. They stop with an error when it is missing or is not an `https` origin with no path, so a build never ships `localhost`. `cf` does not read this variable from `.env` files, so set it in your shell. `pnpm dev` and the tests use `http://localhost:8788` and do not need it.

2. **Create the Vectorize index and its metadata indexes.** M2 uses the index, but the binding needs it now. The metadata indexes must exist before the first vector is inserted:

   ```sh
   pnpm exec cf vectorize create --name kioku-notes --index-config-dimensions 1024 --index-config-metric cosine
   pnpm exec cf vectorize metadata-index create kioku-notes --property-name type --index-type string
   pnpm exec cf vectorize metadata-index create kioku-notes --property-name status --index-type string
   pnpm exec cf vectorize metadata-index create kioku-notes --property-name path_prefix --index-type string
   ```

   Metadata indexes are created in the background. Run `pnpm exec cf vectorize metadata-index list --index-name kioku-notes` until it lists all three.

   You do not create the KV namespace, the R2 bucket `kioku-mirror` or the Queue `kioku-index`. `cf deploy` creates them on the first deploy, and later deploys reuse them.

3. **Create one GitHub App** at GitHub, Settings, Developer settings, GitHub Apps, New GitHub App:
   - Callback URLs: `<origin>/oauth/github/callback` and `http://localhost:8788/oauth/github/callback`. One app can hold both, so local development and production share it.
   - Installable: only on this account.
   - For Git sync ([docs/sync.md](docs/sync.md)): Repository permissions, Contents: Read and write. Subscribe to events: Push. Webhook: Active, URL `<origin>/api/sync/github`. Sign-in does not need these, and `kioku sync init` can add them later.
   - Copy the Client ID and generate a client secret. For Git sync, also generate a private key; `kioku sync init --private-key-file` uses it.

4. **Write the secrets** to a file outside the repository, in `.env` format:

   ```sh
   GITHUB_CLIENT_ID=<client id>
   GITHUB_CLIENT_SECRET=<client secret>
   COOKIE_SECRET=<32 or more random characters, for example from openssl rand -base64 48>
   ALLOWED_GITHUB_IDS=<your numeric GitHub user ID, from gh api user --jq .id>
   ```

5. **Deploy**, then delete the secrets file:

   ```sh
   KIOKU_PUBLIC_ORIGIN=https://kioku.example.com pnpm run deploy --secrets-file /path/to/secrets.env
   ```

   Later deploys keep the secrets. To change one secret, run `pnpm exec cf workers secrets update <NAME> --worker kioku --type secret_text --text '<value>'`.

6. **Check the deploy.** `<origin>/api/health` must return `"ok": true` with `"trigram": true` for each vault, which proves that the production SQLite has the trigram tokenizer. `POST <origin>/mcp` without a token must return `401`.

If you add a custom domain, use only the host in `KIOKU_PUBLIC_ORIGIN`. Any other host, including the `workers.dev` URL, gets a different OAuth issuer, and `/mcp` refuses it.

The `BURST_LIMITER` rate-limit binding uses the namespace `1001`. Two bindings with the same namespace in one account share their counters, so change the value if another Worker in your account uses `1001`.

### Deploy on every push (Workers Builds)

After the first deploy, you can connect the repository so that each push to `main` builds and deploys the Worker. `pnpm kioku init --builds` does this for you. To do it by hand, in the Cloudflare dashboard, open Workers, `kioku`, Settings, Builds, and connect your GitHub repository with these settings:

| Setting | Value |
| --- | --- |
| Branch | `main` |
| Root directory | `/` |
| Build command | `pnpm --filter @kioku/worker exec cf build` |
| Deploy command | `pnpm --filter @kioku/worker exec cf deploy` |
| Build variables | `KIOKU_PUBLIC_ORIGIN=<origin>`, `NODE_VERSION=26` |
| Previews | Off |

- The build image reads pnpm's version from `packageManager` in `package.json`, so you do not set it.
- Keep previews off. A preview runs on another host, and OAuth refuses it.
- The build token needs Workers Scripts, Workers KV Storage, Workers R2 Storage, Queues, Vectorize and Workers AI write access and Account Settings read on the account, plus Memberships read and User Details read on your user.
- Secrets stay on the Worker. Builds do not need them.

The same setup works from the terminal with `cf user tokens create`, `cf builds tokens create` and `cf builds workers create --body '<json>'`. Run `cf schema builds workers create` for the request shape. In the request, each build variable is an object, `{"value": "...", "is_secret": false}`.

## Dashboard

The same Worker serves a dashboard on your origin. Open `https://<host>/` and sign in with GitHub. Without a session, the dashboard sends you to the sign-in page and back.

![The Kioku dashboard: the notes list beside an open note](docs/assets/dashboard.png)

Use the dashboard to review and correct memory:

- **Notes** (`/vaults/<vault>/notes`). Filter the list by type, status and folder, and sort it. Choose a note to open it beside the list. On a narrow screen the note fills the page. The note has three tabs: Read shows the text with its links, and marks a link to a note that does not exist yet. Edit changes the note. If an agent changed it while you edited, the dashboard shows the current text, a diff and the fields that each side changed. You choose which text to keep. "Save my version" saves only your changes and keeps the other changes of the new version. The dashboard asks before it leaves an edit with unsaved changes. History compares any two versions and restores an old one.
- **Archive or delete** a note from its panel. After a delete, the dashboard shows until when backup copies remain.
- **Search** with ⌘K (Ctrl+K on Windows and Linux) from any page, or open the search page (`/vaults/<vault>/search`) for the search mode and filters. The search page shows which mode answered.
- **Activity** (`/vaults/<vault>/activity`) is the audit log. **Health** (`/vaults/<vault>/health`) is the drift report of the nightly reconcile job.
- **Session.** Sign out from the menu under your name. If the session ends before you save, the dashboard keeps the page and your changes, and shows a link that opens the sign-in in a new tab. Then save again.
- **Settings** has four pages: Vaults (`/settings/vaults`) lists the vaults, creates one and sets the default (a vault cannot be deleted yet), Tokens (`/settings/tokens`) creates and revokes personal access tokens and shows a new token only once, Connected clients (`/settings/clients`) revokes an app such as Claude or ChatGPT, and Export (`/settings/export`) downloads a vault as a zip.

The dashboard treats note text as untrusted. It builds the page from the Markdown syntax tree and never from an HTML string. It shows raw HTML as text, opens only web and mail links, and never loads images from notes. `packages/dashboard/public/_headers` sets a Content-Security-Policy that allows scripts, styles, images, fonts and requests only from your origin. The dashboard bundles its icons and uses system fonts, so it loads nothing from another host.

These paths always go to the Worker: `/api/*`, `/mcp`, `/oauth/*`, `/authorize`, `/login` and `/.well-known/*` (`assets.runWorkerFirst` in `packages/worker/cloudflare.config.ts`). Every other page address gets the dashboard.

### Work on the dashboard

- The dashboard is Vue 3 with [Nuxt UI](https://ui.nuxt.com) 4 on Tailwind CSS 4, laid out like the Nuxt UI dashboard template. The theme uses teal as the primary color, neutral grays, a 2 px radius and Pixelarticons icons (`packages/dashboard/plugins.ts`, `packages/dashboard/src/main.css`).
- `pnpm dev` in `packages/worker/` serves the Worker and the dashboard from one Vite server on http://localhost:8788, with hot reload for `packages/dashboard/`. Sign in at http://localhost:8788/ as in [Run locally](#run-locally). The session cookie has the `__Host-` prefix, so it needs a secure context. Chrome and Firefox treat `http://localhost` as secure, so use one of them.
- Vite builds the Worker and its assets from `packages/worker/`. So `packages/worker/vite.config.ts` adds the dashboard plugins from `packages/dashboard/plugins.ts`, and `packages/worker/index.html` loads `packages/dashboard/src/main.ts`. `pnpm build` puts the dashboard in the assets of the Build Output, and Workers Builds needs no extra step.
- Nuxt UI creates some `<style>` elements at runtime, and the Content-Security-Policy blocks them. `packages/dashboard/plugins.ts` turns these off at build time, and `src/main.css` defines the color variables instead. If a Nuxt UI update changes that code, the build stops with a message that names the patch to update.
- `pnpm --filter @kioku/dashboard typecheck` first writes declarations of the worker to `packages/worker/.cloudflare/dashboard-types/` for the API types from `packages/worker/src/api/v1/contract.ts`. Then a build without output writes `packages/dashboard/auto-imports.d.ts` and `packages/dashboard/components.d.ts` for the Nuxt UI components and composables, and `vue-tsc` runs. Git ignores these files. Run the typecheck once so that your editor finds the types.
- `pnpm --filter @kioku/dashboard test` runs the component tests in happy-dom against a fake API.

## Abuse limits

Some OAuth endpoints write to KV before anyone signs in. The Workers Free plan allows 1,000 KV writes a day, so Kioku limits these endpoints:

| Limit | Applies to | Value | Answer |
| --- | --- | --- | --- |
| Burst | `POST /oauth/register`, `/authorize`, `/login`, `/recover`, per client address and route | 10 requests in 60 seconds | `429` with `Retry-After: 60` |
| New clients | Dynamic Client Registration, all addresses together | 20 per UTC day | `429` with `{"error":"temporarily_unavailable"}` |
| Sign-in starts | `/authorize` and `/login` without a valid session cookie, all addresses together | 100 per UTC day | `429` with `Retry-After` until 00:00 UTC |

- `/mcp`, `/oauth/token` (code exchange and token refresh), `/api/context` and requests from a signed-in owner are never limited. A client that registered earlier keeps working when the cap is reached.
- The burst limit uses the Workers rate-limit binding. Its counts are approximate and apply separately in each Cloudflare location. The daily caps are strict, because one Durable Object (`DailyLimits`) counts them.
- When the sign-in cap is reached, you can still sign in from a browser that has a Kioku session, or with the break-glass sign-in at `/recover`. A session lasts 12 hours.

## Connect clients

- **claude.ai:** Settings, Connectors, Add custom connector, with the URL `https://<your-host>/mcp`.
- **ChatGPT:** turn on Developer mode, then create a connector with the same URL and OAuth.
- **Pi:** add `{"url": "<origin>/mcp", "oauth": {"clientRegistration": "cimd", "scope": "memory:read memory:write"}}` as `kioku` under `mcpServers` in `~/.pi/agent/mcp.json`, then run `pi mcp login kioku`. Without `scope`, Pi asks only for `memory:read`.
- **Claude Code and scripts:** create a personal access token at `https://<your-host>/settings/tokens`, then follow [docs/tokens.md](docs/tokens.md).

Ask the agent to call `whoami` to check the connection.

## Documentation

- [docs/tools.md](docs/tools.md): the tools, their arguments and output, the scopes and the server instructions.
- [docs/tokens.md](docs/tokens.md): personal access tokens, the context endpoint and the Claude Code hook.
- [docs/cli.md](docs/cli.md): `kioku init` and `kioku export`.
- [docs/mirror-format.md](docs/mirror-format.md): the Markdown file format and the R2 layout.
- [docs/vectors.md](docs/vectors.md): chunks, the embedded text, vector metadata and `POST /api/reindex`.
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
