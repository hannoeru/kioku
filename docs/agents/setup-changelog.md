# Kioku setup prompt changelog

The [latest setup prompt]({{origin}}/setup) is version **0.1.0**. Your Kioku serves this page at `{{origin}}/setup/changelog`.

## Version 0.1.0, 2026-11-27

- First published setup prompt. An agent connects Kioku's MCP server, confirms the connection with `memory_status`, and asks for one choice: Shared memory or Save only when I ask.
- The agent saves the choice, the setup version, the agents that ran setup and the user's exclusions as one pinned note with the topic key `kioku/agent-setup`.
- Custom instructions in two sizes: a short text that fits ChatGPT's 1,500-character limit, and a full text for other agents.
- A daily task, after a clear yes, saves new memories from approved sources and checks `{{origin}}/setup` for a newer version. It only proposes updates.
- The agent brings its own built-in memories into Kioku, after a search for each one.
