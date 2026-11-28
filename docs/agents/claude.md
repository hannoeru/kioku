# Claude (claude.ai, desktop and mobile apps)

Claude connects to Kioku as a custom connector. You add it once on the web or in the desktop app, and then it works in the Claude apps on your phone too. For Claude Code, see [claude-code.md](claude-code.md).

Fastest: tell Claude `Read <origin>/setup and set up Kioku for me.` ([setup.md](setup.md)).

## Check your plan

Claude connects to Kioku from Anthropic's servers, not from your computer. A Kioku on `workers.dev` or on your own domain works. A Kioku on `localhost` does not.

| Plan | What works |
| --- | --- |
| Free | One custom connector. Kioku can be that one. |
| Pro, Max | Kioku and other custom connectors. |
| Team, Enterprise | An owner adds Kioku for the organization first. Then each member connects. |

## Connect

Fastest on a Free, Pro or Max plan: open this link. It opens **Add custom connector** with the name `Kioku` and your connector URL filled in. Check the values, click **Add**, then sign in with GitHub and approve the connection as described in [Allow saving](README.md#allow-saving).

https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Kioku&connectorUrl={{mcp_url_encoded}}

The served copy of this page at `<origin>/setup/claude` has your address in the link. To do it by hand:

1. In Claude, open **Customize**, then **Connectors**.
2. Click **+ Add**, then **Add custom connector**.
3. Enter the name `Kioku` and your connector URL, for example `https://kioku.example.workers.dev/mcp`. Click **Continue**.
4. Choose **Sign in now**. For the OAuth client, keep **Use Claude's published identity (Recommended)**. Click **Add**.
5. Kioku opens. Sign in with GitHub, then approve the connection as described in [Allow saving](README.md#allow-saving).

On Team and Enterprise plans, an owner adds Kioku for the organization first. This link opens the organization's **Add custom connector** form with Kioku filled in:

https://claude.ai/admin-settings/connectors?modal=add-custom-connector&connectorName=Kioku&connectorUrl={{mcp_url_encoded}}

Or the owner does steps 1 to 4 under **Organization settings**, **Connectors**, **Add**, **Custom**, **Web**. Then each member opens **Customize**, **Connectors**, finds Kioku and clicks **Connect**.

A connector is not on in every chat. To use Kioku in a chat, click **+** in the lower left, then **Connectors**, and turn on Kioku.

**Check:** Claude has no list command. In a chat with Kioku turned on, ask `Call Kioku memory_status`. It should answer with your GitHub login and the scopes `memory:read` and `memory:write`.

## Custom instructions

Click your initials in the lower left, then **Settings**, then **Your Claude** (**Account** in the older layout). Paste into **Instructions** (**Instructions for Claude** in the older layout). Use the full text from [setup.md](setup.md#3-add-custom-instructions), with your origin, the setup version and your save mode filled in. The setup guide fills them for you.

## Scheduled tasks

In the Claude app (claude.ai, Claude Desktop and Claude Mobile), a scheduled task runs as its own Cowork session in the cloud. It can use the connectors and plugins of your account, and it runs when your computer is asleep. Use the prompts in [scheduled-tasks.md](scheduled-tasks.md).

You need a Pro, Max, Ultra, Team or Enterprise plan. The Free plan has no scheduled tasks. Check that the Kioku approval page gave the connector `memory:write`.

Your message box shows one of two layouts.

If the message box does not show "Chat" and "Cowork" options, you have the new Claude experience:

1. In any conversation, describe the task and how often it runs, for example "Every day at 18:00, run this prompt:" followed by the prompt.
2. Answer the questions that Claude asks about the schedule or the task.
3. Check the task name, the schedule and the instructions that Claude proposes, then click **Schedule**.

If the message box shows "Chat" and "Cowork":

1. Click **Scheduled** in the left sidebar.
2. Click **New task**, then choose **Set up manually**.
3. Enter the task name and the prompt. Choose the approval mode and the frequency: hourly, daily, weekly, on weekdays, or manually.
4. Leave the folder empty. A task with a folder runs only while your computer is awake and Claude Desktop is open.
5. Click **Save**.

Before you rely on the task, open it from **Scheduled**, run it once and read the session. Each run is a Cowork session that you open from **Scheduled**. The Activity page of the Kioku dashboard shows each save with the name of the client, for example Claude.

## Limits

- Add the connector on the web or in the desktop app. After that it works in the mobile apps too.
- If a Kioku tool is set to "Always ask", a scheduled task may wait for your answer or end without the tool. Anthropic explains this setting in the help article "Have Claude always ask before using a connector tool".
- The help article does not list the names of the approval modes of a scheduled task. Choose the mode that lets Claude act without asking.
- Each scheduled run uses your plan's usage.

## Troubleshooting

- **The agent ignores your memory.** Check that Kioku is turned on in the chat (**+**, **Connectors**), and that the custom instructions are saved.
- **A scheduled run did not call Kioku.** Check that Kioku is connected under **Customize > Connectors**, and name the Kioku tools in the prompt.
- **A scheduled run waits for an answer.** A Kioku tool is set to "Always ask", or the approval mode asks. Change one of them.
- **The connector does not connect, or the agent cannot save.** See [If something goes wrong](README.md#if-something-goes-wrong).

## Sources

Read on 2026-11-27. Claude changes these rules often, so trust what your own settings show.

- Anthropic, [Get started with custom connectors using remote MCP](https://support.claude.com/en/articles/11175166)
- Anthropic, [Schedule recurring tasks in Claude Cowork](https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork) and [Claude Cowork and chat are one Claude](https://support.claude.com/en/articles/16761823-claude-cowork-and-chat-are-one-claude)
