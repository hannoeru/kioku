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
- **Tombstone**: the content hash of one version of a deleted note. A hard delete writes one for each version. It stops a re-import of that content.
- **Forget**: archive (status `archived`) or hard delete of a note.
- **Un-archive**: makes an archived note active again as a new version. A superseded note and a deleted note cannot come back.
- **Mirror**: the Markdown copy of each note in R2. The Queue writes it after each commit.
- **Personal access token (PAT)**: a bearer token with the `kioku_pat_` prefix, stored hashed, bound to vaults and scopes.
- **Allowlist**: the numeric GitHub user IDs in `ALLOWED_GITHUB_IDS` that can sign in.
- **Sync remote**: the Git repository and branch that one vault imports from (M4). Sync goes one way, Git to Kioku: the repository is the source of truth for its files, and Kioku never writes to it.
- **Sync state**: per vault, the last synced commit and one row per file (note id, path, version, blob SHA). A note with a row comes from Git: agents and the API cannot change it.
