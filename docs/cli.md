# The kioku CLI

The `kioku` CLI is in `packages/cli/`. It sets up Kioku in your Cloudflare account, downloads your memory, imports Markdown notes and writes the ChatGPT plugin. Run it from the root of a Kioku checkout:

```sh
pnpm kioku init
pnpm kioku export --origin https://kioku.example.com
pnpm kioku import ~/notes --origin https://kioku.example.com
```

`pnpm kioku` runs `packages/cli/src/index.ts` with Node 26, so you do not build the CLI first. `pnpm --filter @kioku/cli build` writes a bundled `packages/cli/dist/index.mjs`.

## kioku init

`kioku init` deploys `packages/worker/`, so it must run inside a Kioku checkout. It uses the `cf` CLI in `packages/worker/node_modules`. Before you start, run `pnpm install` and sign in with `pnpm --dir packages/worker exec cf auth login`.

| Flag | Effect |
| --- | --- |
| `--dry-run` | Runs only the read-only commands. Each command that changes something runs with `cf --dry-run` or is printed. No secret is printed. |
| `--yes` | Uses the defaults and asks no questions. A step that has no default stops with an error that names the flag to pass. |
| `--account <id>` | Selects the Cloudflare account. Without it, `kioku init` asks when `cf` can reach more than one account. |
| `--origin <origin>` | Sets the public origin. Without it, `kioku init` asks and offers the `workers.dev` URL as the default. |
| `--rotate-github` | Creates a new GitHub App even when the Worker has GitHub secrets. |
| `--builds` | Also connects Workers Builds (step 7). |

Each step checks what exists first and skips it. You can run `kioku init` again after an error.

