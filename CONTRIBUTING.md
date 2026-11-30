# Contributing

Thank you for your interest in Kioku. The project is early, so open an issue before you start a large change. Everyone in the project follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Pull requests

- Fork the repository and make a branch from `main`.
- Keep one change in each pull request. The pull request template asks what changed, why, and how you checked it.
- `pnpm check` must pass.
- The owner (`.github/CODEOWNERS`) reviews and merges each pull request.

## Set up

```sh
mise install
pnpm install
pnpm check
```

`pnpm check` runs lint (Oxlint through Vite+, configured in the root `vite.config.ts`), typecheck and the tests. CI runs the same checks and a production build on every pull request. Tests run in workerd through `@cloudflare/vitest-plugin` and need no Cloudflare account.

## Run locally

1. Create a GitHub App (GitHub, Settings, Developer settings, GitHub Apps, New GitHub App) with the callback URL `http://localhost:8788/oauth/github/callback`. Add the production callback to the same app when you deploy. Clear Webhook, Active. The App needs no permissions ([docs/deploy.md](docs/deploy.md#manual-steps), step 2).

2. Copy `packages/worker/.dev.vars.example` to `packages/worker/.dev.vars` and fill it in:
   - `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` from the GitHub App.
   - `COOKIE_SECRET`: 32 or more random characters, for example from `openssl rand -base64 48`.
   - `ALLOWED_GITHUB_IDS`: your numeric GitHub user ID (`gh api user --jq .id`). Separate more IDs with commas.

3. Start the dev server:

   ```sh
   cd packages/worker
   pnpm dev
   ```

4. Open http://localhost:8788/api/health. It must show `"trigram": true`.

5. Connect a client to `http://localhost:8788/mcp`, for example `claude mcp add --transport http kioku http://localhost:8788/mcp`. Use Chrome or Firefox for the sign-in page, because the session cookies use the `__Host-` prefix and these browsers treat `http://localhost` as secure.

## How it fits together

```
MCP client ──HTTPS + OAuth──▶ Worker ──RPC──▶ Vault Durable Object (SQLite, FTS5, chunk vectors)
                               │                     │
                               │                     └─▶ Queue ──▶ consumer ──▶ R2 mirror, Workers AI embeddings
                               └─ KV (OAuth grants, personal access tokens)
```

One Worker does all the work. `@cloudflare/workers-oauth-provider` wraps it. `/mcp` uses `createMcpHandler` from MCP SDK v2 (`@modelcontextprotocol/server`). Hono serves the consent API, the GitHub callback and the REST API. The Worker also serves the dashboard as static assets, with the consent page and the break-glass sign-in page.

## Work on the dashboard

- The dashboard is Vue 3 with [Nuxt UI](https://ui.nuxt.com) 4 on Tailwind CSS 4, laid out like the Nuxt UI dashboard template. The theme uses teal as the primary color, neutral grays, a 2 px radius, the DM Sans font from Google Fonts and Tabler icons (`packages/dashboard/plugins.ts`, `packages/dashboard/src/main.css`).
- `pnpm dev` in `packages/worker/` serves the Worker and the dashboard from one Vite server on http://localhost:8788, with hot reload for `packages/dashboard/`.
- Vite builds the Worker and its assets from `packages/worker/`. So `packages/worker/vite.config.ts` adds the dashboard plugins from `packages/dashboard/plugins.ts`, and `packages/worker/index.html` loads `packages/dashboard/src/main.ts`. `pnpm build` puts the dashboard in the assets of the Build Output, and Workers Builds needs no extra step.
- Nuxt UI creates some `<style>` elements at runtime, and the Content-Security-Policy blocks them. `packages/dashboard/plugins.ts` turns these off at build time, and `src/main.css` defines the color variables instead. If a Nuxt UI update changes that code, the build stops with a message that names the patch to update.
- `pnpm --filter @kioku/dashboard typecheck` first writes declarations of the worker to `packages/worker/.cloudflare/dashboard-types/` for the API types from `packages/worker/src/api/v1/contract.ts`. Then a build without output writes `packages/dashboard/auto-imports.d.ts` and `packages/dashboard/components.d.ts` for the Nuxt UI components and composables, and `vue-tsc` runs. Git ignores these files. Run the typecheck once so that your editor finds the types.
- `pnpm --filter @kioku/dashboard test` runs the component tests in happy-dom against a fake API.
- The dashboard treats note text as untrusted. It builds the page from the Markdown syntax tree and never from an HTML string. `packages/dashboard/public/_headers` sets the Content-Security-Policy.

## Rules

- Use the terms in [CONTEXT.md](CONTEXT.md) in code, tests and docs.
- Pin each dependency to an exact version. Open an issue before you add a new dependency.
- Tests must not need a Cloudflare account or the network. Put Workers AI behind a small interface and use a fake in tests.
- Never commit secrets. Local secrets go in `packages/worker/.dev.vars`, which Git ignores.
- Write commit messages and pull request titles in the [Conventional Commits](https://www.conventionalcommits.org/) format.
- `packages/worker/cloudflare.config.ts` is the only Worker configuration. `pnpm typecheck` generates the `Env` types from it into `packages/worker/.cloudflare/types/`, which Git ignores.

[AGENTS.md](AGENTS.md) has the full conventions for people and coding agents.

## Security issues

Do not open a public issue for a security problem. See [SECURITY.md](SECURITY.md).
