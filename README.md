<h1 align="center">🧠 Kioku</h1>

<p align="center">記憶 · One shared, searchable memory for all your AI tools, self-hosted on Cloudflare.</p>

Kioku (記憶, "memory") gives Claude, ChatGPT, Claude Code, Pi and any other MCP client one memory they all share. Tell one agent about a decision or a preference, and the next agent finds it. The memory runs in your own Cloudflare account, and every note is a Markdown file you can read, keep in Git, or export.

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

Use the address of your Kioku with `/mcp` at the end, for example `https://kioku.<you>.workers.dev/mcp`. Each tool asks you to sign in with GitHub the first time. The plugins also add a skill that tells the agent when to recall and when to save ([docs/integrations.md](docs/integrations.md)).

- **Claude Code:** run `/plugin marketplace add hannoeru/kioku` and `/plugin install kioku@kioku`, enter your address, then sign in from `/mcp`.
- **Pi:** run `pi install ./integrations/pi` in your Kioku checkout, then `/kioku https://<your-host>` and `/mcp login kioku` in Pi.
- **ChatGPT desktop app and Codex:** run `pnpm kioku plugin chatgpt --origin https://<your-host>`, then `codex plugin marketplace add ./kioku-chatgpt-plugin`, and install Kioku from Plugins.
- **ChatGPT and Claude:** add Kioku as a custom connector, sign in with GitHub, and paste a short text into the app's custom instructions. [docs/chatgpt-and-claude.md](docs/chatgpt-and-claude.md) gives each step and which plans can save.
- **Scripts and other headless agents:** create a personal access token in the dashboard under Settings, Tokens, then follow [docs/tokens.md](docs/tokens.md).

To save to memory and review it on a schedule in ChatGPT, Claude or Grok, see [docs/scheduled-sync.md](docs/scheduled-sync.md).

To check the connection, ask the agent to call `memory_status`. It names your account and your scopes, and counts your notes.

## Use the dashboard

Open your Kioku address in a browser and sign in with GitHub.

- **Notes.** Filter by type, status and folder. Open a note to read it with its links, edit it, or see its history. If an agent changes a note while you edit it, the dashboard shows both versions and the differences, and you choose what to keep.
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
- [docs/chatgpt-and-claude.md](docs/chatgpt-and-claude.md): connect ChatGPT and Claude, with custom instructions to paste.
- [docs/integrations.md](docs/integrations.md): the plugins for Claude Code, Pi, ChatGPT and Codex.
- [docs/scheduled-sync.md](docs/scheduled-sync.md): scheduled tasks in ChatGPT, Claude and Grok that save to Kioku and review it.
- [docs/cli.md](docs/cli.md): `kioku init`, `search`, `get`, `status`, `collection`, `import`, `export` and `plugin chatgpt`.
- [docs/deploy.md](docs/deploy.md): manual deploy, deploy on every push, and the limits on the public sign-in endpoints.
- [docs/backups.md](docs/backups.md): snapshots, their retention, and the backup to GitHub.
- [docs/operations.md](docs/operations.md): the nightly jobs and checks, and how to get back in if GitHub sign-in breaks.
- [docs/mirror-format.md](docs/mirror-format.md): the Markdown file format.
- [docs/secret-scanning.md](docs/secret-scanning.md): what counts as a secret.
- [docs/vectors.md](docs/vectors.md) and [docs/eval.md](docs/eval.md): how search by meaning works and how its quality is tested.
- [CONTEXT.md](CONTEXT.md): the terms Kioku uses.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) shows how to run Kioku locally, how the parts fit together and how to work on the dashboard. Report security problems as [SECURITY.md](SECURITY.md) describes.

## Credits

The search and agent surface of Kioku follows [qmd](https://github.com/tobi/qmd) by Tobi Lütke (MIT): typed sub-queries (`lex`, `vec` and `hyde`) that the agent writes, collections of Markdown folders, line ranges and the agent CLI. qmd is also a good way to search a Kioku export offline ([docs/cli.md](docs/cli.md#search-an-export-offline-with-qmd)).

## License

[MIT](LICENSE)
