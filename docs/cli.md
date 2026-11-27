# The kioku CLI

The `kioku` CLI is in `packages/cli/`. It sets up Kioku in your Cloudflare account, lets an agent with a shell search and read your memory, keeps local folders in step as collections, downloads your memory, imports Markdown notes and writes the ChatGPT plugin. Run it from the root of a Kioku checkout:

```sh
pnpm kioku init
pnpm kioku search "primary store"
pnpm kioku collection add ~/notes --name notes
pnpm kioku export
pnpm kioku import ~/notes
```

`pnpm kioku` runs `packages/cli/src/index.ts` with Node 26, so you do not build the CLI first. `pnpm --filter @kioku/cli build` writes a bundled `packages/cli/dist/index.mjs`.

## Origin and token

Every command that talks to a running Kioku (`search`, `get`, `status`, `collection`, `export` and `import`) uses one rule:

- **Origin:** `--origin <origin>`, else the `KIOKU_ORIGIN` environment variable. The origin is an `https` origin with no path, such as `https://kioku.example.com`. `http` is allowed only for `localhost`.
- **Token:** the `KIOKU_TOKEN` environment variable, a personal access token (`kioku_pat_…`, [tokens.md](tokens.md)). The CLI never takes a token as an argument, and it replaces the token with `***` in its output. `search`, `get`, `status` and `export` need `memory:read`. `collection sync` and `remove`, and `import`, need `memory:write`. `collection add` needs `memory:admin`, because it creates the collection or changes its description; a later `collection sync` with the same description needs only `memory:write`. The token must be bound to each vault that you use.

```sh
export KIOKU_ORIGIN=https://kioku.example.com
export KIOKU_TOKEN=kioku_pat_...
```

A command prints its result on stdout. On an error it prints the message on stderr and exits with code 1.

## kioku search

```sh
pnpm kioku search <query> [--vault <v> | --vaults <v1,v2|*>] [--path-prefix <p>] [--type <t>]... [--tag <t>]... [-n <limit>] [--json | --files]
pnpm kioku search --lex <keywords> [--vec <question>] [--hyde <passage>]... [same filters]
```

`kioku search` calls the MCP tool `memory_search` ([tools.md](tools.md)) with a plain query or with typed searches:

- `<query>` is a plain query: Kioku runs keyword search and search by meaning on it.
- `--lex`, `--vec` and `--hyde` are typed searches. You can repeat each one. The CLI sends them as `searches` in the order of the command line, so the first one counts double. With typed searches, do not give a plain query. `--lex` accepts `"exact phrase"`, `-term`, `-"phrase"` and `prefix*`. Use `--lex=-term` when the value starts with `-`.
- `--vault` searches one vault. `--vaults` searches several, comma-separated, or `*` for every vault of the token. Without them, Kioku uses the first vault of the token.
- `--path-prefix`, `--type` and `--tag` become `filters.path_prefix`, `filters.type` and `filters.tags`. You can repeat `--type` (any type matches) and `--tag` (every tag must match). `--path-prefix <collection>/` searches one collection.
- `-n` or `--limit` sets the number of results, from 1 to 50. The default is 10.

The output is the text of the tool: one line for each hit with its `memory://` URL, ID, score and line, then the snippet. `--json` prints the tool's `structuredContent`. `--files` prints only one `memory://` URL for each hit, with the body line of the snippet, such as `memory://personal/decision/primary-store:3`. You can give that line to `kioku get`.

## kioku get

```sh
pnpm kioku get <id|path|memory://url>[:<from_line>[:<max_lines>]] [--version <n>] [--vault <v>] [--json]
pnpm kioku get <id|path|memory://url>... [--version <n>] [--vault <v>] [--json]
pnpm kioku get --glob <pattern> [--max-bytes <n>] [--vault <v>] [--json]
```

`kioku get` calls the MCP tool `memory_read` one time. Each note is a note ID, a path such as `decision/primary-store`, or a `memory://<vault>/<path>` URL. Give several notes to read them in one call, for example the lines of `kioku search --files` without their line suffix. A suffix `:<from_line>` reads from that body line, and `:<max_lines>` reads at most that many lines, so `kioku get memory://personal/decision/primary-store:3:20` reads lines 3 to 22. A line range is possible only with one note. When all notes are `memory://` URLs of one vault, the call reads from that vault; `--vault` sets the vault for IDs and paths. `--version` reads that version of each note.

`--glob` reads every active note whose path matches the pattern, such as `projects/kioku/**`, in path order. `--max-bytes` sets the byte budget for all bodies together (1,000 to 1,000,000). The result lists the paths that did not fit.

