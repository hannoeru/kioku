# Deploy Kioku

`pnpm kioku init` deploys Kioku for you ([cli.md](cli.md)). This page lists what it does, so you can deploy by hand, connect Workers Builds yourself, or check a deploy.

## Requirements

- A Cloudflare account. The Workers Paid plan is recommended, because OAuth, Markdown parsing and search by meaning can go past the 10 ms CPU limit of the Free plan ([vectors.md](vectors.md#cost)).
- Node 26 and pnpm. The repository pins Node in `mise.toml`.
- One GitHub App for sign-in. It holds the callback URLs for local development and for production. It has no permissions, no events and no webhook. The Worker drops your GitHub user token right after `GET /user`.

## Manual steps

Kioku uses the [`cf` CLI](https://developers.cloudflare.com/cf/) and `packages/worker/cloudflare.config.ts`. Run the commands in `packages/worker/`. Sign in once with `pnpm exec cf auth login`.

1. **Choose the public origin.** Use your `workers.dev` URL (`https://kioku.<subdomain>.workers.dev`) or a custom domain, for example `https://kioku.example.com`. `cf build` and `cf deploy` read it from the `KIOKU_PUBLIC_ORIGIN` environment variable. They stop with an error when it is missing or is not an `https` origin with no path, so a build never ships `localhost`. `cf` does not read this variable from `.env` files, so set it in your shell. `pnpm dev` and the tests use `http://localhost:8788` and do not need it.

   You do not create the KV namespace, the R2 bucket `kioku-mirror` or the Queue `kioku-index`. `cf deploy` creates them on the first deploy, and later deploys reuse them.

2. **Create one GitHub App** at GitHub, Settings, Developer settings, GitHub Apps, New GitHub App:
   - Callback URLs: `<origin>/oauth/github/callback` and `http://localhost:8788/oauth/github/callback`. One app can hold both, so local development and production share it.
   - Installable: only on this account.
   - Webhook: clear Active. Leave every permission at No access. The GitHub backup needs one more permission later ([backups.md](backups.md#set-up-the-github-backup)).
   - Copy the Client ID and generate a client secret.

3. **Write the secrets** to a file outside the repository, in `.env` format:

   ```sh
   GITHUB_CLIENT_ID=<client id>
   GITHUB_CLIENT_SECRET=<client secret>
   COOKIE_SECRET=<32 or more random characters, for example from openssl rand -base64 48>
   ALLOWED_GITHUB_IDS=<your numeric GitHub user ID, from gh api user --jq .id>
   ```

4. **Deploy**, then delete the secrets file:

   ```sh
   KIOKU_PUBLIC_ORIGIN=https://kioku.example.com pnpm run deploy --secrets-file /path/to/secrets.env
   ```

   Later deploys keep the secrets. To change one secret, run `pnpm exec cf workers secrets update <NAME> --worker kioku --type secret_text --text '<value>'`.

   `cf deploy` requires each declared secret to exist, and `cf` reads only declared secrets from `.dev.vars`. The production configuration leaves `BREAK_GLASS_TOKEN`, `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` for you to set with `cf workers secrets update` when you need them.

5. **Check the deploy.** `<origin>/api/health` must return `"ok": true` with `"trigram": true`, which proves that the production SQLite has the trigram tokenizer. `POST <origin>/mcp` without a token must return `401`.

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
- The build token needs Workers Scripts, Workers KV Storage, Workers R2 Storage, Queues and Workers AI write access and Account Settings read on the account, plus Memberships read and User Details read on your user.
- Secrets stay on the Worker. Builds do not need them.

The same setup works from the terminal with `cf user tokens create`, `cf builds tokens create` and `cf builds workers create --body '<json>'`. Run `cf schema builds workers create` for the request shape. In the request, each build variable is an object, `{"value": "...", "is_secret": false}`.

## Smoke check

The workflow `.github/workflows/smoke.yml` checks production after each push to `main`, every 6 hours, and when you start it by hand. It reads the origin from the repository variable `KIOKU_ORIGIN` and needs no secret. Set the variable once:

```sh
gh variable set KIOKU_ORIGIN --body https://kioku.example.com
```

The workflow does these checks in sequence:

1. On a push, it waits until the Workers Builds check of that commit is complete, and fails if the deploy did not succeed. The wait stops after 20 minutes.
2. `GET <origin>/api/health` returns `"ok": true`. It tries again until the check passes, for at most 5 minutes.
3. `POST <origin>/mcp` without a token returns `401`.
4. `GET <origin>/.well-known/oauth-authorization-server` returns `<origin>` as the issuer.

A failed run sends the GitHub notice for failed workflow runs.

## Cron trigger

The Worker has one cron trigger, `*/15 * * * *` (`triggers` in `packages/worker/cloudflare.config.ts`). `cf deploy` sets it, and it replaces the cron trigger of an earlier deploy. Each tick makes one Durable Object call to ask if the nightly job is due at the backup time that the owner sets on the Backups page, so the Worker gets 96 scheduled invocations each day and one of them runs the nightly job ([operations.md](operations.md#schedule)). Do not change the interval: the backup time is in steps of 15 minutes, and a longer interval runs the job late.

## Placement

The Worker uses [Smart Placement](https://developers.cloudflare.com/workers/configuration/placement/) (`placement: { mode: 'smart' }` in `packages/worker/cloudflare.config.ts`). Most requests make several calls to the vault Durable Object, which has the location hint `apac`, so Cloudflare can run the Worker near it instead of near the client. Static dashboard assets do not run the Worker, so placement does not change them. Cloudflare needs some traffic before it moves the Worker.

## Durable Object classes

`exports` in `packages/worker/cloudflare.config.ts` declares each Durable Object class, and each deploy reconciles it with the namespaces that exist ([Durable Object class exports](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/)). To delete a class, remove it from the code and its binding, and change its entry to `exports.durableObject({ state: 'deleted' })`. The next deploy deletes the namespace and all of its data, with no prompt. A namespace with no entry fails the deploy with `orphaned_provisioned_namespace`. When the deploy output lists the entry under "Safe to remove from `exports`", remove it.

The entry `VaultRegistry` is such a tombstone.

## Routes

These paths always go to the Worker: `/api/*`, `/mcp`, `/oauth/*`, `/login`, `/.well-known/*`, `/setup`, `/setup/*` and `/llms.txt` (`assets.runWorkerFirst` in `packages/worker/cloudflare.config.ts`). `/setup` and `/setup/*` serve the setup guide and the agent pages as Markdown. `/llms.txt` is a short Markdown index of them, the MCP address and the tools. Every other page address gets the dashboard. The consent page at `/authorize`, the break-glass sign-in at `/recover`, the sign-in page at `/sign-in` and the sign-in error page at `/sign-in-error` work without a session. The consent and break-glass pages use the Worker routes `/oauth/consent` and `/api/recover`. The `_headers` file of the dashboard (`packages/dashboard/public/_headers`) gives every page `frame-ancestors 'none'` and `X-Frame-Options: DENY`, so no other site can frame them.

## Abuse limits

Some OAuth endpoints write to KV before anyone signs in. The Workers Free plan allows 1,000 KV writes a day, so Kioku limits these endpoints:

| Limit | Applies to | Value | Answer |
| --- | --- | --- | --- |
| Burst | `POST /oauth/register`, `/oauth/consent`, `/login`, `POST /api/recover`, `GET /api/health`, per client address and route | 10 requests in 60 seconds | `429` with `Retry-After: 60` |
| New clients | Dynamic Client Registration, all addresses together | 20 per UTC day | `429` with `{"error":"temporarily_unavailable"}` |
| Sign-in starts | `/oauth/consent` and `/login` without a valid session cookie, all addresses together | 100 per UTC day | `429` with `Retry-After` until 00:00 UTC |

- `/mcp`, `/oauth/token` (code exchange and token refresh), `/api/context` and requests from a signed-in owner are never limited. A client that registered earlier keeps working when the cap is reached.
- The burst limit uses the Workers rate-limit binding. Its counts are approximate and apply separately in each Cloudflare location. The daily caps are strict, because one Durable Object (`DailyLimits`) counts them.
- When the sign-in cap is reached, you can still sign in from a browser that has a Kioku session, or with the break-glass sign-in at `/recover` ([operations.md](operations.md#recovery)). GitHub sessions use a 14-day sliding window and expire at most 30 days after sign-in. Break-glass sessions expire after a fixed 12 hours.
