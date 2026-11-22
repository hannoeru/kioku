# Deploy Kioku

`pnpm kioku init` deploys Kioku for you ([cli.md](cli.md)). This page lists what it does, so you can deploy by hand, connect Workers Builds yourself, or check a deploy.

## Requirements

- A Cloudflare account. The Workers Paid plan is recommended, because OAuth and Markdown parsing can go past the 10 ms CPU limit of the Free plan.
- Node 26 and pnpm. The repository pins Node in `mise.toml`.
- One GitHub App for sign-in and Git sync. It holds the callback URLs for local development and for production. It has the repository permission `contents: write` and the `push` event for Git sync ([sync.md](sync.md)). You install it only on your vault repositories, so the write access reaches only those. Sign-in does not use the permission: the Worker drops your GitHub user token right after `GET /user`.

## Manual steps

Kioku uses the [`cf` CLI](https://developers.cloudflare.com/cf/) and `packages/worker/cloudflare.config.ts`. Run the commands in `packages/worker/`. Sign in once with `pnpm exec cf auth login`.

1. **Choose the public origin.** Use your `workers.dev` URL (`https://kioku.<subdomain>.workers.dev`) or a custom domain, for example `https://kioku.example.com`. `cf build` and `cf deploy` read it from the `KIOKU_PUBLIC_ORIGIN` environment variable. They stop with an error when it is missing or is not an `https` origin with no path, so a build never ships `localhost`. `cf` does not read this variable from `.env` files, so set it in your shell. `pnpm dev` and the tests use `http://localhost:8788` and do not need it.

2. **Create the Vectorize index and its metadata indexes.** The metadata indexes must exist before the first vector is inserted:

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
   - For Git sync ([sync.md](sync.md)): Repository permissions, Contents: Read and write. Subscribe to events: Push. Webhook: Active, URL `<origin>/api/sync/github`. Sign-in does not need these, and `kioku sync init` can add them later.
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

## Deploy on every push (Workers Builds)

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

## Routes

These paths always go to the Worker: `/api/*`, `/mcp`, `/oauth/*`, `/authorize`, `/login`, `/recover` and `/.well-known/*` (`assets.runWorkerFirst` in `packages/worker/cloudflare.config.ts`). Every other page address gets the dashboard.

## Abuse limits

Some OAuth endpoints write to KV before anyone signs in. The Workers Free plan allows 1,000 KV writes a day, so Kioku limits these endpoints:

| Limit | Applies to | Value | Answer |
| --- | --- | --- | --- |
| Burst | `POST /oauth/register`, `/authorize`, `/login`, `/recover`, per client address and route | 10 requests in 60 seconds | `429` with `Retry-After: 60` |
| New clients | Dynamic Client Registration, all addresses together | 20 per UTC day | `429` with `{"error":"temporarily_unavailable"}` |
| Sign-in starts | `/authorize` and `/login` without a valid session cookie, all addresses together | 100 per UTC day | `429` with `Retry-After` until 00:00 UTC |

- `/mcp`, `/oauth/token` (code exchange and token refresh), `/api/context` and requests from a signed-in owner are never limited. A client that registered earlier keeps working when the cap is reached.
- The burst limit uses the Workers rate-limit binding. Its counts are approximate and apply separately in each Cloudflare location. The daily caps are strict, because one Durable Object (`DailyLimits`) counts them.
- When the sign-in cap is reached, you can still sign in from a browser that has a Kioku session, or with the break-glass sign-in at `/recover` ([operations.md](operations.md#recovery)). A session lasts 12 hours.
