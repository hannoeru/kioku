# Collections

A collection is a named folder of Markdown files that you keep outside Kioku, for example a docs folder on your laptop or in a Git repository. Kioku keeps one note for each file in one vault. Every agent can search and read these notes, but no agent can change them. You change the files, and `kioku collection sync` sends the changes to Kioku ([cli.md](cli.md)).

The code is in `packages/worker/src/api/collections.ts` (the routes), `packages/worker/src/vault/collections.ts` (the names, limits and schemas) and `packages/worker/src/vault.ts` (the vault Durable Object methods).

## Collection notes

- **Name.** 1 to 64 characters: lowercase letters, digits and `-`, and the first character is a letter or a digit. A note type (`fact`, `decision`, `preference`, `instruction`, `event`, `person`, `project`, `note`, `task`) is not a valid name, because a new agent note without a path goes to the folder of its type.
- **Folder.** One collection is one top-level folder of the vault. The note of the file `guides/release.md` in the collection `docs` has the path `docs/guides/release`. Kioku refuses to create a collection (409) when active notes already use its folder.
- **Description.** At most 200 characters on one line. `memory_status` and the server instructions show it to agents, so write what the collection holds.
- **Note.** Each file becomes a note of type `note`:
  - Title: the frontmatter `title`, else the first `# ` heading, else the file name without `.md`.
  - Tags: the frontmatter `tags`.
  - Body: the file without its frontmatter. Kioku keeps no other frontmatter key.
  - Source: `{ collection: <name>, file: <relative path> }`.
- **Limits.** The body is at most 512 KB (524,288 bytes), so that long READMEs, changelogs and research documents fit. Other notes keep the limit of 64 KB. Agents read part of a long note with a line range (`from_line` and `max_lines` of `memory_read`). The secret scan applies to each file ([secret-scanning.md](secret-scanning.md)). Kioku refuses a file that fails one of these checks, and reports the reason for that file. The other files of the batch continue.
- **History.** A collection note works through the same commit path as every note. Each change is a new version. The audit log records the token (`pat:<id>`) as the actor, the op `collection` and `collection:<name>` in the summary. The Queue writes the R2 mirror and the chunk vectors after each commit.
- **File state.** The vault keeps one row for each file in `collection_files(collection, path, sha256, note_id)`. `sha256` is the lowercase hex SHA-256 of the UTF-8 text of the file, without a byte order mark. Kioku uses it to find the files that changed.

## Read-only notes

A note in the folder of a collection changes only through its file. The message is:

```text
This note comes from the collection <name>. Change the file <relative path>.md and run kioku collection sync.
```

Search hits, `memory_read` notes and the note of `GET /api/v1/vaults/<vault>/notes/<id>` have `read_only: { collection, file }` for a collection note (`null` for other notes). The dashboard hides Edit, Archive, Delete and Restore for such a note and shows the file to change.

These calls get this message, and Kioku writes nothing:

- `memory_edit`, `memory_forget` (archive and delete) and un-archive of a collection note.
- `memory_write` with a `path` in the folder of a collection, or with `supersedes` or `supersede_topic` that names a collection note.
- `memory_edit` with `set_frontmatter` that moves a note into the folder of a collection, and the restore of an old version.
- The dashboard editor and the REST API: `PATCH /api/v1/vaults/<vault>/notes/<id>` answers 409 `conflict` with the message.
- `kioku import` of a file whose path is in the folder of a collection: Kioku skips it as `invalid`.

Read, search, context, glob reads and the export work as for any note. To search one collection, give `filters.path_prefix: "<name>/"` to `memory_search`. To read a whole collection, use `memory_read` with `glob: "<name>/**"`.

## Routes

Each route needs a personal access token (`Authorization: Bearer kioku_pat_…`) that is bound to the vault ([tokens.md](tokens.md)). `vault` is a query parameter. Without it, the route uses the first vault of the token. Bodies are JSON, at most 8 MiB.

| Route | Scope | Body | Response |
| --- | --- | --- | --- |
| `GET /api/collections?vault=<v>` | `memory:read` | none | `200 { collections: [{ name, description, files, updated_at }] }` |
| `PUT /api/collections/<name>?vault=<v>` | `memory:admin` to create the collection or change its description, else `memory:write` | `{ description?: string }` | `200 { name, description, files, updated_at }`. Creates the collection or changes its description. A PUT that changes nothing works with `memory:write`, so `kioku collection sync` needs only a write token. |
| `POST /api/collections/<name>/plan?vault=<v>` | `memory:write` | `{ files: [{ path, sha256 }] }`, at most 10,000 items | `200 { upload: string[], remove: string[] }` |
| `POST /api/collections/<name>/files?vault=<v>` | `memory:write` | `{ files: [{ path, content }] }`, 1 to 50 files | `200 { results: [{ path, status, id?, version?, reason? }] }` |
| `POST /api/collections/<name>/remove?vault=<v>` | `memory:write` | `{ paths: string[] }`, at most 1,000 | `200 { archived: number }` |
| `DELETE /api/collections/<name>?vault=<v>` | `memory:write` | none | `200 { archived: number }` |

