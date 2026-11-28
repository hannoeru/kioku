# Claude Code

The Kioku plugin for Claude Code connects the MCP server with OAuth, adds the kioku-memory skill, and can load your notes at the start of each session. For the Claude apps, see [claude.md](claude.md).

Fastest: tell Claude Code `Read <origin>/setup and set up Kioku for me.` ([setup.md](setup.md)). It can run the plugin commands itself.

## Connect with the plugin

In Claude Code:

```text
/plugin marketplace add hannoeru/kioku
/plugin install kioku@kioku
```

Claude Code asks for two values:

- **Kioku origin:** your address with no path and no trailing slash, for example `https://kioku.example.workers.dev`.
- **Context token (optional):** a personal access token with only `memory:read` ([tokens.md](../tokens.md)). Claude Code keeps it in the secure credential store of your system. With a token, each session starts with your pinned and recent notes and the notes about the project folder, as in [Load memory at the start of a Claude Code session](../tokens.md#load-memory-at-the-start-of-a-claude-code-session). Without it, Kioku's server instructions tell the agent to call `memory_context` itself.

Then run `/mcp`, choose `plugin:kioku:kioku` and sign in with GitHub. The plugin asks for `memory:read memory:write`. To change a value later, run `/plugin configure kioku@kioku`.

From a terminal, `claude plugin marketplace add hannoeru/kioku` and `claude plugin install kioku@kioku --config origin=<origin>` do the same.

The plugin has:

- `.mcp.json`: the `kioku` server at `${user_config.origin}/mcp`.
- `hooks/hooks.json` and `scripts/context.sh`: the `SessionStart` hook. It prints nothing and exits 0 when the token is not set, when Kioku is down or after 5 seconds, so it never stops a session. An origin with a trailing slash makes the MCP URL `//mcp`, which Kioku refuses, so the hook then tells Claude to ask you to fix the origin.
- `skills/kioku-memory/`: the skill.

To connect with a personal access token instead of OAuth, for example on a machine without a browser, see [Use the token in Claude Code](../tokens.md#use-the-token-in-claude-code).

**Check:** run `claude mcp list` (or `/mcp` in Claude Code), then ask the agent `Call Kioku memory_status`. It should answer with your GitHub login and the scopes `memory:read` and `memory:write`.

## Custom instructions

Put the full text from [setup.md](setup.md#3-add-custom-instructions) in `~/.claude/CLAUDE.md`, your user instructions for all projects. Do not put it in a project's `CLAUDE.md` or `AGENTS.md`, because a shared repository is not the place for your personal memory rules.

## Scheduled tasks in the cloud

A Claude Code scheduled task (formerly a routine) is a Claude Code session that runs in Anthropic's cloud, with one or more GitHub repositories and the connectors that you select. Use it for a save task whose source is a repository, for example to save the decisions in the commits of the day. The prompts are in [scheduled-tasks.md](scheduled-tasks.md).

You need:

- A Pro, Max, Ultra, Team or Enterprise plan, and a claude.ai sign-in. A Console API key does not work.
- Kioku as a connector on claude.ai ([claude.md](claude.md#connect)). A server that you added with `claude mcp add` or the plugin stays on your computer, so a cloud task does not see it.
- GitHub access to the repository.

Set it up:

1. Go to [claude.ai/code/routines](https://claude.ai/code/routines) and click **New task**. If the button reads **New routine**, click that.
2. Name the task. Paste the save prompt with this source: `the commits on the default branch of this repository (run git log)`.
3. In the **Trigger** row, choose **Schedule** and a daily time. Pick a few minutes past the hour, for example 18:07, because a run on the hour can start several minutes late.
4. In the **Repository** row, select the repository.
5. Keep the **Default** cloud environment. Connector traffic goes through Anthropic's servers, so Kioku needs no allowed domain.
6. Expand **Advanced settings** and open the **Connectors** tab. All your connectors are on by default. Keep Kioku and remove the others.
7. Click **Create**, then **Run now** on the detail page.

From the CLI, `/schedule` creates the same task in a conversation.

Each run opens as a full session under **History**. A row without **Error** or **Cancelled** means that the session ended normally. It does not prove that the work is done, so read the session.

## Scheduled tasks on your computer

A local scheduled task in Claude Code Desktop runs on your computer, only while the app is open and the computer is awake. It can read local files, and it uses your MCP configuration files. Use it when the source is on your computer, for example your Claude Code sessions in `~/.claude/projects/`.

You need Claude Desktop 1.1.5368 or later, and Kioku in Claude Code: the plugin or a token in `.mcp.json` ([tokens.md](../tokens.md#use-the-token-in-claude-code)). For a review task, a token with only `memory:read` is enough.

1. In the **Code** tab, click **Scheduled** in the sidebar, then **New task**. If a menu with **Local** and **Cloud** opens, choose **Local**.
2. Enter a name and the prompt. For the source, use `the Claude Code session files (*.jsonl) in ~/.claude/projects that changed in the last 24 hours`.
3. Expand **Advanced settings**. On the **General** tab, turn on **Only on this computer**.
4. In the **Local folder** row, select a folder.
5. In the **Trigger** card, choose **Daily**.
6. In the toolbar of the instructions box, choose a permission mode and a model. If the mode asks before each tool call, the run waits for you.
7. Click **Create**, then **Run now**.

## The CLI

In a shell where the MCP tools are not connected, Claude Code can use the `kioku` CLI ([README.md](README.md#the-kioku-cli-for-agents)). The skill tells it how.

## Limits

- A custom cron expression of a cloud task cannot run more often than once an hour. Five fields alone are in UTC.
- Scheduled runs count against your subscription usage, and there is a limit of 100 scheduled runs an hour for each account.
- A cloud run starts in auto mode. It still stops for an action that matches an ask rule, or after too many blocked actions.
- Scheduled tasks are in research preview, so their behavior and limits can change.
- A cloud run starts from a new clone. It cannot read files on your computer.
- A local run that is due while the computer sleeps or the app is closed does not run at that time.
- Session files can hold text from tools, such as command output. Kioku refuses a note that looks like it holds a secret ([secret-scanning.md](../secret-scanning.md)), but tell the task to save decisions and preferences, not raw output.

## Troubleshooting

- **`/mcp` shows Kioku as failed.** Check the origin with `/plugin configure kioku@kioku`: no path and no trailing slash. Then sign in again from `/mcp`.
- **`/schedule` returns "Unknown command".** You are signed in with an API key or a cloud provider, or your organization turned scheduled tasks off. Use the web page, or sign in with your claude.ai account.
- **The transcript of a cloud run says that Kioku tools are missing.** Open **Edit** and check the **Connectors** tab.
- **The agent cannot save.** See [The agent cannot save](README.md#the-agent-cannot-save).

## Sources

Read on 2026-11-27.

- Anthropic, [Connect Claude Code to tools via MCP](https://code.claude.com/docs/en/mcp) and [How Claude remembers your project](https://code.claude.com/docs/en/memory)
- Anthropic, [Automate work with scheduled tasks](https://code.claude.com/docs/en/routines) and [Schedule recurring tasks in Claude Code Desktop](https://code.claude.com/docs/en/desktop-scheduled-tasks)