The output is the text of the tool, with each note between the markers of retrieved note text. `--json` prints the tool's `structuredContent`. If no note exists, the CLI exits with code 1. If only some notes exist, the CLI prints them, writes the line `Not found in <vault>: <refs>` to stderr and exits with code 0. A glob that matches nothing is not an error.

## kioku status

```sh
pnpm kioku status [--json]
```

`kioku status` calls the MCP tool `memory_status`. It prints the user, the scopes of the token and, for each vault of the token, the description, the note counts, the notes that wait for vectors and the collections. `--json` prints the tool's `structuredContent`.

## kioku collection

A collection is a folder of Markdown files that you own outside Kioku. Kioku keeps a read-only copy of it in one vault, so every agent can search and read it. Each file becomes a note with the path `<collection>/<file path without .md>`. To change a note of a collection, change the file and run `kioku collection sync`. [collections.md](collections.md) describes the server side.

```sh
pnpm kioku collection add <dir> --name <name> [--vault <v>] [--description <text>] [--glob <pattern>]
pnpm kioku collection list [--json]
pnpm kioku collection sync [<name>...]
pnpm kioku collection remove <name>
```

### The configuration file

The CLI keeps the collections of this computer in one JSON file: `$XDG_CONFIG_HOME/kioku/collections.json`, or `~/.config/kioku/collections.json` when `XDG_CONFIG_HOME` is not set. The file holds no secret:

```json
{
  "collections": [
    {
      "name": "notes",
      "vault": "personal",
      "origin": "https://kioku.example.com",
      "dir": "/Users/me/notes",
      "glob": "**/*.md",
      "description": "My research notes"
    }
  ]
}
```

The CLI checks the file each time it reads it. If the file is not valid, the command stops and names the file and each wrong field. `dir` must be an absolute path. Each collection keeps the origin that it was added with; `--origin` and `KIOKU_ORIGIN` are used only by `collection add`.

### collection add

`collection add` checks the name and the description, finds the vault, creates or updates the collection on the server, writes the configuration file and then syncs the collection.

- `--name`: 1 to 64 lowercase letters, digits and `-`, and the first character is a letter or a digit. One collection is one top-level folder of the vault. The server refuses the name when active notes of agents use that folder.
- `--vault`: the vault of the collection. Without it, the CLI uses the first vault of the token (from `memory_status`).
- `--description`: one line of at most 200 characters that tells agents what the collection holds. `memory_status` and the server instructions show it.
- `--glob`: the files to sync, relative to the folder. The default is `**/*.md`. Only `.md` files are synced.

Run `collection add` again with the same name to change the folder, the description or the glob. The next sync archives the notes of files that are no longer in the collection. A collection with the same name in another vault or at another origin is refused: remove it first.

### collection sync

`collection sync` syncs each collection in the configuration file, or only the named ones:

1. It walks the folder in the same way as `kioku import`: it skips folders whose name starts with `.` and `node_modules`, and it does not follow symbolic links. It keeps the files that match the glob and computes the SHA-256 of the UTF-8 text of each file (a byte order mark at the start is not part of the text).
2. It sends `PUT /api/collections/<name>` with the description, then `POST /api/collections/<name>/plan` with the path and the SHA-256 of each file. The server returns the files that are new or changed (`upload`) and the files that it knows and that are no longer in the folder (`remove`).
3. It uploads the `upload` files to `POST /api/collections/<name>/files`, at most 50 files and 8 MiB of JSON in each request.
4. It sends the `remove` list to `POST /api/collections/<name>/remove`, at most 1,000 paths in each request. The server archives those notes.
5. It prints the counts of created, updated, unchanged, refused and archived notes, and the reason for each refused file.

A file is refused when the server refuses it (for example, the body is larger than 512 KB or it contains a secret), when it is not UTF-8 text, when it is larger than 1 MiB, or when it is a symbolic link. A collection holds at most 10,000 files. Each step can run again, so after an error you run `collection sync` again. A second sync with no changed files sends only the `PUT` and the plan.

### collection list

`collection list` prints each collection in the configuration file with its vault, origin, folder and glob, and the file count and last sync time from `GET /api/collections`. A collection that is not on the server shows "not on the server". `--json` prints `{ collections: [...] }` with the fields of the configuration file and `files` and `updated_at` from the server (`null` when the server does not know the collection).

### collection remove

`collection remove <name>` sends `DELETE /api/collections/<name>`: the server archives every note of the collection and deletes the collection. Then the CLI removes the collection from the configuration file. If the server answers 404 (the collection was deleted from another computer, or the vault is new), the CLI still removes it from the configuration file. Your files do not change.