1. **Account.** `cf auth whoami` gives the accounts. `kioku init` sets `CLOUDFLARE_ACCOUNT_ID` for each later `cf` command.
2. **Public origin.** The default is `https://kioku.<subdomain>.workers.dev`. `cf` has no command that returns the account subdomain, so `kioku init` reads it from the URL of a Worker in `cf workers list`. A new account has no Worker, so you type the origin. The origin must be an `https` origin with no path, which is the same rule as `packages/worker/cloudflare.config.ts`. If you use a custom domain, add it to the Worker in the dashboard. The check in step 6 fails until the domain points to the Worker.
3. **Vectorize.** `kioku init` creates the index `kioku-notes` (1024 dimensions, cosine) and the string metadata indexes `type`, `status` and `path_prefix` if they are missing. Then it runs `cf vectorize metadata-index list` every 2 seconds until all three are listed. It stops after 3 minutes.
4. **GitHub App.** `kioku init` reads the secret names with `cf workers secrets list --worker kioku`. If `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` exist, it skips this step, unless you pass `--rotate-github`. Otherwise it starts a page on `http://127.0.0.1:<random port>/` and prints its URL. It opens your browser only if you say yes. The page sends a [GitHub App manifest](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest) to GitHub. The App is private and has the callback URLs `<origin>/oauth/github/callback` and `http://localhost:8788/oauth/github/callback`. Kioku uses this one App for sign-in and for Git sync ([sync.md](sync.md)), so the App also has the repository permission `contents: read`, the `push` event and an active webhook at `<origin>/api/sync/github`. The read access reaches only the repositories where you install the App, and you install it only on your vault repositories. Sign-in does not use the permission: the Worker drops your GitHub user token right after `GET /user`. You click **Create GitHub App** once. GitHub sends you back to the local page with a code and the `state` value. `kioku init` refuses a wrong `state`. It exchanges the code at `POST /app-manifests/<code>/conversions` and keeps the client ID, the client secret, the App ID, the private key and the webhook secret. GitHub gives the key in PKCS#1 format, and the Worker can import only PKCS#8, so `kioku init` converts the key with `node:crypto`. The page waits for 15 minutes.
5. **Secrets and deploy.** `kioku init` makes `COOKIE_SECRET` from 48 random bytes. It gets `ALLOWED_GITHUB_IDS` from `gh api user` when the GitHub CLI is signed in, or it asks for the numeric ID. It writes only the missing secrets to a JSON file with mode `0600` in a new temporary directory and runs `cf deploy --secrets-file <file>` in `packages/worker/` with `KIOKU_PUBLIC_ORIGIN` set. It deletes the directory after the deploy, also when the deploy fails. If a deploy or the upload of the sync secrets fails, `kioku init` asks whether to try again with the same secrets in the same process, so you do not need a second GitHub App. With `--yes`, or when you answer no, it stops: the secrets of a new App exist only in memory, so the error names the App and the next step. If the deploy failed, delete the App on its settings page and run `kioku init` again. If only the sync secrets failed, generate a private key for the App and run `kioku sync init --private-key-file <key.pem>` ([sync.md](sync.md)). Step 4 prints the same hint when the Worker has `GITHUB_CLIENT_*` and no `GITHUB_SYNC_*` secrets. If no secret is missing, it runs `cf deploy` with no file. Secrets that exist on the Worker stay as they are. After the deploy, if step 4 made a new App, `kioku init` uploads `GITHUB_SYNC_APP_ID`, `GITHUB_SYNC_PRIVATE_KEY` and `GITHUB_SYNC_WEBHOOK_SECRET` with `cf workers secrets bulk-edit --file <0600 file>`. `cf deploy --secrets-file` cannot upload them, because it uploads only the secrets that the configuration declares, and the production configuration does not declare the optional sync secrets. `GITHUB_SYNC_REPOS` stays unset, so sync is off until you run `kioku sync init` ([sync.md](sync.md)). With `--rotate-github` and an existing `GITHUB_SYNC_REPOS`, `kioku init` prints the install URL of the new App, because the new App is not installed on the vault repositories yet.
6. **Check.** `kioku init` requests `<origin>/api/health` until it returns `"ok": true` and `"trigram": true` for every vault (for up to 3 minutes, because a new `workers.dev` name can take time), then checks that `POST <origin>/mcp` without a token returns `401`.
7. **Workers Builds** (`--builds`). If the Worker has a build configuration, `kioku init` skips this step. Otherwise it gets the repository and owner IDs with `gh api repos/{owner}/{repo}`. It uses the build token named `kioku build token` from `cf builds tokens list` if one exists. If not, it creates a Cloudflare API token named `kioku build token` in your profile with `cf user tokens create`. The token has two policies: Account Settings Read, Queues Write, Vectorize Write, Workers AI Write, Workers KV Storage Write, Workers R2 Storage Write and Workers Scripts Write on this account, and Memberships Read and User Details Read on your user (the ID comes from `cf user get`). `kioku init` finds the permission group IDs by name with `cf user tokens permission-groups list`. It registers the token with `cf builds tokens create --body @<0600 file>` and never prints the token value. If `cf user tokens create` fails, `kioku init` prints the same permissions and asks you to make the token in the dashboard and paste it. Your input is hidden, and `cf user tokens verify` finds the token ID. If Workers Builds does not register a new token, the error names the token ID so that you can delete it before you run `kioku init --builds` again. Then `kioku init` connects the repository and creates the build configuration with the settings in [deploy.md](deploy.md#deploy-on-every-push-workers-builds), with previews off. The repository connection needs the Cloudflare Workers and Pages GitHub App on the repository owner. If it is not installed, `kioku init` says how to install it.

### Where secrets go

No secret goes in a command argument. Secrets go to `cf` through a `0600` file that is deleted in a `finally` block (`--secrets-file`, `bulk-edit --file`, `--body @file`) or through the environment of the child process (`CLOUDFLARE_API_TOKEN` for `cf user tokens verify` after a paste). The value that `cf user tokens create` returns stays in memory until it goes into the `--body @file` of `cf builds tokens create`. `kioku init` replaces each secret in its output with `***`. `secrets.json` uses JSON, not `.env`, because `cf` expands `$VAR` in `.env` files.

## kioku export

```sh
KIOKU_TOKEN=kioku_pat_... pnpm kioku export --origin https://kioku.example.com [--vault personal] [--out backup.zip]
```

`kioku export` downloads `GET /api/export` with the personal access token in `KIOKU_TOKEN`. The token needs the `memory:read` scope. Without `--vault`, the server uses the first vault of the token. The CLI writes the zip with the file name that the server sends (`kioku-<vault>-<YYYY-MM-DD>.zip`) in the directory where you ran the command, or to `--out`. It does not overwrite a file. A `401` means that the server refused the token. Create a new one at `<origin>/settings/tokens`.

The zip holds `notes/<vault>/<path>.md` for each note in the mirror format ([mirror-format.md](mirror-format.md)) and `manifest.json`.

## kioku import

```sh
KIOKU_TOKEN=kioku_pat_... pnpm kioku import <folder|zip> --origin https://kioku.example.com [--vault personal] [--on-duplicate return|create] [--dry-run]
```

`kioku import` sends Markdown notes to `POST /api/import` with the personal access token in `KIOKU_TOKEN`. The token needs the `memory:write` scope. Without `--vault`, the server uses the first vault of the token.

The source is a folder or a zip file. In a folder, the CLI reads each `.md` file in all subfolders. It does not read `.git`, `.obsidian`, `.trash` and `node_modules`. It does not follow symbolic links: each link is skipped and reported. In a zip, it reads each `.md` entry, so a zip from `kioku export` imports directly. A file larger than 128 KiB or a file that is not UTF-8 is skipped and reported. The CLI stops the decompression of a zip entry at 128 KiB, so a small zip with a very large entry does not fill the memory. The CLI sends at most 50 files and 8 MiB of JSON in each request.

The server finds the format of each file from its frontmatter:

| Format | How the server finds it | What it keeps |
| --- | --- | --- |
| Kioku note file | The frontmatter has `id` and `version`. | All fields as they are: id, version, status, supersedes, superseded_by, pinned, source, created_at, updated_at and the extra frontmatter. The note gets one version row with its version number and an audit entry `import vN`. |
| basic-memory note | The frontmatter has `permalink`. | `title`, `type` and `tags` (a list or a comma-separated string). The permalink becomes the path when it is a valid Kioku path. Other keys go to the extra frontmatter, `permalink` included. |
| Obsidian or plain note | Any other file. | The title is the file name. The path is the folder and the file name as slugs, so `Kitchen/Pour Over.md` becomes `kitchen/pour-over`. `tags` lose their `#`. `aliases` and other keys go to the extra frontmatter. |

For basic-memory and Obsidian notes, the type maps to a Kioku note type. `meeting` becomes `event` and `todo` becomes `task`. Another unknown type becomes `note`, and the original value goes to `original_type` in the extra frontmatter. A key with the name of a Kioku field, such as `status`, gets the prefix `original_`. Observations, relations and `[[links]]` in the body work as in a note written by an agent ([mirror-format.md](mirror-format.md#body-syntax)).

These notes go through the normal write path. Kioku checks for duplicates by topic key, title and meaning. With `--on-duplicate return` (the default), a note that has a duplicate is skipped and reported with the duplicates. With `--on-duplicate create`, it is imported anyway.

Every format goes through the secret scan and the tombstone check. A file with a secret is skipped as `rejected`, and a file with the content of a deleted note is skipped as `tombstoned`. A Kioku note whose id exists is `unchanged` when it is equal, and skipped as `duplicate` when it is different. Import never rewrites a note. A Kioku note whose path another note uses is also skipped as `duplicate`. Thus you can run the same import again: the notes that came in are unchanged or duplicates.

At the end, the CLI prints the counts of created, unchanged and skipped notes, and the reason for each skipped file. If a request fails, the batches before it stay imported. Run the command again to continue.

`--dry-run` reads the files and prints each file with the format that it finds. It sends nothing, so it needs no token and no `--origin`. A file that the server cannot read, such as a file with broken YAML, appears only in the real import, as `invalid`.

An export imported into an empty vault gives the same export again. Each note file, its time in the zip and the manifest are the same, except `exported_at`.

## kioku sync init

`kioku sync init` connects a vault to a private GitHub repository for Git sync: each push to the repository updates the vault. It uses the GitHub App that `kioku init` made. [sync.md](sync.md) describes each step and flag.

## kioku plugin chatgpt

```sh
pnpm kioku plugin chatgpt --origin https://kioku.example.com [--out kioku-chatgpt-plugin]
```

`kioku plugin chatgpt` writes a plugin for the ChatGPT desktop app and Codex that connects to `<origin>/mcp`, as a local plugin marketplace. It needs no token and changes nothing in your accounts. [integrations.md](integrations.md#chatgpt-desktop-app-and-codex) shows how to install it.