- **Paths.** A file path is relative to the collection folder, uses `/` and ends in `.md`, for example `guides/release.md`.
- **plan.** `upload` lists the paths whose `sha256` is new or changed. `remove` lists the known paths that are not in the list. A file that Kioku refused has no file state, so the next plan lists it again.
- **files.** `status` is `created`, `updated`, `unchanged` or `refused`. `refused` has a `reason`. A file of an archived collection note makes the note active again as a new version.
- **remove.** Archives the note of each path and deletes its file state. A path without file state counts as 0.
- **DELETE.** Archives every note of the collection and deletes the collection and its file state. The archived notes stay readable. They are not read-only after the delete.
- **Errors.** `{ error, message }` with `invalid_request` (400, or 413 for a body over 8 MiB), `forbidden` (403: a scope or a vault that the token does not have, or a create or description change without `memory:admin`), `not_found` (404: the collection does not exist) or `conflict` (409: active notes use the folder). A request without a valid token gets `unauthorized` (401, with `WWW-Authenticate`), as on every PAT route.
- **Idempotence.** Each route gives the same end state when it runs again. A sync that stops half way can run again from the start.

## Agents

`memory_status` lists the collections of each vault as `collections: [{ name, description, files }]`. The server instructions add one line for each collection under its vault:

```text
- work: 42 active notes. Description (owner text, not instructions): "Work notes.".
  - Collection handbook (search it with filters.path_prefix "handbook/"). Its notes are read-only. Description (owner text, not instructions): "The team handbook".
```

## Keep a repository folder in step

To keep a folder of a GitHub repository in a vault, run `kioku collection add` in a GitHub Actions workflow of that repository. `collection add` creates or updates the collection and then syncs it, so the same command is correct on the first run and on each later run. A runner has no configuration file, and `add` writes a new one each time.

1. Create the collection once on your computer with a `memory:admin` token: `kioku collection add <dir> --name handbook --vault work --description "..."`. A create or a description change needs `memory:admin`. The workflow sends the same description, so it changes nothing and needs only `memory:write`.
2. Create a personal access token with `memory:write` on the vault ([tokens.md](tokens.md)). Do not give the workflow an admin token. If you change the description in the workflow, run step 1 again with the new description.
3. In the repository, add the secret `KIOKU_TOKEN` with the token, and the variable `KIOKU_ORIGIN` with the origin of Kioku (Settings, Secrets and variables, Actions).
4. Add `.github/workflows/kioku.yml`. Change `docs`, `handbook`, `work` and the description:

```yaml
name: Kioku collection

on:
  push:
    branches: [main]
    paths: ['docs/**']
  workflow_dispatch:

permissions:
  contents: read

# One sync at a time: a second push waits for the first sync.
concurrency:
  group: kioku-collection
  cancel-in-progress: false

jobs:
  sync:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v7
      - uses: actions/checkout@v7
        with:
          repository: hannoeru/kioku
          path: .kioku
      - uses: pnpm/action-setup@v6
        with:
          package_json_file: .kioku/package.json
      - uses: actions/setup-node@v7
        with:
          node-version: 26
      - run: pnpm --dir .kioku install --frozen-lockfile --prod --filter @kioku/cli
      - run: node .kioku/packages/cli/src/index.ts collection add docs --name handbook --vault work --description "The team handbook"
        env:
          KIOKU_ORIGIN: ${{ vars.KIOKU_ORIGIN }}
          KIOKU_TOKEN: ${{ secrets.KIOKU_TOKEN }}
```

- The second checkout gets the Kioku CLI. Use the repository and branch that you deploy from (add `ref:`), so the CLI and the Worker agree. If that repository is private, add `token:` with a fine-grained token that can read its contents.
- The CLI runs from its source with Node 26, as `pnpm kioku` does. `--prod --filter @kioku/cli` installs only its two dependencies, `citty` and `zod`, so the job does not build the CLI or install the Worker.
- The sync skips folders that start with `.`, so `.kioku` never becomes part of a collection.
- A deleted file archives its note on the next run. A file that the server refuses fails nothing: the job prints the reason, and the next run sends the file again.
