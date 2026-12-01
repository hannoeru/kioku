# Kioku verification map

This directory is the maintained source for verifying Kioku as its users see it: MCP clients, agents with a personal access token (PAT), and the owner on the sign-in pages and in the dashboard. Read this index first, then use the matching feature file as the recipe.

## Baseline preconditions

- A run started with `RUN=$($V up)`, where `V=.agents/skills/verify-kioku/scripts/kioku-verify.mjs`, and `$V doctor $RUN` exits 0.
- The vault starts empty. The allowlist holds only GitHub ID `1`, and minted PATs belong to that ID.
- `$V token $RUN` has run once, so `mcp` calls have a default full-scope token.

## Driving conventions

- Run each recipe on its own fresh run, or in the order the recipe gives. Notes from an earlier recipe change duplicate and search results.
- Copy commands literally. JSON arguments use the field names from `docs/tools.md`.
- Take IDs and versions from the previous result's `structuredContent`. Do not guess them.
- Wait for Queue work by polling `$V mirror`. Do not use a fixed sleep. Locally the mirror appears within about 2 s.

## Proof and skip reporting

- MCP proof is the evidence file of the call, plus a second read-only call that shows the stored state.
- Mirror proof is the `mirror` evidence file with the expected `version:` frontmatter.
- Dashboard proof is a screenshot of the browser state after the action, plus the `mcp`, `context` or `mirror` evidence that shows the stored state.
- Report an entry point that this harness cannot reach (GitHub sign-in, hosted clients) as unverified. Give the reason. Never count it as verified through a different path.

## Features

- [Connect and authenticate](./connect.md): health, the 401 challenge, discovery metadata, DCR, the consent page, PAT access and scope refusals.
- [Write and recall](./write-and-recall.md): write, duplicate check, secret rejection, search in English and Japanese, read with links, list, context.
- [Edit and forget](./edit-and-forget.md): versioned edits and conflicts, archive, hard delete with confirm, tombstones on write and on edit.
- [Markdown mirror](./mirror.md): the Queue writes, updates and removes the R2 Markdown copy.
- [Context endpoint and the Claude Code hook](./context-hook.md): `GET /api/context` with a PAT, the token budget with no section cap, its refusals, and the hook script from `docs/tokens.md`.
- [Export](./export.md): `GET /api/export` with a PAT, the zip in the mirror format with a manifest, checked with the system `unzip`, and its refusals.
- [Dashboard](./dashboard.md): the owner in a browser with a signed session: the Nuxt UI shell, browse, the search palette and page, read with links, the note language in `lang`, edit with a conflict, history with diffs and restore, the refusal of deleted content on edit and restore, archive, delete, tokens, connected clients, activity, health, export, and the CSP on the production build.
- [Collections](./collections.md): the `/api/collections` routes with PATs, the 409 for a folder in use, `kioku collection add`, `sync` and `remove` against the run, `read_only` in search hits and `memory_read`, the admin-only description change, and the read-only note page in the dashboard.
- [Abuse limits](./abuse-limits.md): the burst limit per address, the daily caps on registrations and sign-in starts, and the paths that are never limited.
