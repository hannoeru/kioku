# Kioku domain language

- **Vault**: a separate memory namespace, such as `personal` or `work`. One SQLite-backed Durable Object holds one vault.
- **Note**: one unit of memory with a title, a Markdown body, a type, tags, a path and an optional topic key. Note IDs are ULIDs.
- **Note type**: `fact`, `decision`, `preference`, `instruction`, `event`, `person`, `project`, `note` or `task`.
- **Version**: every committed change to a note makes a new version. `note_versions` keeps all of them.
- **Topic key**: a stable key, such as `kioku/primary-store`, that names what a note is about.
- **Supersession**: a new note replaces an old one. The old note gets status `superseded` and stays readable. It happens only when the write asks for it (`supersedes` or `supersede_topic`).
- **Observation**: a body line `- [category] text #tag`.
- **Link** (relation): a body line `- relation [[Target]]`. A link with no matching note is an unresolved wikilink.
- **Chunk**: a part of a note body that gets one embedding (M2).
- **Audit**: the log of every write and forget, without deleted content.
- **Tombstone**: the content hash of a deleted note. It stops a re-import of that note.
- **Forget**: archive (status `archived`) or hard delete of a note.
- **Mirror**: the Markdown copy of each note in R2. The Queue writes it after each commit.
- **Personal access token (PAT)**: a bearer token with the `kioku_pat_` prefix, stored hashed, bound to vaults and scopes.
- **Allowlist**: the numeric GitHub user IDs in `ALLOWED_GITHUB_IDS` that can sign in.
- **Sync remote**: the Git repository and branch that mirror one vault for editing outside Kioku (M4). Only active notes are in it.
- **Sync state**: per vault, the commit both sides agree on and one row per file (note id, path, version, blob SHA). It tells Kioku's own commits apart from the user's edits.
- **Conflict copy**: when a note changed in Kioku and in Git between syncs, the user's file is kept as `<path>.conflict-<time>.md` and the note stays as Kioku has it.
