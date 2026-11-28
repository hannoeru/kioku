# OpenCode

OpenCode reads MCP servers from `mcp.servers` in `opencode.jsonc`. Kioku has no OpenCode plugin, so add it as a remote server.

Fastest: tell OpenCode `Read <origin>/setup and set up Kioku for me.` ([setup.md](setup.md)). It can run the commands below itself.

## Connect

Add Kioku to your global configuration, `~/.config/opencode/opencode.jsonc`, so that every project has it:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "kioku": {
        "type": "remote",
        "url": "https://<your-host>/mcp",
        "oauth": { "scope": "memory:read memory:write" }
      }
    }
  }
}
```

Keep the `oauth.scope`. Kioku's `401` names `memory:read memory:write`, and `oauth.scope` makes the request explicit, whatever OpenCode asks for by default. `opencode mcp add kioku --global --url https://<your-host>/mcp` adds the server without it, so add the scope to the file after the command.

OAuth is on by default for a remote server. OpenCode registers itself with a Client ID Metadata Document or with dynamic client registration, which Kioku both supports. Run `opencode mcp auth kioku`, or `/mcps` in OpenCode, and sign in with GitHub in the browser.

To use a personal access token instead, turn OAuth off and send the token in a header. OpenCode replaces `{env:NAME}` with an environment variable:

```jsonc
{
  "type": "remote",
  "url": "https://<your-host>/mcp",
  "oauth": false,
  "headers": { "Authorization": "Bearer {env:KIOKU_TOKEN}" }
}
```

**Check:** run `opencode mcp list`, then ask the agent `Call Kioku memory_status`. It should answer with your GitHub login and the scopes `memory:read` and `memory:write`.

## Custom instructions

Put the full text from [setup.md](setup.md#3-add-custom-instructions) in `~/.config/opencode/AGENTS.md`, the global file that OpenCode loads in every workspace. Without that file, OpenCode reads `~/.claude/CLAUDE.md` instead.

## Scheduled tasks

OpenCode's docs describe no way to run a prompt on a schedule. To review Kioku each day, use another agent ([scheduled-tasks.md](scheduled-tasks.md)).

## The CLI

OpenCode has a shell, so it can also use the `kioku` CLI ([README.md](README.md#the-kioku-cli-for-agents)) with `KIOKU_ORIGIN` and `KIOKU_TOKEN` set.

## Limits

- Under the default Code Mode, OpenCode groups the Kioku tools as `tools.kioku.*`. Set `"codemode": false` on the server to give the model the tools directly.
- When OpenCode runs over SSH or in a container, the browser cannot reach OpenCode after you sign in. Copy the URL of the page that does not load and paste it into the sign-in prompt.

## Troubleshooting

- **`opencode mcp list` shows `needs authentication`.** Run `opencode mcp auth kioku`.
- **You want to sign in again or with another account.** Run `opencode mcp logout kioku`, then `opencode mcp auth kioku`.
- **The agent cannot save.** Add the `oauth.scope` above, then run `opencode mcp logout kioku` and `opencode mcp auth kioku`. See also [The agent cannot save](README.md#the-agent-cannot-save).

## Sources

Read on 2026-11-27.

- OpenCode, [MCP servers](https://opencode.ai/docs/mcp-servers/)
- OpenCode, [Instructions](https://opencode.ai/docs/rules/) and [Config](https://opencode.ai/docs/config/)