## kioku init

`kioku init` deploys `packages/worker/`, so it must run inside a Kioku checkout. It uses the `cf` CLI in `packages/worker/node_modules`. Before you start, run `pnpm install` and sign in with `pnpm --dir packages/worker exec cf auth login`.

| Flag | Effect |
| --- | --- |
| `--dry-run` | Runs only the read-only commands. Each command that changes something runs with `cf --dry-run` or is printed. No secret is printed. |
| `--yes` | Uses the defaults and asks no questions. A step that has no default stops with an error that names the flag to pass. |
| `--account <id>` | Selects the Cloudflare account. Without it, `kioku init` asks when `cf` can reach more than one account. |
| `--origin <origin>` | Sets the public origin. Without it, `kioku init` asks and offers the `workers.dev` URL as the default. |
| `--rotate-github` | Creates a new GitHub App even when the Worker has GitHub secrets. |
| `--builds` | Also connects Workers Builds (step 6). |

Each step checks what exists first and skips it. You can run `kioku init` again after an error.

1. **Account.** `cf auth whoami` gives the accounts. `kioku init` sets `CLOUDFLARE_ACCOUNT_ID` for each later `cf` command.
2. **Public origin.** The default is `https://kioku.<subdomain>.workers.dev`. `cf` has no command that returns the account subdomain, so `kioku init` reads it from the URL of a Worker in `cf workers list`. A new account has no Worker, so you type the origin. The origin must be an `https` origin with no path, which is the same rule as `packages/worker/cloudflare.config.ts`. If you use a custom domain, add it to the Worker in the dashboard. The check in step 5 fails until the domain points to the Worker.
3. **GitHub App.** `kioku init` reads the secret names with `cf workers secrets list --worker kioku`. If `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` exist, it skips this step, unless you pass `--rotate-github`. Otherwise it starts a page on `http://127.0.0.1:<random port>/` and prints its URL. It opens your browser only if you say yes. The page sends a [GitHub App manifest](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest) to GitHub. The App is private and has the callback URLs `<origin>/oauth/github/callback` and `http://localhost:8788/oauth/github/callback`. The App is only for sign-in: it has no permissions, no events and no webhook. The Worker drops your GitHub user token right after `GET /user`. You click **Create GitHub App** once. GitHub sends you back to the local page with a code and the `state` value. `kioku init` refuses a wrong `state`. It exchanges the code at `POST /app-manifests/<code>/conversions` and keeps the client ID and the client secret. GitHub also returns a private key and a webhook secret; `kioku init` does not keep them and masks them in its output. The page waits for 15 minutes.
4. **Secrets and deploy.** `kioku init` makes `COOKIE_SECRET` from 48 random bytes. It gets `ALLOWED_GITHUB_IDS` from `gh api user` when the GitHub CLI is signed in, or it asks for the numeric ID. It writes only the missing secrets to a JSON file with mode `0600` in a new temporary directory and runs `cf deploy --secrets-file <file>` in `packages/worker/` with `KIOKU_PUBLIC_ORIGIN` set. It deletes the directory after the deploy, also when the deploy fails. If the deploy fails, `kioku init` asks whether to try again with the same secrets in the same process, so you do not need a second GitHub App. With `--yes`, or when you answer no, it stops: the secrets of a new App exist only in memory, so the error names the App: delete the App on its settings page and run `kioku init` again. If no secret is missing, it runs `cf deploy` with no file. Secrets that exist on the Worker stay as they are.
5. **Check.** `kioku init` requests `<origin>/api/health` every 7 seconds until it returns `"ok": true` and `"trigram": true` (for up to 3 minutes, because a new `workers.dev` name can take time), then checks that `POST <origin>/mcp` without a token returns `401`.
6. **Workers Builds** (`--builds`). If the Worker has a build configuration, `kioku init` skips this step. Otherwise it gets the repository and owner IDs with `gh api repos/{owner}/{repo}`. It uses the build token named `kioku build token` from `cf builds tokens list` if one exists. If not, it creates a Cloudflare API token named `kioku build token` in your profile with `cf user tokens create`. The token has two policies: Account Settings Read, Queues Write, Workers AI Write, Workers KV Storage Write, Workers R2 Storage Write and Workers Scripts Write on this account, and Memberships Read and User Details Read on your user (the ID comes from `cf user get`). `kioku init` finds the permission group IDs by name with `cf user tokens permission-groups list`. It registers the token with `cf builds tokens create --body @<0600 file>` and never prints the token value. If `cf user tokens create` fails, `kioku init` prints the same permissions and asks you to make the token in the dashboard and paste it. Your input is hidden, and `cf user tokens verify` finds the token ID. If Workers Builds does not register a new token, the error names the token ID so that you can delete it before you run `kioku init --builds` again. Then `kioku init` connects the repository and creates the build configuration with the settings in [deploy.md](deploy.md#deploy-on-every-push-workers-builds), with previews off. The repository connection needs the Cloudflare Workers and Pages GitHub App on the repository owner. If it is not installed, `kioku init` says how to install it.

### Where secrets go

No secret goes in a command argument. Secrets go to `cf` through a `0600` file that is deleted in a `finally` block (`--secrets-file`, `--body @file`) or through the environment of the child process (`CLOUDFLARE_API_TOKEN` for `cf user tokens verify` after a paste). The value that `cf user tokens create` returns stays in memory until it goes into the `--body @file` of `cf builds tokens create`. `kioku init` replaces each secret in its output with `***`. `secrets.json` uses JSON, not `.env`, because `cf` expands `$VAR` in `.env` files.

## kioku export

```sh
KIOKU_TOKEN=kioku_pat_... pnpm kioku export [--origin https://kioku.example.com] [--vault personal] [--out backup.zip]
```

`kioku export` downloads `GET /api/export` with the personal access token in `KIOKU_TOKEN`. The token needs the `memory:read` scope. Without `--vault`, the server uses the first vault of the token. The CLI writes the zip with the file name that the server sends (`kioku-<vault>-<YYYY-MM-DD>.zip`) in the directory where you ran the command, or to `--out`. It does not overwrite a file. A `401` means that the server refused the token. Create a new one at `<origin>/settings/tokens`.

The zip holds `notes/<vault>/<path>.md` for each note in the mirror format ([mirror-format.md](mirror-format.md)) and `manifest.json`.

### Search an export offline with qmd

[qmd](https://github.com/tobi/qmd) is a local search tool for folders of Markdown files. It can search a vault on a computer with no connection to Kioku. The copy does not change when the vault changes, so export again to get new notes.

```sh
KIOKU_TOKEN=kioku_pat_... pnpm kioku export --vault personal --out personal.zip
rm -rf ~/kioku-offline/personal
unzip -q personal.zip -d ~/kioku-offline/personal
npx @tobilu/qmd collection add ~/kioku-offline/personal/notes/personal --name kioku-personal
npx @tobilu/qmd search "durable object"
npx @tobilu/qmd get qmd://kioku-personal/decision/primary-store.md
```

After the next export, remove the folder, unzip the new zip to the same folder and run `npx @tobilu/qmd update`. qmd then adds the new notes and removes the notes that are not in the export.

`qmd search` is keyword search (BM25). It needs no model. `qmd query` and `qmd vsearch` search by meaning. They need `qmd embed` first, which downloads local models of several hundred MB.

qmd keeps its index in `~/.cache/qmd/index.sqlite`, and its configuration in `~/.config/qmd/`.

qmd 2.9.0 on Node 26 was tried with these steps: `collection add`, `search`, `get` and `update` after a note was removed. `qmd query`, `qmd vsearch` and `qmd embed` were not tried.

## kioku import

```sh
KIOKU_TOKEN=kioku_pat_... pnpm kioku import <folder|zip> [--origin https://kioku.example.com] [--vault personal] [--on-duplicate return|create] [--dry-run]
```

`kioku import` sends Markdown notes to `POST /api/import` with the personal access token in `KIOKU_TOKEN`. The token needs the `memory:write` scope. Without `--vault`, the server uses the first vault of the token.

The source is a folder or a zip file. In a folder, the CLI reads each `.md` file in all subfolders. It does not read folders whose name starts with `.` (such as `.git`, `.obsidian` and `.trash`) and `node_modules`. It does not follow symbolic links: each link is skipped and reported. In a zip, it reads each `.md` entry outside those folders and `__MACOSX`, so a zip from `kioku export` imports directly. A file larger than 128 KiB or a file that is not UTF-8 is skipped and reported. The CLI stops the decompression of a zip entry at 128 KiB, so a small zip with a very large entry does not fill the memory. The CLI sends at most 50 files and 8 MiB of JSON in each request.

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

## kioku plugin chatgpt

```sh
pnpm kioku plugin chatgpt --origin https://kioku.example.com [--out kioku-chatgpt-plugin]
```

`kioku plugin chatgpt` writes a plugin for the ChatGPT desktop app and Codex that connects to `<origin>/mcp`, as a local plugin marketplace. It needs no token and changes nothing in your accounts. [integrations.md](integrations.md#chatgpt-desktop-app-and-codex) shows how to install it.
