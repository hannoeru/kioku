# Export

`GET /api/export` downloads the whole vault as one zip: `notes/<vault>/<path>.md` for every note with any status, in the mirror file format, and `manifest.json`. The vault Durable Object is the source, so the export does not wait for the Queue. The route accepts only personal access tokens (PATs).

## Sub-features

- `zip` answers 200 with `Content-Type: application/zip` and `Content-Disposition: attachment; filename="kioku-<vault>-<YYYY-MM-DD>.zip"`. The system `unzip` lists and extracts it, Japanese paths included.
- `statuses` includes active, superseded and archived notes.
- `mirror-format` gives each note file the same bytes as its R2 mirror object.
- `manifest` has `format: 1`, `vault`, `exported_at` and `{ id, path, version, status }` for each note.
- `refusals` answers 401 with no token or an unknown token, and 403 for a vault outside the token.

## How to get to it (user POV)

- `curl -fOJ -H "Authorization: Bearer $KIOKU_TOKEN" https://<host>/api/export` (see `docs/tokens.md`).

## Driving it with kioku-verify

Preconditions:

- Baseline from the README. The token from `$V token $RUN` exists.

- **Seed.** Write four notes, then supersede one and archive one:
  - `$V mcp $RUN memory_write '{"title":"Kioku primary store","body":"Kioku keeps notes in one Durable Object per vault.","type":"decision","topic_key":"kioku/primary-store"}'`
  - `$V mcp $RUN memory_write '{"title":"日本語のノート","body":"記憶は Durable Object にあります。","type":"note","path":"メモ/日本語のノート"}'`
  - `$V mcp $RUN memory_write '{"title":"Old laptop","body":"The owner used a 2019 laptop.","type":"fact"}'` and keep its `id` as `$L`.
  - `$V mcp $RUN memory_write '{"title":"Kioku primary store v2","body":"Kioku keeps notes in SQLite inside the vault Durable Object.","type":"decision","topic_key":"kioku/primary-store","supersede_topic":true}'`
  - `$V mcp $RUN memory_forget '{"ids":["'$L'"],"mode":"archive","reason":"sold","confirm":true}'`
  - Poll `$V mirror` for each path until `decision/kioku-primary-store` and `fact/old-laptop` show `version: 2`, and the other two exist.
- **Download.** Run `Z=$($V export $RUN)`. It prints the path of the saved zip. The evidence `.txt` next to it holds the status and the headers. Expect HTTP 200 and `filename="kioku-personal-<today>.zip"`.
- **List.** Run `unzip -l "$Z"`. Expect the four note files, `notes/personal/メモ/日本語のノート.md` readable, and `manifest.json`.
- **Compare.** For each path, `unzip -p "$Z" "notes/personal/<path>.md"` equals the `$V mirror $RUN <path>` output. `mirror` prints with `console.log`, so drop its last newline before you compare.
- **Manifest.** `unzip -p "$Z" manifest.json` lists the four notes with `superseded`, `archived` and `active` statuses and the versions from the mirror.
- **Refusals.**
  - `$V http $RUN GET /api/export` gives 401 with `WWW-Authenticate: Bearer realm="kioku", error="invalid_token"`.
  - `KIOKU_VERIFY_TOKEN=kioku_pat_<43 random base64url characters> $V export $RUN` gives 401.
  - `$V export $RUN 'vault=work'` gives 403 `Vault "work" is not available to this token.`

## Gotchas

- An OAuth access token needs the GitHub sign-in, so this harness cannot show its 401. `packages/worker/test/export.test.ts` covers it. Report it as unverified here.
- An empty vault gives a zip with only `manifest.json`. Seed first.
- Write your own logs with a name that does not end in `.txt`. The helper numbers evidence files by counting the `.txt` files in `evidence/`.
