# Grok (grok.com and Grok Bot)

Grok has two products that can use Kioku. On grok.com and in the Grok app, Kioku is a custom connector with OAuth. Grok Bot, xAI's agent app, connects with a personal access token.

Fastest: tell Grok `Read <origin>/setup and set up Kioku for me.` ([setup.md](setup.md)).

## Connect on grok.com

Go to [grok.com/connectors](https://grok.com/connectors), click **New Connector**, then **Custom**. Enter your connector URL, for example `https://kioku.example.workers.dev/mcp`, and complete the sign-in with GitHub. To use it in a chat, mention the connector with `@`.

xAI's documents do not say how a Grok custom connector signs in. Kioku supports OAuth with dynamic client registration and with a Client ID Metadata Document. After you sign in, call `memory_status` in a chat. If the scopes show only `memory:read`, Grok can only read.

On Grok Business and Enterprise, a team admin must provision a connector before members can use it.

**Check:** Grok has no list command. In a chat, mention Kioku with `@` and ask `Call Kioku memory_status`. It should answer with your GitHub login and the scopes `memory:read` and `memory:write`.

## Grok Bot

Grok Bot is xAI's agent app for desktop and phone. You need Grok Bot access. It comes with Premium, Super and Ultra on The X Subscription, with a paid individual Cursor plan or self-serve Cursor Teams on a legacy plan, or with a linked SuperGrok, SuperGrok Plus, SuperGrok Heavy or X Premium+ subscription. A seat on a self-serve Grok Business plan also works.

Create a personal access token ([tokens.md](../tokens.md#create-a-token)). Name it `grok bot`, so that Kioku's Activity page shows which saves came from the Bot. Give it `memory:read` and `memory:write`, or only `memory:read` for a review task. Do not give it `memory:admin`.

1. In the desktop app, open **Connect apps** in the sidebar.
2. At the bottom, choose **Add a custom connector**.
3. Enter the **Name** `Kioku`. For **Type**, choose **Remote HTTPS**.
4. In **Server URL**, enter your connector URL, for example `https://kioku.example.workers.dev/mcp`.
5. Under **HTTP headers**, add the header `Authorization` with the value `Bearer <your token>`. Leave the OAuth **Client ID** empty.
6. Choose **Add plugin**.

To test it, ask the Bot: "Call Kioku memory_status." The answer shows the token name as the client and the token scopes.

## Custom instructions

- **grok.com:** xAI's documents do not give a settings path for custom instructions, so this page gives none. If your settings show a place for custom instructions, paste the full text from [setup.md](setup.md#3-add-custom-instructions) there.
- **Grok Bot:** a Bot keeps lasting rules in its memory. Send it the full text from [setup.md](setup.md#3-add-custom-instructions) and ask it to remember the text as a lasting rule. To check, ask: "What do you remember about me?"

## Grok Automations

On grok.com and in the Grok app, Grok calls a scheduled prompt an automation. Scheduled automations are available to all users. Email triggers need SuperGrok. The prompts are in [scheduled-tasks.md](scheduled-tasks.md).

1. Go to [grok.com/automations](https://grok.com/automations) and create an automation. You can also ask Grok in a chat to set one up.
2. Paste the prompt. Type `@` and mention the Kioku connector, so that Grok uses it on every run.
3. Choose the schedule: once, daily, weekdays, weekly, monthly or yearly, at a time in your time zone.
4. Choose how Grok reports back: email, app notification, both or neither.
5. Save it, then click **Run now** and open the run.

Each run is a full conversation in the run history of the automation. You can open it and continue the conversation. xAI's documents do not say whether an automation stops for approval before a write tool. Run the save task with **Run now** and check that it saved.

## Grok Bot routines

A routine tells one Bot when to run a job, on a schedule or on an event. Routines run in the cloud while your laptop is closed.

1. In a chat with the Bot, ask: "Every day at 18:00, run this:" followed by the prompt. The Bot creates the routine.
2. Open the routine from the Bot's **Details** tab. Check that **When to run** shows the schedule that you wanted, in the right time zone.
3. Choose **Test**. A test does real work, and the result appears in the Bot's chat.

A new routine does not run when you create it. It waits for its next scheduled time.

### Let it save without you

Auto Review checks each action of the Bot, also a call to a connected app. When an action needs your OK, the Bot shows an approval card. A card that a routine raises expires after 30 minutes, and then the Bot does not do the action.

So that a save task can run while you are away, add a rule. In **Settings → General**, under **Bot**, keep **Auto-review** on and open **Custom rules**:

1. Under **When Grok Bot wants to:**, enter "search, read, list or save notes with the Kioku connector". Under **It should:**, choose **Allow automatically**. Press **Add Rule**.
2. Add a second rule: "forget, archive or delete Kioku notes", with **Ask first**.

An **Allow automatically** rule lets an action run only when the automated review finds no other reason to stop it.

## Limits

- One Bot can have 50 routines. The app keeps the 20 most recent runs of each routine.
- Routine schedules must be at least 5 minutes apart. All your routines together can run 300 times an hour, and one routine 200 times an hour.
- Each run spends usage. An hourly schedule can use a week of usage in a day.
- After a long time away, Grok Bot can pause your routines.
- A Kioku token expires after at most 365 days. Put a new token in the header before then ([Rotate a token](../tokens.md#rotate-a-token)).

## Troubleshooting

- **The routine did not run.** Check that it is not **Paused** and that **When to run** is correct. A run that fails with `Automation run rate limit exceeded` does not run again by itself. Choose **Test**.
- **The Bot says that the app is missing.** Open the app in **Connect apps** and check its status.
- **Kioku refuses the token.** The token expired or you revoked it. Create a new one and change the header.
- **grok.com can only read.** See [The agent cannot save](README.md#the-agent-cannot-save). Use grok.com for review tasks and Grok Bot for save tasks.

## Sources

Read on 2026-11-27. These products change often, so trust what your own settings show.

- xAI, [Automations in Grok](https://x.ai/news/grok-automations) and [Connectors](https://docs.x.ai/grok/connectors)
- xAI, Grok Bot: [Get started](https://docs.x.ai/grok-bot/get-started), [Create and manage Bots](https://docs.x.ai/grok-bot/bots), [Use the computer and apps](https://docs.x.ai/grok-bot/computer-and-apps), [Skills and routines](https://docs.x.ai/grok-bot/skills-routines-and-automations) and [Approvals, security, and privacy](https://docs.x.ai/grok-bot/approvals-security-and-privacy)
