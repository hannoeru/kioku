<h1 align="center">🧠 Kioku</h1>

<p align="center">記憶 · One shared, searchable memory for all your AI tools, self-hosted on Cloudflare.</p>

Kioku (記憶, "memory") gives Claude, ChatGPT, Claude Code, Pi and any other MCP client one memory they all share. Tell one agent about a decision or a preference, and the next agent finds it. The memory runs in your own Cloudflare account, and every note is a Markdown file you can read, keep in Git, or export.

![The Kioku dashboard: the notes list beside an open note](docs/assets/dashboard.png)

> **Status:** Kioku is a personal project that its author uses every day. It is not 1.0, so expect breaking changes.

## What you get

- **One memory for every agent.** Each agent connects to the same `/mcp` endpoint with seven tools: search, read, context, write, edit, list and forget ([docs/tools.md](docs/tools.md)).
- **Search by keyword and by meaning.** A search finds the exact word and also notes that mean the same thing. It works in English and Japanese.
- **Agents do not overwrite each other.** A write checks for duplicates first. An edit needs the current version, so a second agent gets the new text instead of replacing it.
- **Full history.** Every change keeps a version. You can compare two versions and restore an old one. Forget archives a note, or deletes it for good.
- **A dashboard** on your own domain to browse, edit and search notes, review what each agent changed, and manage tokens and connected apps.
- **Git sync.** Connect a vault to a private GitHub repository and keep notes as Markdown files in Git. Each push reaches the agents in seconds. The repository is the source of truth for its files: agents read them, but they cannot change them ([docs/sync.md](docs/sync.md)).
- **Collections.** Make a folder of Markdown files on your computer a read-only collection in a vault. `kioku collection sync` sends only the changed files. Every agent can search and read the collection, but only you change it ([docs/collections.md](docs/collections.md)).
- **Your data stays yours.** Each note is a Markdown file with frontmatter. Kioku keeps a copy of every note in R2 and a zip snapshot every night. You can export everything as a zip at any time, and import a folder of Markdown notes.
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

To check the connection, ask the agent to call `memory_status`. It names your account, your scopes and each vault of the connection.

## Use the dashboard

Open your Kioku address in a browser and sign in with GitHub.

- **Notes.** Filter by type, status and folder. Open a note to read it with its links, edit it, or see its history. If an agent changes a note while you edit it, the dashboard shows both versions and the differences, and you choose what to keep.
- **Search** with ⌘K (Ctrl+K on Windows and Linux) from any page.
- **Activity** shows every change and which agent made it. **Health** shows the result of the nightly check of the search index.
- **Archive or delete** a note from its panel.
- **Settings.** Create vaults and choose the default one, create and revoke tokens, disconnect an app such as Claude or ChatGPT, set up Git sync, and download a vault as a zip.

The dashboard shows note text safely: it never runs HTML or scripts from a note and never loads images from one. It loads nothing from other sites.

## Bring your notes and take them with you

- **Import** a folder or zip of Markdown notes with `pnpm kioku import` ([docs/cli.md](docs/cli.md#kioku-import)). It works with Obsidian vaults and basic-memory notes.
- **Export** a vault as a zip from Settings, Export, or with `pnpm kioku export`.
- **Import from Git** with Git sync: `pnpm kioku sync init` connects a vault to a private GitHub repository ([docs/sync.md](docs/sync.md)).
- **Backups.** Each night Kioku writes a zip snapshot of each vault to your R2 bucket ([docs/operations.md](docs/operations.md#snapshot)).

## Documentation

- [docs/tools.md](docs/tools.md): the tools, their arguments and output, and the access scopes.
- [docs/collections.md](docs/collections.md): collections of Markdown files, their read-only notes and the `/api/collections` routes.
- [docs/tokens.md](docs/tokens.md): personal access tokens, the context endpoint and the Claude Code hook.
- [docs/chatgpt-and-claude.md](docs/chatgpt-and-claude.md): connect ChatGPT and Claude, with custom instructions to paste.
- [docs/integrations.md](docs/integrations.md): the plugins for Claude Code, Pi, ChatGPT and Codex.
- [docs/cli.md](docs/cli.md): `kioku init`, `search`, `get`, `status`, `collection`, `import`, `export`, `sync init` and `plugin chatgpt`.
- [docs/sync.md](docs/sync.md): Git sync from a GitHub repository.
- [docs/deploy.md](docs/deploy.md): manual deploy, deploy on every push, and the limits on the public sign-in endpoints.
- [docs/operations.md](docs/operations.md): nightly snapshots and checks, and how to get back in if GitHub sign-in breaks.
- [docs/mirror-format.md](docs/mirror-format.md): the Markdown file format.
- [docs/secret-scanning.md](docs/secret-scanning.md): what counts as a secret.
- [docs/vectors.md](docs/vectors.md) and [docs/eval.md](docs/eval.md): how search by meaning works and how its quality is tested.
- [CONTEXT.md](CONTEXT.md): the terms Kioku uses.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) shows how to run Kioku locally, how the parts fit together and how to work on the dashboard. Report security problems as [SECURITY.md](SECURITY.md) describes.

## License

[MIT](LICENSE)
