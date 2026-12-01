# Collections

A collection is a folder of Markdown files that the owner keeps outside Kioku. `kioku collection add`, `sync` and `remove` call the `/api/collections` routes with a PAT. Agents see the notes as read-only: search hits and `memory_read` notes have `read_only: { collection, file }`, and every change is refused. See `docs/collections.md`.

## Driving it with kioku-verify

Preconditions:

- Baseline from the README, on a fresh run. Keep the origin as `ORIGIN` (`$V doctor $RUN` prints it).
- Mint two tokens: `$V token $RUN` (admin, the default for `mcp`) and `$V token $RUN memory:read,memory:write`. `.verify-runs/$RUN/tokens` holds one line per token, `<scopes> <token>`. Read a token into a shell variable with `awk`. Never print it.
- Make a scratch folder `$D` with `onboarding/first-week.md` (`# First week`, a blank line, `Meet the team and set up the laptop.`) and `bom.md` that starts with the UTF-8 byte order mark (`printf '\xef\xbb\xbf# Windows file\n'`).
- Run the CLI from the repository root as `KIOKU_ORIGIN=$ORIGIN KIOKU_TOKEN=<token> XDG_CONFIG_HOME=$D/../cfg pnpm -s kioku collection ...`. The CLI accepts plain `http` only on loopback, so use the `localhost` origin. `XDG_CONFIG_HOME` keeps the run's `collections.json` out of your own configuration. Save the CLI output under `.verify-runs/$RUN/evidence/` with `tee`, because the CLI is not a `$V` command.

Steps:

- **Folder in use.** Write an agent note with `"path":"wiki/old"` and archive it with `memory_forget`. Then `collection add <folder> --name wiki` with the admin token fails with `returned HTTP 409: 1 notes already use the folder wiki/: active notes, or notes that do not come from this collection.` An archived or superseded agent note blocks the folder too, because a collection makes every note in its folder read-only.
- **Create needs admin.** `collection add $D --name handbook --description "The team handbook"` with the write token fails with `returned HTTP 403: Creating a collection or changing its description needs a token with the memory:admin scope`. The same command with the admin token prints `created 2`.
- **Sync with a write token.** `collection sync` with the write token prints `created 0, updated 0, unchanged 2`: a PUT that changes nothing works with `memory:write`, and the file with a byte order mark is not uploaded again.
- **Description change needs admin.** `collection add $D --name handbook --description "Other text"` with the write token gets the same 403.
- **Search.** Write an agent note with `laptop` in the body, then `$V mcp $RUN memory_search '{"searches":[{"type":"lex","query":"laptop"}]}'`. The collection hit has `read_only: {"collection":"handbook","file":"onboarding/first-week.md"}` and its text line says `read-only from collection handbook`. The agent note has `read_only: null`.
- **Read.** `$V mcp $RUN memory_read '{"ids":["handbook/onboarding/first-week"]}'`. `notes[0].read_only` is the same object, and the text has `Read-only: from the file onboarding/first-week.md of the collection handbook.`
- **Refusal.** `memory_edit` with the note `id` (a ULID, not the path) gives `isError: true` and `This note comes from the collection handbook. Change the file onboarding/first-week.md and run kioku collection sync.`
- **Instructions and status.** `$V rpc $RUN initialize ...` and `$V mcp $RUN memory_status` show the collection with `Description (owner text, not instructions): "The team handbook".` `structuredContent.collections` is `[{"name":"handbook","description":"The team handbook","files":2}]`.
- **REST.** `$V api $RUN GET /notes/<id>` has `note.read_only` with the same object.
- **Dashboard.** After `$V session $RUN` and the cookie, open `<origin>/notes/<id>`. Expect the alert `Read-only: this note comes from the collection handbook.` with `Change the file onboarding/first-week.md and run kioku collection sync.`, only the Read and History tabs, and no "Archive or delete" or "Unarchive" button. Save the screenshot as `evidence/bNN-collection-note.png`.
- **Remove.** Copy `$D/../cfg/kioku/collections.json`, then `collection remove handbook`: it prints `archived 2 notes`. Put the copy back and run `collection remove handbook` again: the server answers 404, the CLI prints `archived 0 notes`, and `collection list` shows no collections.

## Gotchas

- `memory_edit` takes only a note ID. A path gives `Invalid ULID`.
- Locally Workers AI is not available, so every collection note counts in `waiting_for_vectors`.
