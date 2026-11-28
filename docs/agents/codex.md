# Codex

Codex (the CLI, the IDE extension and Codex in the ChatGPT desktop app) reads MCP servers from `~/.codex/config.toml`, so one setup works in all three. Connect Kioku with the Kioku plugin, which adds the kioku-memory skill, or add the server by hand.

Fastest: tell Codex `Read <origin>/setup and set up Kioku for me.` ([setup.md](setup.md)). It can run the commands below itself.

## Connect with the plugin

The ChatGPT plugin format needs a fixed MCP URL, so the CLI writes a plugin for your origin:

```sh
pnpm kioku plugin chatgpt --origin https://<your-host>
codex plugin marketplace add ./kioku-chatgpt-plugin
```

`--out <folder>` writes somewhere else. The folder is a local plugin marketplace:

- `.agents/plugins/marketplace.json`
- `plugins/kioku/plugin.json`: the plugin and its listing.
- `plugins/kioku/mcp.json`: the server, with OAuth (`client.mode: "cimd"`) and `baseScopes` `memory:read` and `memory:write`. `baseScopes` makes the request for both scopes explicit, whatever ChatGPT asks for by default.
- `plugins/kioku/skills/kioku-memory/`: the skill.

Restart the ChatGPT desktop app, open Plugins, choose the Kioku source and install the plugin. ChatGPT asks you to sign in with GitHub.

A local marketplace loads only in the ChatGPT desktop app and Codex. On ChatGPT on the web, add Kioku as a custom MCP server ([chatgpt.md](chatgpt.md#connect)).

## Connect by hand

```sh
codex mcp add kioku --url https://<your-host>/mcp
```

Then set the scopes in `~/.codex/config.toml`. Kioku's `401` names `memory:read memory:write`, and the `scopes` line makes the request explicit, whatever Codex asks for by default:

```toml
[mcp_servers.kioku]
url = "https://<your-host>/mcp"
scopes = [
  "memory:read",
  "memory:write"
]
```

Run `codex mcp login kioku` and sign in with GitHub. Codex registers itself with a Client ID Metadata Document or with dynamic client registration. Kioku supports both. In the ChatGPT desktop app, **Settings**, **MCP servers** shows the same server, and **Authenticate** signs in.

To use a personal access token instead ([tokens.md](../tokens.md)), for example in a headless run, set `bearer_token_env_var` and the variable:

```toml
[mcp_servers.kioku]
url = "https://<your-host>/mcp"
bearer_token_env_var = "KIOKU_TOKEN"
```

**Check:** type `/mcp` in Codex to see the connected servers, then ask the agent `Call Kioku memory_status`. It should answer with your GitHub login and the scopes `memory:read` and `memory:write`.

## Custom instructions

Put the full text from [setup.md](setup.md#3-add-custom-instructions) in `~/.codex/AGENTS.md`. Codex reads it at the start of each run, for every repository. Do not put it in a repository's `AGENTS.md`.

## Scheduled tasks

In the ChatGPT desktop app, Codex can run a task on a schedule: open **Scheduled** in the sidebar, or ask Codex in a chat to schedule the task. The prompts are in [scheduled-tasks.md](scheduled-tasks.md). A Codex task in a Git repository runs in your local project or in a new worktree, so a good source for a save task is `the commits on the default branch of this repository`.

Test the prompt in a regular chat first. A task that needs local files runs only while the computer is on and the app is open.

## The CLI

Codex has a shell, so it can also use the `kioku` CLI ([README.md](README.md#the-kioku-cli-for-agents)) with `KIOKU_ORIGIN` and `KIOKU_TOKEN` set.

## Limits

- Scheduled tasks run unattended with your default sandbox settings.
- OpenAI's docs do not say whether a scheduled task stops for approval before an MCP write tool. Run the save task once and check that it saved.

## Troubleshooting

- **`/mcp` shows Kioku as not signed in.** Run `codex mcp login kioku`.
- **The agent cannot save.** Check `scopes` in `config.toml`, then run `codex mcp login kioku --scopes memory:read,memory:write`. See also [The agent cannot save](README.md#the-agent-cannot-save).
- **Codex does not follow the custom instructions.** Run `codex` in any folder and ask it to list the instruction sources that it loaded. An `AGENTS.override.md` in `~/.codex` replaces `AGENTS.md`.

## Sources

Read on 2026-11-27.

- OpenAI, [Model Context Protocol (Codex)](https://developers.openai.com/codex/mcp)
- OpenAI, [Custom instructions with AGENTS.md](https://developers.openai.com/codex/guides/agents-md)
- OpenAI, [Scheduled tasks (ChatGPT Learn)](https://learn.chatgpt.com/docs/automations)
