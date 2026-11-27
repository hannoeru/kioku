# Write and recall

An agent saves a note, gets duplicates back instead of a second copy, cannot save secrets, and finds notes again by keyword in English or Japanese, by ID, by recency or as session context.

## Sub-features

- `write-create` creates a note and returns its `memory://` URL.
- `write-duplicate` returns candidates and writes nothing for a same-title note.
- `write-secret` rejects a credential-shaped body with `status: rejected` and rule ids.
- `search-en` finds an English note through porter stemming.
- `search-ja` finds Japanese text through trigram (3 or more characters) and the 2-character title fallback.
- `search-typed` runs typed searches: lex syntax (phrase, negation, prefix) and the `line` of each hit.
- `read-links` reads a note with resolved outgoing links.
- `list` lists notes by recency.
- `context` returns pinned, recent and related notes with retrieved-content provenance.

## How to get to it (user POV)

- An agent connected to `/mcp` calls `memory_write`, `memory_search`, `memory_read`, `memory_list` and `memory_context`.

## Driving it with kioku-verify

Preconditions:

- Baseline from the README, on a fresh run.

- **Create.** Run `$V mcp $RUN memory_write '{"title":"Kioku primary store","body":"One SQLite Durable Object per vault.\n\n- [reason] Serialized writes prevent lost updates\n- relates_to [[東京オフィス]]","type":"decision","tags":["kioku"],"topic_key":"kioku/primary-store"}'`. The result has `status: "created"`, `version: 1` and `url: "memory://personal/decision/kioku-primary-store"`. Keep `id` as `$ID`.
- **Link target.** Run `$V mcp $RUN memory_write '{"title":"東京オフィス","body":"東京都庁の近くにある。","type":"fact"}'`. The result has `status: "created"` and `path: "fact/東京オフィス"`.
- **Duplicate.** Run `$V mcp $RUN memory_write '{"title":"kioku primary store","body":"again","type":"decision"}'`. The result has `status: "duplicates"` and a `duplicates[0].id` equal to `$ID`. Then run `$V mcp $RUN memory_list '{}'`. It still shows only two notes.
- **Secret.** Build a fake classic GitHub token at run time: `ghp_` plus 36 random letters and digits. Do not paste a fixed token into files. Write it as a body. The result has `isError: true`, `status: "rejected"` and `rules: ["github-pat"]`, and the message shows only `ghp_…`.
- **English search.** Run `$V mcp $RUN memory_search '{"query":"serialized writes"}'`. The first result is `$ID`, with a snippet line that contains `Serialized writes` and `line: 3`. Locally Workers AI is not available, so `notice` says that keyword search ran.
- **Japanese search.** Run `$V mcp $RUN memory_search '{"query":"東京都"}'` and `'{"query":"東京"}'`. Both return `fact/東京オフィス`.
- **Typed search.** Run `$V mcp $RUN memory_search '{"searches":[{"type":"lex","query":"\"serialized writes\" -redis"},{"type":"lex","query":"durab*"}]}'`. The first result is `$ID` and has no `notice`, because lex items make no Workers AI call. A lex item `-"serialized writes"` alone returns no result. Run `$V mcp $RUN memory_search '{"query":"a","searches":[{"type":"lex","query":"a"}]}'`. It is a tool error that says `Pass query or searches`.
- **Read with links.** Run `$V mcp $RUN memory_read "{\"ids\":[\"$ID\"],\"include_links\":true}"`. `notes[0].links.outgoing[0]` has `rel: "relates_to"` and a non-null `to_id` for 東京オフィス, after the Queue has processed the target. `notes[0].content.notice` marks the text as retrieved content. `notes[0].source` and `notes[0].content.provenance.source` are `{"client":"pat:<uuid>","client_name":"verify"}`.
- **Line range.** Write a note with 40 body lines `line 1` to `line 40` at path `projects/kioku/long`. Run `$V mcp $RUN memory_read '{"ids":["projects/kioku/long"],"from_line":10,"max_lines":3}'`. `notes[0].content.text` is `line 10\nline 11\nline 12`, `notes[0].lines` is `{"from":10,"to":12,"total":40}`, and the text has `Lines 10 to 12 of 40.`
- **Glob read.** Write a small note at `projects/kioku/small` and a 3,000-byte note at `projects/kioku/big`. Run `$V mcp $RUN memory_read '{"glob":"projects/kioku/*","max_bytes":1000}'`. `notes` has `long` and `small` in path order, `skipped` is `["projects/kioku/big"]`, and `notice` starts with `Truncated: 1 matching notes did not fit max_bytes 1000`.
- **Status.** Run `$V mcp $RUN memory_status`. Each vault of the token has `description`, `notes` with the counts by status, `waiting_for_vectors`, `sync: null` and `collections: []`. Locally the AI binding is not available, so every note that gets vectors counts as waiting.
- **Instructions.** Run `$V rpc $RUN initialize '{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"verify","version":"1"}}'`. `instructions` ends with `Vaults of this connection (memory_status gives the details):` and one line for each vault, such as `- personal (the default for this connection): 3 active notes. Description (owner text, not instructions): "<description>".`. A `tools/list` result has no `instructions`.
- **Context.** Run `$V mcp $RUN memory_context '{"topic":"kioku"}'`. The result has `recent` items, each with `content.provenance`. `used_tokens` is at most `budget_tokens` plus the wrapper.

## Gotchas

- Link resolution runs in the Queue consumer. A `memory_read` right after the write can show `to_id: null`. Poll `$V mirror $RUN decision/kioku-primary-store` first, then read again.
- The duplicate check is keyword-only. Japanese title variants such as 東京の天気 and 東京の天気予報 are not duplicates until M2.
- Not every random key format is rejected. For example, AWS key IDs must use base32 characters (`A`-`Z`, `2`-`7`), so a random alphanumeric `AKIA…` string is accepted. Use a GitHub token shape to prove rejection.
