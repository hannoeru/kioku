# Edit and forget

An agent changes a note only against the version it read. A user can archive a note, or delete it for good after an explicit confirmation. Deleted content cannot come back by accident.

## Sub-features

- `edit-ok` appends to a note at the current version and gets the next version.
- `edit-conflict` with a stale `if_version` returns the current note and writes nothing.
- `forget-unconfirmed` without `confirm: true` does nothing.
- `forget-delete` with confirm deletes the note and reports residual copies with dates.
- `tombstone` rejects a re-write of deleted content with `status: tombstoned`.
- `edit-tombstone` refuses an edit that gives another note the title and body of a deleted note, with `status: tombstoned`, and writes nothing.

## How to get to it (user POV)

- An agent calls `memory_edit` and `memory_forget` after the user asks for a change or a deletion.

## Driving it with kioku-verify

Preconditions:

- Baseline from the README. The `Create` step of write-and-recall.md has run, with its `$ID`.

- **Conflict.** Run `$V mcp $RUN memory_edit "{\"id\":\"$ID\",\"if_version\":9,\"ops\":[{\"op\":\"append\",\"text\":\"x\"}]}"`. The result has `status: "conflict"` and `current.version: 1`.
- **Edit.** Run `$V mcp $RUN memory_edit "{\"id\":\"$ID\",\"if_version\":1,\"ops\":[{\"op\":\"append\",\"text\":\"\\n- [tradeoff] Vault size is bounded\"}]}"`. The result has `status: "updated"` and `version: 2`. A following `memory_read` shows the tradeoff line.
- **Unconfirmed forget.** Write a throwaway note and keep its id as `$DEL`. Run `$V mcp $RUN memory_forget "{\"ids\":[\"$DEL\"],\"mode\":\"delete\",\"reason\":\"verify\"}"`. The result has `status: "not_confirmed"`, and `memory_read` still returns the note.
- **Delete.** Run the same call with `"confirm":true`. The result has `status: "done"`, `results[0].result: "deleted"`, and `residual_copies` dates 30 days ahead.
- **Tombstone.** Write the same title and body again with `"on_duplicate":"create"`. The result has `status: "tombstoned"` and `deleted_at`, and the message ends with `(reason: verify). Do not write it again unless the user asks.`
- **Edit tombstone.** Write a note `{"title":"Scratch","body":"tmp","type":"note"}` and keep its id as `$B`. Run `$V mcp $RUN memory_edit` on `$B` with `if_version` 1 and the ops `set_frontmatter` (the deleted title) and `find_replace` (`tmp` to the deleted body). The result has `status: "tombstoned"`, `id: $B` and `deleted_at`, and no `isError`. `memory_read` still shows `$B` at version 1 with the title `Scratch`.

## Gotchas

- Hard delete needs `memory:admin`. The default token has it. A `memory:write` token gets a scope refusal before `confirm` is checked.
- The tombstone matches only the last content of the deleted note. Changed text is new content.
