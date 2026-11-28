# Pi

The Kioku package for Pi registers the MCP server, adds the kioku-memory skill, and gives the model Kioku's server instructions.

Fastest: tell Pi `Read <origin>/setup and set up Kioku for me.` ([setup.md](setup.md)). It can run the install command itself, but you run the slash commands.

## Connect with the package

From your Kioku checkout:

```sh
pi install ./integrations/pi
```

Then, in Pi, run `/kioku https://<your-host>` and `/mcp login kioku`. The extension saves the origin in `~/.pi/agent/kioku.json`. Run `/kioku` alone to see the connection.

The extension registers the MCP server `kioku` with `direct` exposure, so the model sees the memory tools without a search. It signs in with OAuth through Pi's Client ID Metadata Document and asks for `memory:read memory:write`.

Pi does not give the model the instructions of a `direct` server, so the extension adds them to the system prompt as a `<kioku_memory>` section. Pi connects the server only after the extension builds the first prompt of a session. So the extension saves the instructions in `kioku.json` when the server is connected, and later sessions use the saved copy from their first prompt. The first prompt after setup has only the skill.

The instructions give the active note count and the collections ([tools.md](../tools.md#server-instructions)). The saved copy can therefore be one session old. The extension saves it again after each agent turn, and `memory_status` always gives the current numbers.

For a headless Pi, set two environment variables instead:

- `KIOKU_ORIGIN`: your origin. It wins over the saved one.
- `KIOKU_TOKEN`: a personal access token. Pi then sends it as a bearer token instead of OAuth, and the first prompt of each session gets your notes from `/api/context`.

A `kioku` server in `~/.pi/agent/mcp.json` wins over the extension. Remove that entry when you install the extension.

**Check:** type `/mcp` in Pi to see the connected servers, then ask the agent `Call Kioku memory_status`. It should answer with your GitHub login and the scopes `memory:read` and `memory:write`.

## Custom instructions

Put the full text from [setup.md](setup.md#3-add-custom-instructions) in `~/.pi/agent/AGENTS.md`, the user instructions that Pi applies in every working directory.

## Scheduled tasks

Pi's docs describe no way to run a prompt on a schedule. To review Kioku each day, use another agent ([scheduled-tasks.md](scheduled-tasks.md)).

## The CLI

Pi has a shell, so it can also use the `kioku` CLI ([README.md](README.md#the-kioku-cli-for-agents)) with `KIOKU_ORIGIN` and `KIOKU_TOKEN` set.

## Troubleshooting

- **`/kioku` shows no origin.** Run `/kioku https://<your-host>` with no path and no trailing slash.
- **The tools are missing in the first prompt after setup.** This is expected. Start a new session.
- **The agent cannot save.** Run `/mcp login kioku` again. With `KIOKU_TOKEN`, check that the token has `memory:write`.

## Sources

Read on 2026-11-27: the configuration guide of Pi 1.4.0 (the context files table), in the `@earendil-works/pi-coding-agent` package.
