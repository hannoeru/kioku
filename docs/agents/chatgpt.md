# ChatGPT (web and desktop app)

ChatGPT on the web connects to Kioku as a custom MCP server, which ChatGPT installs as a plugin. In the ChatGPT desktop app you can also install the Kioku plugin that `kioku plugin chatgpt` writes ([codex.md](codex.md#connect-with-the-plugin)). It adds the kioku-memory skill.

Fastest: tell ChatGPT `Read <origin>/setup and set up Kioku for me.` ([setup.md](setup.md)).

## Check your plan

ChatGPT connects to Kioku from OpenAI's servers, not from your computer. A Kioku on `workers.dev` or on your own domain works. A Kioku on `localhost` does not.

| Plan | What works |
| --- | --- |
| Business, Enterprise, Edu | Recall and save. On Business, only admins and owners can add a custom MCP server. |
| Pro | Recall only. OpenAI allows custom MCP servers on Pro only for read tools, so the agent can search and read your memory but cannot save to it. |
| Free, Go, Plus | OpenAI's help center does not say. If **Add custom MCP server** appears under Plugins, try it. |

## Connect

Use ChatGPT on the web. You cannot add a custom MCP server in the mobile apps.

1. Open **Plugins**.
2. Click the plus button, then **Add custom MCP server**.
3. Enter the name `Kioku` and, if you like, the description "My long-term memory, shared by all my AI tools".
4. Under **Connection**, enter your connector URL, for example `https://kioku.example.workers.dev/mcp`.
5. Under authentication, choose OAuth. Leave the client details empty. ChatGPT registers itself with Kioku.
6. Read the risk warning and tick **I understand and want to continue**.
7. Click **Create as a plugin**. ChatGPT lists the Kioku tools. Install the plugin.
8. Kioku opens. Sign in with GitHub, then approve the connection as described in [Allow saving](README.md#allow-saving).

To use Kioku in a chat, type `@` in the message box and choose Kioku. ChatGPT asks you to confirm before a tool changes something. Kioku marks its search and read tools as read-only, so ChatGPT asks only when the agent saves, edits or forgets a note.

On ChatGPT Business, an admin or owner adds the server and then publishes it for the workspace. Members find it under **Settings**, **Plugins**.

**Check:** ChatGPT has no list command. In a chat with Kioku turned on, ask `Call Kioku memory_status`. It should answer with your GitHub login and the scopes `memory:read` and `memory:write`.

## Custom instructions

On the web and in the desktop app, open **Settings**, then **Personalization**. Turn on **Enable customization** and paste into **Custom Instructions**. In the iOS and Android apps, open **Settings**, then **Customize ChatGPT**.

Use the short text from [setup.md](setup.md#3-add-custom-instructions). Free and Go allow 1,500 characters of custom instructions, and the other plans 5,000. The short text with a typical origin is about 1,000 characters, so it fits beside a short text of your own.

## Scheduled tasks

ChatGPT calls a scheduled prompt a scheduled task. A task that you create in ChatGPT Work can use plugins, and Kioku connects to ChatGPT as a plugin. The prompts are in [scheduled-tasks.md](scheduled-tasks.md). On Pro, OpenAI allows read tools only, so a save task cannot work there. A review task can.

Free and Go can have 3 active tasks, Plus 5, Business and Edu 10, Pro and Enterprise 15.

1. Test the prompt in a regular chat first. Start a Work chat, type `@`, choose Kioku and paste the prompt. Check the result.
2. In the same chat, tell ChatGPT when to run it again, for example "Run this every day at 18:00." ChatGPT turns the request into a scheduled task. You can also open **Scheduled** in the sidebar and select **New task**.
3. Open **Scheduled** and check the next run.
4. Under **Settings > Notifications**, select **Push**, **Email** or both. Then you know when a run waits for you.

To capture what you settle in one long chat, schedule the task inside that chat and use `this chat` as the source. A task in a chat uses the context of that chat. A standalone task starts a new chat at each run.

A review task runs to the end without you, because Kioku marks its search, read, list and context tools as read-only. A save task stops: ChatGPT asks you to confirm each tool that is not marked read-only, and a scheduled task that needs approval pauses until you review it. So use the ChatGPT save task as a draft: the run finds the items, and you approve each `memory_write` or `memory_edit` in **Scheduled**. If you do not want to approve each save, use the Claude app or Grok Bot for the save task.

## Limits

- On Free, a recurring task runs at most once a day, in a flexible window such as morning or night. Hourly schedules and exact times need a paid plan.
- A task in a project cannot read the files of that project.
- A task pauses when its chat is archived or deleted, or when it is inactive for a long time.
- Each run uses your plan's usage, also when it posts nothing.

## Troubleshooting

- **The agent ignores your memory.** Choose Kioku with `@` in the chat, and check that the custom instructions are saved.
- **A scheduled task is paused.** Open **Scheduled**. Approve the waiting action, or resume the task.
- **A run did not use Kioku.** Name the tool in the prompt, for example `Use the "Kioku" app's "memory_search" tool`, and say "Do not use other tools". OpenAI gives this advice for custom MCP plugins.
- **The agent cannot save, or the connector does not connect.** See [If something goes wrong](README.md#if-something-goes-wrong).

## Sources

Read on 2026-11-27. ChatGPT changes these rules often, so trust what your own settings show.

- OpenAI, [Connecting custom MCP servers in ChatGPT](https://help.openai.com/en/articles/12584461-creating-custom-mcp-apps-in-chatgpt) and [Add custom MCP server](https://developers.openai.com/api/docs/guides/custom-mcp-server)
- OpenAI, [ChatGPT Custom Instructions](https://help.openai.com/en/articles/8096356-chatgpt-custom-instructions)
- OpenAI, [Scheduled tasks in ChatGPT](https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt), [Scheduled tasks (ChatGPT Learn)](https://learn.chatgpt.com/docs/automations) and [Set up scheduled tasks](https://learn.chatgpt.com/training/walkthroughs/scheduled-tasks)
