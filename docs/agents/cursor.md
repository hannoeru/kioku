# Cursor

Cursor reads MCP servers from `.cursor/mcp.json` in a project or `~/.cursor/mcp.json` for all projects. Kioku has no Cursor plugin, so add it as a remote server.

Fastest: tell Cursor's agent `Read <origin>/setup and set up Kioku for me.` ([setup.md](setup.md)). It can edit `~/.cursor/mcp.json` itself.

## Connect

Add Kioku to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "kioku": {
      "url": "https://<your-host>/mcp"
    }
  }
}
```

Cursor signs in with OAuth (authorization code with PKCE). It finds Kioku's authorization server from the protected resource metadata and registers itself with dynamic client registration, so you need no client ID. Open **Customize**, find Kioku and sign in with GitHub.

To use a personal access token instead ([tokens.md](../tokens.md)), send it in a header. Cursor replaces `${env:NAME}` with an environment variable, so the token stays out of the file. For a remote server, set the variable in your shell profile or system environment:

```json
{
  "mcpServers": {
    "kioku": {
      "url": "https://<your-host>/mcp",
      "headers": {
        "Authorization": "Bearer ${env:KIOKU_TOKEN}"
      }
    }
  }
}
```

Cloud agents of Cursor do not read `~/.cursor/mcp.json`. Add the server at [cursor.com/agents](https://cursor.com/agents) for them. Cloud agents keep their own sign-in, separate from the one on your computer.

**Check:** run `agent mcp list` (the Cursor CLI), then ask the agent `Call Kioku memory_status`. It should answer with your GitHub login and the scopes `memory:read` and `memory:write`.

## Custom instructions

Open **Customize**, then **Rules**, and add the full text from [setup.md](setup.md#3-add-custom-instructions) as a User Rule. User Rules apply in all your projects. Do not put the text in a project's `.cursor/rules` or `AGENTS.md`.

## Scheduled tasks

Cursor Automations run cloud agents on a schedule or on events. Create one in the Agents Window, at [cursor.com/automations](https://cursor.com/automations), or with the `/automate` skill in a local agent session. Choose a scheduled trigger, paste a prompt from [scheduled-tasks.md](scheduled-tasks.md), and add Kioku as an MCP server tool of the automation. For a save task about a repository, select that repository.

Run it once and check the run. If Kioku refuses the credentials of the automation, the run continues without the Kioku tools and its page shows **MCP authentication failed**.

## The CLI

Cursor's agent has a shell, so it can also use the `kioku` CLI ([README.md](README.md#the-kioku-cli-for-agents)) with `KIOKU_ORIGIN` and `KIOKU_TOKEN` set.

## Limits

- Cursor's docs do not say whether an automation stops for approval before an MCP write tool.
- An automation that runs as a team service account does not use your personal OAuth sign-in. Connect Kioku for that service account, or use a token.

## Troubleshooting

- **Kioku does not connect.** Open the Output panel (Cmd+Shift+U), choose "MCP Logs" and read the error.
- **The agent cannot save.** See [The agent cannot save](README.md#the-agent-cannot-save).

## Sources

Read on 2026-11-27.

- Cursor, [Model Context Protocol (MCP)](https://cursor.com/docs/context/mcp)
- Cursor, [Rules](https://cursor.com/docs/context/rules)
- Cursor, [Automations](https://cursor.com/docs/cloud-agent/automations)
