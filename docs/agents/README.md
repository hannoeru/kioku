# Connect your agents to Kioku

**Fastest:** tell your agent `Read <origin>/setup and set up Kioku for me.`, with your Kioku address as `<origin>`, for example `https://kioku.example.workers.dev`. The agent reads [the setup guide](setup.md), connects Kioku, saves your choice and adds custom instructions, one step at a time. Settings, Connected clients in the dashboard shows the sentence with your address and a Copy button.

The same card has **Add to Claude**, **Add to Cursor** and **Add to VS Code** buttons that fill in your `<origin>/mcp`, and Copy buttons for the `claude mcp add` and `codex mcp add` commands. Each app asks you to confirm before it adds Kioku.

To do it by hand, open the page for your agent:

| Agent | Page | Sign-in | Plugin or skill from Kioku |
| --- | --- | --- | --- |
| Claude (claude.ai, desktop and mobile apps) | [claude.md](claude.md) | OAuth with GitHub | No: a custom connector |
| Claude Code | [claude-code.md](claude-code.md) | OAuth with GitHub | Yes: `integrations/claude/` |
| ChatGPT (web and desktop app) | [chatgpt.md](chatgpt.md) | OAuth with GitHub | Desktop app only: `kioku plugin chatgpt` |
| Codex | [codex.md](codex.md) | OAuth with GitHub | Yes: `kioku plugin chatgpt` |
| Cursor | [cursor.md](cursor.md) | OAuth with GitHub, or a token in a header | No |
| Gemini (Gemini app and Gemini CLI) | [gemini.md](gemini.md) | OAuth with GitHub | No |
| Grok (grok.com and Grok Bot) | [grok.md](grok.md) | OAuth on grok.com, a token for Grok Bot | No |
| OpenCode | [opencode.md](opencode.md) | OAuth with GitHub, or a token in a header | No |
| Pi | [pi.md](pi.md) | OAuth with GitHub, or a token in `KIOKU_TOKEN` | Yes: `integrations/pi/` |
| Any agent with a shell | [The kioku CLI](#the-kioku-cli-for-agents) | A token in `KIOKU_TOKEN` | The skill's "Use the CLI" section |

To save to Kioku or review it on a schedule, see [scheduled-tasks.md](scheduled-tasks.md).

## Any other MCP client

Any MCP client that supports remote servers (Streamable HTTP) can use Kioku with the URL `<origin>/mcp`.

- Kioku supports OAuth with a Client ID Metadata Document and with dynamic client registration, so the client needs no client ID.
- The client connects from where it runs. An app that connects from its own servers (ChatGPT, Claude, Gemini, Grok) cannot reach a Kioku on `localhost`.
- Where OAuth is not possible, send a personal access token as `Authorization: Bearer <token>` ([tokens.md](../tokens.md)).

The plugins add the skill `integrations/claude/skills/kioku-memory/SKILL.md`. It tells the agent to recall with `memory_context` and `memory_search` (`query`, or typed `searches`), to read part of a long note with `from_line` and `max_lines`, to read a folder with a `glob`, to check the note counts and collections with `memory_status`, to change notes of a collection in the local file, and to use the `kioku` CLI when the MCP tools are not connected. Every client also gets Kioku's [server instructions](../tools.md#server-instructions).

## Allow saving

When an app connects with OAuth, Kioku shows its own approval page. It lists what the app asked for:

- **Scopes.** `memory:read` lets the app search and read. `memory:write` lets it save, edit and archive. `memory:admin` also lets it delete notes for good. Keep `memory:read` and `memory:write` ticked. Untick `memory:admin` unless you want the app to delete.

Kioku tells apps to ask for `memory:read` and `memory:write`, and shows only the scopes that the app asked for. If the page shows `memory:read` and nothing else, the app will only be able to read. Approve anyway, then see [The agent cannot save](#the-agent-cannot-save).

## Test it

1. In a new chat, ask: "Call Kioku memory_status." The answer names your GitHub account and your scopes, and counts your notes. Check that the scopes include `memory:write`.
2. Ask: "Remember that I prefer short answers." Open your Kioku dashboard. The new note is at the top of **Notes**.
3. Open another agent, or a new chat, and ask: "How do I like answers?" The agent finds the note in Kioku.

## If something goes wrong

### The connector does not connect

- Check that the URL ends with `/mcp` and starts with `https://`.
- Open `<origin>/api/health` in a browser. It must show `"ok": true`.
- Do not add a port to the URL. Claude connects only on the standard HTTPS port.

### Kioku says your GitHub account cannot sign in

Kioku lets in only the GitHub user IDs in its allowlist. Add yours as [operations.md](../operations.md#change-the-allowlist) describes.

### The agent cannot save

The agent gets an error that says it needs the `memory:write` scope, or `memory_status` shows only `memory:read`. The app connected without `memory:write`.

1. In the Kioku dashboard, open **Settings**, **Connected clients**, and revoke the app.
2. In the app, remove the Kioku connection and add it again.
3. On the Kioku approval page, check that `memory:write` is ticked.

If the approval page still shows only `memory:read`, the app asks for nothing more. Some clients let you set the scopes; the agent's page says how. On ChatGPT Pro, OpenAI allows read tools only, so this is expected.

### You want to stop

Revoke the app in the Kioku dashboard under **Settings**, **Connected clients**, or revoke its token under **Settings**, **Tokens**. Then remove the connection in the app. Your notes stay in Kioku.

## The kioku CLI for agents

An agent that can run shell commands can use Kioku with the `kioku` CLI instead of MCP. The tool definitions then take no space in the agent's context. Set `KIOKU_ORIGIN` and `KIOKU_TOKEN` (a personal access token with `memory:read`, [tokens.md](../tokens.md)) in the agent's environment, then:

```sh
pnpm kioku search "primary store" --files
pnpm kioku search --lex '"connection pool" -redis' --vec "why did production slow down"
pnpm kioku get memory://decision/primary-store:3:20
pnpm kioku get --glob 'projects/kioku/**'
pnpm kioku status
```

The commands call `memory_search`, `memory_read` and `memory_status` and print their text. `--json` prints the structured result. The skill has a short "Use the CLI" section, so an agent with the skill and no MCP connection knows the commands. [cli.md](../cli.md#kioku-search) describes each flag, and `kioku collection` ([cli.md](../cli.md#kioku-collection)), which keeps a local folder of Markdown files in step with a read-only collection.

## Agents without a page

These pages cover the agents that the owner uses and Gemini, whose current official docs show custom remote MCP servers in both the app and the CLI. Other clients with remote MCP support, such as VS Code with GitHub Copilot, work with [Any other MCP client](#any-other-mcp-client) and the setup guide. A page for one of them is welcome.
