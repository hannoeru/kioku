# Mirror format

The mirror is the Markdown copy of each note in R2. The Queue consumer (`packages/worker/src/indexer/`) writes it after each committed change. The vault Durable Object is the source of truth. You can rebuild a vault from its mirror alone, with the limits in [What the mirror does not keep](#what-the-mirror-does-not-keep).

## Note file

One note is one UTF-8 file: a YAML frontmatter block, one blank line, then the body exactly as stored.

```markdown
---
id: 01JDZ8K4M2QX7V3T9N6B5R1C0A
title: Memory MCP uses one Durable Object per vault
type: decision
tags: [kioku, architecture]
path: decision/memory-mcp-uses-one-durable-object-per-vault
topic_key: kioku/primary-store
status: active
version: 3
supersedes: 01JDZ7Y0P8AAAAAAAAAAAAAAAA
pinned: false
source: {client: claude.ai, at: 2026-11-21}
created_at: 2026-11-21T04:19:33.229Z
updated_at: 2026-11-21T05:00:00.000Z
---

One SQLite Durable Object per vault holds notes, FTS and links.

- [reason] Serialized writes prevent lost updates from parallel agents
- relates_to [[Cloudflare Queues]]
```

`renderNote` writes the file and `parseNoteFile` reads it (`packages/worker/src/markdown/note.ts`). `parseNoteFile(renderNote(note))` returns the same note. A test checks this for 500 generated notes and for each awkward value: Japanese text, YAML special characters, empty tags, multiline values, control characters and bodies that start with `---`.

### Frontmatter fields

The fields always come in this order:

| Field | Value | When omitted |
| --- | --- | --- |
| `id` | ULID | never |
| `title` | string | never |
| `type` | `fact`, `decision`, `preference`, `instruction`, `event`, `person`, `project`, `note` or `task` | never |
| `tags` | flow list of strings | never (`[]` when empty) |
| `path` | vault path without `.md` | never |
| `topic_key` | string | when null |
| `status` | `active`, `superseded` or `archived` | never |
| `version` | positive integer | never |
| `supersedes` | note ID | when null |
| `superseded_by` | note ID | when null |
| `pinned` | boolean | never |
| `source` | any JSON value, written in flow style | when null |
| `created_at`, `updated_at` | ISO 8601 strings | never |

After these fields come the extra keys from the note's `frontmatter_json`, for example `permalink` from a basic-memory import. An extra key with the same name as a fixed field is not written. The fixed field always wins. These keys stay at the top level of the file. In code they are the note's `extra_frontmatter`.

Rules for readers and writers:

- YAML is 1.2 with the core schema. `yes`, `2026-11-21` and `~` without quotes stay strings or null as YAML 1.2 defines them. The writer quotes a string when its plain form reads as another type.
- The file starts with `---\n`. The frontmatter ends at the first line that is exactly `---`. The writer never puts such a line inside the frontmatter, because it indents all nested values and escapes newlines.
- The reader removes one blank line after the closing `---`, if the line exists. A hand-edited file without the blank line therefore reads the same.
- The reader rejects a file with no frontmatter, a frontmatter block that does not close, an unknown `type` or `status`, or a missing fixed field. Omitted nullable fields read as null.

### Body syntax

The body is plain Markdown with GitHub extensions. `extractDerived` (`packages/worker/src/markdown/derived.ts`) reads observations and links from it. The syntax follows [basic-memory's note format](https://github.com/basicmachines-co/basic-memory/blob/main/NOTE-FORMAT.md) and its parser, so basic-memory notes import with the same observations and relations.

- **Observation.** A list item that starts with `[category]`, then a space and text: `- [reason] Serialized writes #concurrency (from M0)`. `text` is everything after the category, tags and `(context)` included. `tags` are the words that start with `#`, and `#a#b` gives `a` and `b`.
- **Relation.** A list item of the form `relation [[Target]]` with an optional `(context)` at the end. A relation type with spaces needs quotes: `- "pairs well with" [[Dark Chocolate]]`.
- **Inline link.** Any other `[[Target]]` in a paragraph, heading, table cell or list item gives `links_to [[Target]]`. Its context is the surrounding text, at most 240 characters. `[[Target|Alias]]` links to `Target`.

The parser ignores:

- task items (`- [ ]`, `- [x]`) and marker shapes such as `[-]`, `[?]` and `[/]`;
- timestamp categories such as `[00:01:02]`;
- observations inside blockquotes, because Obsidian callouts use `> [!info]`;
- everything in fenced code, indented code and inline code;
- escaped brackets (`\[[not a link]]`).

Each pair of relation type and target is kept once. The first one wins.

The parser keeps at most 10,000 observations, 10,000 links and 10,000 tags for each observation. It skips a category, tag, relation type or link target longer than 1,000 characters. These are the limits that the vault accepts in `applyDerived` (`DERIVED_LIMITS` in `packages/worker/src/markdown/derived.ts`), so each valid body gives derived data that the vault accepts.

Differences from basic-memory:

- A list item with `#tags` but no `[category]` is not an observation here. In basic-memory it becomes an observation with the category `Note`.
- A paragraph outside a list is never an observation.
- A relation type must not contain `[` or `]`. Thus `- [reason] [[X]]` gives an observation and a `links_to` link, not a relation of type `[reason]`.
- `[[project::note]]` project references are not rewritten, because Kioku has no projects.

## R2 layout

```text
notes/<vault>/<path>.md     one object per note, the note file above
```

Each object has this custom metadata: `id` (the note ID) and `version` (the note version as a decimal string). The content type is `text/markdown; charset=utf-8`. Nothing else is under `notes/`. The nightly snapshots are under their own top-level prefix, `snapshots/`, so that one lifecycle rule can expire them without touching the mirror. See [operations.md](operations.md).

### Why the key is the path

The key is the note path, not the note ID. Thus a person or a tool can open `notes/personal/decision/kioku-primary-store.md` directly, and a download of the prefix is a folder of Markdown that Obsidian or basic-memory can open as it is.

The cost is that a rename moves the object. The consumer writes the new key and then deletes the old key, but only when the old object's `id` metadata is still this note. An ID key would be stable across renames, but nobody could read it without an index. The frontmatter and the `id` metadata keep each object self-describing, so a rename costs one delete and nothing else depends on the key.

There is no JSON manifest. Every concurrent consumer invocation would have to update one shared object, and that is a read-modify-write race. A listing of the prefix with `include: ['customMetadata']` gives the same information: the key, the note ID and the version.

### Write rules

- **Upsert job.** The consumer loads the current note from the vault, so it writes the newest state and not the state that the job described. It reads the object's metadata with `head`. When the object already holds this note at the same or a newer version, it writes nothing. Otherwise it puts the file with a condition. The condition is `etagMatches` with the etag it saw, or `If-None-Match: *` when no object existed. If another writer changed the object between the check and the put, the put fails, and the consumer checks again (at most 5 times). Thus an older job never overwrites a newer mirror, and the same version written twice leaves the object unchanged.
- **Rename.** When the job has `previousPath` and the path changed, the old key is deleted if its `id` metadata is this note.
- **Delete job.** The job has `paths`: each path that a version of the note had, read in the delete transaction. For each path, the consumer deletes the object if its `id` metadata is the note. It does not list `notes/<vault>/`. A copy at a path of no version is an orphan, and the nightly reconcile deletes it.
- After the mirror write, the consumer sends the observations and links to the vault with `applyDerived`, together with the note version. It does this also when the mirror was already current, so a retry after an `applyDerived` failure completes the job. If `applyDerived` answers `not_found`, the note was hard-deleted while the job ran, after the delete job removed the mirror. So the consumer deletes the mirror that it wrote, if its `id` metadata is still this note.
- The messages of one note in a Queue batch run as one job: a delete if one of them is a delete, else one upsert that also deletes the old key of each rename. They are acked or retried together. A failed message is retried after 10, 20, 40, 80 and 160 seconds (capped at 300). A message whose body is not an index job is logged and acked, because a retry cannot fix it. An error `invalid input: …` from the vault is logged and acked for the same reason.

## Rebuild a vault from R2

1. List `notes/<vault>/` and follow the cursor while `truncated` is true.
2. Get each object and call `parseNoteFile` on its text. A file that fails to parse is reported and skipped. Do not guess its values.
3. If two objects have the same `id`, keep the one with the higher `version`. A lost rename job can leave two such objects.
4. Write each note into the new vault DO with its own `id`, `version`, `status`, `supersedes`, `superseded_by`, timestamps and `extra_frontmatter`. Do not use the normal write path for this step, because the normal path assigns new IDs and versions.
5. Run `extractDerived` on each body and resolve the links, as the consumer does with `applyDerived`. Observations, links and search rows are derived data, so the rebuild makes them again.

## What the mirror does not keep

The mirror keeps the full current state of each note. It does not keep:

- **Older versions** (`note_versions`). The consumer loads only the current note. When a job for version 2 runs after the note is at version 3, version 2 never reaches R2. The nightly snapshot keeps the version history (`note_versions.jsonl`, see [operations.md](operations.md)).
- **Audit rows and tombstones.** A vault rebuilt from the mirror alone does not block the re-import of deleted content. The nightly snapshot keeps them (`audit.jsonl`, `tombstones.jsonl`).
- **`content_hash`.** The vault calculates it again from the title and body.
- **Chunks and vectors.** These are derived data, and M2 makes them again from the bodies.
- **Deleted notes.** A delete job removes their objects. This is intentional for forget.

### Known gaps

- Between the `head` and the `delete` of a rename, another note can take the old path and write its mirror there. The delete then removes that note's mirror. This needs a rename and a new note on the same path within milliseconds. The next change to the other note writes its mirror again. The nightly reconcile job also finds the missing mirror and writes it again.
- A rename job that is lost leaves the old object in place until the note is deleted or the nightly reconcile job deletes it as an orphan mirror. The rebuild keeps the higher version (step 3).
