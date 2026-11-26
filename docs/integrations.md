# Plugins for Claude Code, Pi, ChatGPT and Codex

Any MCP client can use Kioku with the URL `<origin>/mcp`. The plugins in `integrations/` do the setup for you, and they add a skill that tells the agent when to recall and when to save. Each plugin asks for your origin, because every Kioku runs on its own address.

| Tool | Package | Sign-in | Notes at session start |
| --- | --- | --- | --- |
| Claude Code | `integrations/claude/`, listed in `.claude-plugin/marketplace.json` | OAuth with GitHub | With an optional read-only token |
| Pi | `integrations/pi/` | OAuth with GitHub, or a token in `KIOKU_TOKEN` | When `KIOKU_TOKEN` is set |
| ChatGPT desktop app and Codex | Written by `pnpm kioku plugin chatgpt` | OAuth with GitHub | No |
| ChatGPT on the web, Claude apps | No plugin: add a custom connector ([chatgpt-and-claude.md](chatgpt-and-claude.md)) | OAuth with GitHub | No |

The skill is `integrations/claude/skills/kioku-memory/SKILL.md`. All three plugins use this one file. It tells the agent to recall with `memory_context` and `memory_search` (`query`, or typed `searches`), to read part of a long note with `from_line` and `max_lines`, to read a folder with a `glob`, to check the vaults with `memory_status`, and to change notes from Git in the repository.

## Claude Code

In Claude Code:

```text
/plugin marketplace add hannoeru/kioku
/plugin install kioku@kioku
```

Claude Code asks for two values:

- **Kioku origin:** your address with no path and no trailing slash, for example `https://kioku.example.workers.dev`.
- **Context token (optional):** a personal access token with only `memory:read` ([tokens.md](tokens.md)). Claude Code keeps it in the secure credential store of your system. With a token, each session starts with your pinned and recent notes and the notes about the project folder, as in [Load memory at the start of a Claude Code session](tokens.md#load-memory-at-the-start-of-a-claude-code-session). Without it, Kioku's server instructions tell the agent to call `memory_context` itself.

Then run `/mcp`, choose `plugin:kioku:kioku` and sign in with GitHub. The plugin asks for `memory:read memory:write`. To change a value later, run `/plugin configure kioku@kioku`.

From a terminal, `claude plugin marketplace add hannoeru/kioku` and `claude plugin install kioku@kioku --config origin=<origin>` do the same.

The plugin has:

- `.mcp.json`: the `kioku` server at `${user_config.origin}/mcp`.
- `hooks/hooks.json` and `scripts/context.sh`: the `SessionStart` hook. It prints nothing and exits 0 when the token is not set, when Kioku is down or after 5 seconds, so it never stops a session. An origin with a trailing slash makes the MCP URL `//mcp`, which Kioku refuses, so the hook then tells Claude to ask you to fix the origin.
- `skills/kioku-memory/`: the skill.

## Pi

From your Kioku checkout:

```sh
pi install ./integrations/pi
```

Then, in Pi, run `/kioku https://<your-host>` and `/mcp login kioku`. The extension saves the origin in `~/.pi/agent/kioku.json`. Run `/kioku` alone to see the connection.

The extension registers the MCP server `kioku` with `direct` exposure, so the model sees the memory tools without a search. It signs in with OAuth through Pi's Client ID Metadata Document and asks for `memory:read memory:write`.

Pi does not give the model the instructions of a `direct` server, so the extension adds them to the system prompt as a `<kioku_memory>` section. Pi connects the server only after the extension builds the first prompt of a session. So the extension saves the instructions in `kioku.json` when the server is connected, and later sessions use the saved copy from their first prompt. The first prompt after setup has only the skill.

The instructions name each vault of the connection with its description and its note count, and the Git repository of a synced vault ([tools.md](tools.md#server-instructions)). The saved copy can therefore be one session old. The extension saves it again after each agent turn, and `memory_status` always gives the current numbers.

For a headless Pi, set two environment variables instead:

- `KIOKU_ORIGIN`: your origin. It wins over the saved one.
- `KIOKU_TOKEN`: a personal access token. Pi then sends it as a bearer token instead of OAuth, and the first prompt of each session gets your notes from `/api/context`.

A `kioku` server in `~/.pi/agent/mcp.json` wins over the extension. Remove that entry when you install the extension.

## ChatGPT desktop app and Codex

The ChatGPT plugin format needs a fixed MCP URL, so the CLI writes a plugin for your origin:

```sh
pnpm kioku plugin chatgpt --origin https://<your-host>
codex plugin marketplace add ./kioku-chatgpt-plugin
```

`--out <folder>` writes somewhere else. The folder is a local plugin marketplace:

- `.agents/plugins/marketplace.json`
- `plugins/kioku/plugin.json`: the plugin and its listing.
- `plugins/kioku/mcp.json`: the server, with OAuth (`client.mode: "cimd"`) and `baseScopes` `memory:read` and `memory:write`. Kioku's `401` names only `memory:read`, so without `baseScopes` ChatGPT would sign in read-only.
- `plugins/kioku/skills/kioku-memory/`: the skill.

Restart the ChatGPT desktop app, open Plugins, choose the Kioku source and install the plugin. ChatGPT asks you to sign in with GitHub.

A local marketplace loads only in the ChatGPT desktop app and Codex. On ChatGPT on the web, add Kioku as a custom MCP server: [chatgpt-and-claude.md](chatgpt-and-claude.md#connect-chatgpt).
