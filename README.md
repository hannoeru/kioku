<h1 align="center">🧠 Kioku</h1>

<p align="center">記憶 · One shared, searchable memory for all your AI tools, self-hosted on Cloudflare.</p>

Kioku (記憶, "memory") gives Claude, ChatGPT, Claude Code, Pi and any other MCP client one memory they all share. Tell one agent about a decision or a preference, and the next agent finds it. The memory runs in your own Cloudflare account, and every note is a Markdown file you can read, keep in Git, or export.

- **For:** people who use more than one AI tool and want one memory that they own and host.
- **Stack:** one Cloudflare Worker (TypeScript, Hono, MCP SDK v2), a SQLite Durable Object for the vault, R2, KV, Queues and Workers AI, and a Vue 3 dashboard.
- **Deploy your own:** `pnpm kioku init` ([Get started](#get-started)), or by hand with [docs/deploy.md](docs/deploy.md).
- **Connect an agent:** tell it to read `https://<your-host>/setup` ([Connect your AI tools](#connect-your-ai-tools)).
- **License:** [MIT](LICENSE). Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

![The Kioku dashboard: the notes list beside an open note](docs/assets/dashboard.png)

> **Status:** Kioku is a personal project that its author uses every day. It is not 1.0, so expect breaking changes.

## What you get

- **One memory for every agent.** Each agent connects to the same `/mcp` endpoint with eight tools: status, search, read, context, write, edit, list and forget ([docs/tools.md](docs/tools.md)).
- **Search by keyword and by meaning.** A search finds the exact word and also notes that mean the same thing. It works in English and Japanese.
- **Agents do not overwrite each other.** A write checks for duplicates first. An edit needs the current version, so a second agent gets the new text instead of replacing it.
- **Full history.** Every change keeps a version. You can compare two versions and restore an old one. Forget archives a note, or deletes it for good.
- **A dashboard** on your own domain to browse, edit and search notes, review what each agent changed, and manage tokens and connected apps.
- **Collections.** Make a folder of Markdown files a read-only collection. `kioku collection sync` sends only the changed files, from your computer or from a GitHub Actions workflow on each push. Every agent can search and read the collection, but only you change it ([docs/collections.md](docs/collections.md)).
- **Your data stays yours.** Each note is a Markdown file with frontmatter. Kioku keeps a copy of every note in R2. You can export everything as a zip at any time, and import a folder of Markdown notes.
- **Backups.** Each night at the time you choose, Kioku saves a zip snapshot of the vault in R2 and keeps it as long as you choose, from 7 days to forever. It can also commit your notes as Markdown files to a GitHub repository, nightly or when you select Back up now. Download a snapshot or start a backup from Settings, Backups ([docs/backups.md](docs/backups.md)).
- **Private by default.** Only the GitHub accounts on your allowlist can sign in. Kioku refuses notes that contain API keys, tokens or private keys ([docs/secret-scanning.md](docs/secret-scanning.md)).

## Get started

You need:

- A Cloudflare account. The Workers Paid plan ($5 a month) is recommended, because sign-in, Markdown parsing and search by meaning can go past the CPU limit of the Free plan.
- A GitHub account. You sign in with it.
- [mise](https://mise.jdx.dev) (or Node 26 and pnpm).

Then deploy from a clone of this repository:

```sh
git clone https://github.com/hannoeru/kioku.git
cd kioku
mise install
pnpm install
pnpm --dir packages/worker exec cf auth login
pnpm kioku init
```

`kioku init` asks for your Cloudflare account and the address to use (your `workers.dev` URL or your own domain). It opens a GitHub page where you click once to create the sign-in app. Then it deploys Kioku and checks that it works. You can run it again safely: it skips each part that exists. Add `--dry-run` to see each step first, or `--builds` to deploy again on each push to `main`. [docs/cli.md](docs/cli.md) explains each step, and [docs/deploy.md](docs/deploy.md) shows how to do it by hand.

## Connect your AI tools

Tell your agent:

```text
Read https://<your-host>/setup and set up Kioku for me.
```

The agent reads Kioku's setup guide, connects to `https://<your-host>/mcp`, asks you to sign in with GitHub, and adds custom instructions so that every new chat checks your memory. Settings, Connected clients in the dashboard shows the sentence with your address.

To connect by hand, open the page for your agent in [docs/agents/README.md](docs/agents/README.md): Claude, Claude Code, ChatGPT, Codex, Cursor, Gemini, Grok, OpenCode, Pi, the `kioku` CLI, and any other MCP client.

## Use the dashboard

Open your Kioku address in a browser and sign in with GitHub.

- **Notes.** Browse as a paginated list or switch to the **Folders** view to navigate notes by path (up to 5,000 matching notes from `GET /api/v1/folders`). Filter by type, status and folder. Open a note to read it with its links, edit it, or see its history. If an agent changes a note while you edit it, the dashboard shows both versions and the differences, and you choose what to keep.
- **Search** with ⌘K (Ctrl+K on Windows and Linux) from any page.
- **Graph** shows each note as a dot and each link as a line. Drag the background to move, scroll or pinch to zoom, and drag a note to pin it. Point to a note to see its title and its neighbors, and click it to open it. Color the notes by type or by folder, filter them, and show unresolved links. "Show in graph" on a note opens its local graph: only the notes within 1 to 3 links of it.
- **Activity** shows every change and which agent made it. **Health** shows the state of the vault storage, the note counts, the notes that wait for vectors, the collections with their file counts and last change, and the result of the nightly check of the search index.
- **Archive or delete** a note from its panel.
- **Settings.** Create and revoke tokens, disconnect an app such as Claude or ChatGPT, manage snapshots and the GitHub backup, and download all notes as a zip.

The dashboard shows note text safely: it never runs HTML or scripts from a note and never loads images from one. The only thing that it loads from another site is the DM Sans font from Google Fonts.

## Bring your notes and take them with you

- **Import** a folder or zip of Markdown notes with `pnpm kioku import` ([docs/cli.md](docs/cli.md#kioku-import)). It works with Obsidian vaults and basic-memory notes.
- **Export** all notes as a zip from Settings, Export, or with `pnpm kioku export`.
- **Keep a Git repository in step**: a GitHub Actions workflow runs `kioku collection add` on each push, so a folder of the repository is a collection ([docs/collections.md](docs/collections.md#keep-a-repository-folder-in-step)).
- **Backups.** Each night Kioku writes a zip snapshot of the vault to your R2 bucket, and commits the notes to your GitHub repository when you set it up ([docs/backups.md](docs/backups.md)).

## Documentation

- [docs/tools.md](docs/tools.md): the tools, their arguments and output, and the access scopes.
- [docs/collections.md](docs/collections.md): collections of Markdown files, their read-only notes and the `/api/collections` routes.
- [docs/tokens.md](docs/tokens.md): personal access tokens, the context endpoint and the Claude Code hook.
- [docs/agents/README.md](docs/agents/README.md): connect each agent, the [setup guide](docs/agents/setup.md) that agents read at `/setup`, and [scheduled tasks](docs/agents/scheduled-tasks.md) that save to Kioku and review it.
- [docs/cli.md](docs/cli.md): `kioku init`, `search`, `get`, `status`, `collection`, `import`, `export` and `plugin chatgpt`.
- [docs/deploy.md](docs/deploy.md): manual deploy, deploy on every push, and the limits on the public sign-in endpoints.
- [docs/backups.md](docs/backups.md): snapshots, their retention, and the backup to GitHub.
- [docs/operations.md](docs/operations.md): the nightly jobs and checks, and how to get back in if GitHub sign-in breaks.
- [docs/mirror-format.md](docs/mirror-format.md): the Markdown file format.
- [docs/secret-scanning.md](docs/secret-scanning.md): what counts as a secret.
- [docs/vectors.md](docs/vectors.md) and [docs/eval.md](docs/eval.md): how search by meaning works and how its quality is tested.
- [CONTEXT.md](CONTEXT.md): the terms Kioku uses.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) shows how to run Kioku locally, how the parts fit together and how to work on the dashboard. Everyone in the project follows the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately, as [SECURITY.md](SECURITY.md) describes.

## Sponsor

Kioku is free and open source. If it helps you, you can support its work through [GitHub Sponsors](https://github.com/sponsors/hannoeru).

## Credits

The search and agent surface of Kioku follows [qmd](https://github.com/tobi/qmd) by Tobi Lütke (MIT): typed sub-queries (`lex`, `vec` and `hyde`) that the agent writes, collections of Markdown folders, line ranges and the agent CLI. qmd is also a good way to search a Kioku export offline ([docs/cli.md](docs/cli.md#search-an-export-offline-with-qmd)).

## License

[MIT](LICENSE)
