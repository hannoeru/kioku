# Gemini (Gemini app and Gemini CLI)

Google documents custom MCP servers in both Gemini products: the Gemini app calls them custom apps, and Gemini CLI reads them from `settings.json`. Kioku has no Gemini plugin.

Fastest: tell Gemini `Read <origin>/setup and set up Kioku for me.` ([setup.md](setup.md)).

## Connect the Gemini app

You must be 18 or over and in the US, sign in with a personal Google Account (not a work or school account), and have History on. Custom apps are available only in English, on the web and in the mobile app. You connect one only on the web, and then it works in the mobile app too.

1. On your computer, go to [gemini.google.com](https://gemini.google.com).
2. At the bottom, click **Settings**, then **Connected Apps**. If you do not find **Connected Apps**, first click **Personal Intelligence**.
3. Under "Custom apps", click **Add a custom app**.
4. Enter your connector URL, for example `https://kioku.example.workers.dev/mcp`. Kioku supports dynamic client registration, so leave **Advanced features** closed.
5. Click **Next** and follow the instructions on the screen. Kioku opens. Sign in with GitHub, then approve the connection as described in [Allow saving](README.md#allow-saving).

To make sure Gemini uses Kioku for a prompt, type `@` and choose it. Gemini asks you to confirm each write action.

## Connect Gemini CLI

```sh
gemini mcp add --transport http --scope user kioku https://<your-host>/mcp
```

The command writes the server to `~/.gemini/settings.json`. Gemini CLI finds Kioku's authorization server and registers itself with dynamic client registration. To ask for both scopes, add an `oauth` block to the server:

```json
{
  "mcpServers": {
    "kioku": {
      "httpUrl": "https://<your-host>/mcp",
      "oauth": {
        "enabled": true,
        "scopes": ["memory:read", "memory:write"]
      }
    }
  }
}
```

Then run `/mcp auth kioku` in Gemini CLI and sign in with GitHub in the browser.

To use a personal access token instead ([tokens.md](../tokens.md)), add `--header "Authorization: Bearer $KIOKU_TOKEN"` to the `gemini mcp add` command. The command saves the value of the token in `settings.json`, so keep that file private.

**Check:** in Gemini CLI, run `gemini mcp list` (or `/mcp` in a session). The Gemini app has no list command. In both, ask `Call Kioku memory_status`. It should answer with your GitHub login and the scopes `memory:read` and `memory:write`.

## Custom instructions

- **Gemini app:** at the bottom of [gemini.google.com](https://gemini.google.com), click **Settings**, then **Personal Intelligence**, then **Instructions for Gemini**. Click **Add +**, paste the full text from [setup.md](setup.md#3-add-custom-instructions), and click **Submit**.
- **Gemini CLI:** put the full text in `~/.gemini/GEMINI.md`, the file for preferences across projects.

## Scheduled tasks

The Gemini app can schedule a prompt (up to 10 active schedules), but Google's help article does not say that a schedule can use a custom app. Gemini CLI has no documented scheduler. To save to Kioku or review it each day, use another agent ([scheduled-tasks.md](scheduled-tasks.md)).

## The CLI

Gemini CLI has a shell, so it can also use the `kioku` CLI ([README.md](README.md#the-kioku-cli-for-agents)) with `KIOKU_ORIGIN` and `KIOKU_TOKEN` set.

## Limits

- Kioku has not been tested with the Gemini app or Gemini CLI. Check the connection with `memory_status` before you rely on it.
- Google does not document which scopes the Gemini app asks for. If `memory_status` shows only `memory:read`, the app can only read.
- Gemini may share information from your chat with a custom app. Kioku keeps what an agent saves, so read what it saves in the dashboard.

## Troubleshooting

- **Custom apps do not appear.** Check the requirements above: a personal account, the US, English and History on.
- **Gemini CLI says that Kioku needs authentication.** Run `/mcp auth kioku`. Run `gemini mcp list` from your shell to see connection errors.
- **The agent cannot save.** See [The agent cannot save](README.md#the-agent-cannot-save).

## Sources

Read on 2026-11-27.

- Google, [Connect & manage custom apps for Gemini Apps](https://support.google.com/gemini/answer/17209137)
- Google, [Manage what Gemini remembers about you and customize responses](https://support.google.com/gemini/answer/16598625)
- Google, [Schedules in Gemini Apps](https://support.google.com/gemini/answer/16316416)
- Gemini CLI, [MCP servers with Gemini CLI](https://geminicli.com/docs/tools/mcp-server/) and [Memory files](https://geminicli.com/docs/tools/memory.md)
