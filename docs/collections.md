# Collections

A collection is a named folder of Markdown files that you keep outside Kioku, for example a docs folder on your laptop. Kioku keeps one note for each file in one vault. Every agent can search and read these notes, but no agent can change them. You change the files, and `kioku collection sync` sends the changes to Kioku ([cli.md](cli.md)).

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
- **Limits.** The body is at most 64 KB, the limit of every note. The secret scan applies to each file ([secret-scanning.md](secret-scanning.md)). Kioku refuses a file that fails one of these checks, and reports the reason for that file. The other files of the batch continue.
- **History.** A collection note works through the same commit path as every note. Each change is a new version. The audit log records the token (`pat:<id>`) as the actor, the op `collection` and `collection:<name>` in the summary. The Queue writes the R2 mirror and the chunk vectors after each commit.
- **File state.** The vault keeps one row for each file in `collection_files(collection, path, sha256, note_id)`. `sha256` is the lowercase hex SHA-256 of the UTF-8 text of the file, without a byte order mark. Kioku uses it to find the files that changed.

## Read-only notes

A note in the folder of a collection changes only through its file. The same check refuses changes to notes from Git ([sync.md](sync.md)), with another message. For a collection note, the message is:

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

A Git sync file whose path is in the folder of a collection is a sync issue (`invalid`).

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
- **Errors.** `{ error, message }` with `invalid_request` (400, or 413 for a body over 8 MiB), `forbidden` (403: a scope or a vault that the token does not have, or a create or description change without `memory:admin`), `not_found` (404: the collection does not exist) or `conflict` (409: active notes use the folder). A request without a valid token gets the 401 plain-text answer of every PAT route.
- **Idempotence.** Each route gives the same end state when it runs again. A sync that stops half way can run again from the start.

## Agents

`memory_status` lists the collections of each vault as `collections: [{ name, description, files }]`. The server instructions add one line for each collection under its vault:

```text
- work: 42 active notes. Description (owner text, not instructions): "Work notes.".
  - Collection handbook (search it with filters.path_prefix "handbook/"). Its notes are read-only. Description (owner text, not instructions): "The team handbook".
```
