# Vectors

The Queue consumer (`packages/worker/src/indexer/`) keeps Vectorize in step with the vault. After each committed change it writes the mirror, then cuts the note into chunks, embeds the changed chunks with `@cf/baai/bge-m3`, and writes one vector per chunk. Keyword search sees a note at once. Vectorize shows it a few seconds later.

## Which notes get vectors

| Note | Vectors |
| --- | --- |
| `active` | Yes, with `status: active` |
| `superseded` | Yes, with `status: superseded`, so a search with `filters.status` finds old versions by meaning |
| `archived` | No. Archiving deletes them. |
| Hard-deleted | No. The delete job deletes them. |
| Type `task` | No. Tasks use keyword search only. |

## Chunks

`chunkBody` in `packages/worker/src/semantic/chunk.ts` cuts the body. It gives the same chunks for the same body every time.

1. Cut the body at Markdown headings (`#` to `######`). Headings in fenced code blocks do not count.
2. If a section is longer than 800 tokens, cut it at blank lines (paragraphs). If a paragraph is still longer than 800 tokens, cut it after a sentence end: `。`, `！`, `？`, `!`, `?`, or `.` followed by a space or the end of the text. Closing quotes and brackets stay with the sentence. A run of text with no sentence end is cut at 800 tokens.
3. Join the parts again in order. A new chunk starts when the next part would make the chunk longer than 800 tokens. It also starts at a heading when the current chunk already has 400 tokens or more. So small sections share one chunk.
4. Trim each chunk. An empty body gives one empty chunk.

The token count is an estimate (`estimateTokens`). Each Chinese, Japanese or Korean character, including full-width punctuation, counts as one token. All other characters count as one token for every four characters. The estimate does not count the title.

The `chunks` table in the vault Durable Object keeps one row for each chunk: `idx`, the chunk `text` (without the title), `hash`, `vector_id` and `embedded_version`.

## The embedded text

The text sent to bge-m3 is the title, one blank line, then the chunk text:

```text
<title>\n\n<chunk text>
```

For an empty chunk, the embedded text is the title alone. `embeddingText(title, text)` builds it. The eval cache keys its vectors on this exact text.

The chunk hash is the SHA-256 of `@cf/baai/bge-m3`, a newline, and the embedded text. A new title changes every hash, so the note is embedded again. A new model name changes every hash too, so a reindex after a model change embeds every note again.

## Vector IDs and metadata

The vector ID is `<vault>:<note id>:<idx>`, because Vectorize IDs are unique in the whole index and not in each namespace ([operations.md](operations.md#vault-scoped-vector-ids)). The namespace is the vault name. The metadata is:

| Key | Value |
| --- | --- |
| `note_id` | The note ID |
| `type` | The note type |
| `status` | `active` or `superseded` |
| `path_prefix` | The folder of the path with a trailing slash, or `''` at the top level |
| `version` | The note version that the vector describes |
| `chunk_hash` | The hash of the embedded text |

## What the consumer does for one job

1. Load the note and its chunk rows from the vault Durable Object.
2. Cut the chunks and hash them. If the rows already hold these hashes for this note version, stop. A repeated job makes no AI or Vectorize call.
3. Get the stored vectors of the note (`getByIds`, 20 IDs for each call). Use again the values of each stored vector in the vault namespace whose `chunk_hash` matches a new chunk. This covers a change of status, type or path, and a chunk that moved to a new position. Vectorize `upsert` replaces the full vector, so the values are necessary to change the metadata.
4. Embed only the chunks with no stored values. One AI call takes at most 32 texts and about 16,000 estimated tokens. Workers AI refuses a bge-m3 request with more than 60,000 tokens in total.
5. Upsert every chunk with the current metadata. Delete the vector IDs that no longer have a chunk.
6. Record the rows through `applyChunks`. The vault Durable Object accepts them only for the current note version.

If `applyChunks` answers `stale`, a newer version was committed while the job ran, and the job may have overwritten newer vectors. The consumer loads the newest note and writes all its vectors again. If it answers `not_found`, the note was deleted while the job ran, and the consumer deletes the vectors that it wrote. A message that is delivered again (`attempts > 1`) also writes all vectors again, because an earlier attempt may have stopped halfway.

A hard delete removes the chunk rows in the same transaction. So the vault Durable Object puts the vector IDs of the rows in the delete job (`vectorIds`), and the consumer deletes them.

## Reindex

`POST /api/reindex` puts one upsert job for each note of the vault on the Queue, 100 jobs for each send. It needs a personal access token with the `memory:admin` scope. `?vault=<name>` selects a vault of the token. The default is the first vault of the token.

```sh
curl -X POST -H "Authorization: Bearer $KIOKU_TOKEN" https://<your-host>/api/reindex
```

```json
{ "vault": "personal", "enqueued": 42 }
```

Use it once after M2 is deployed, so that existing notes get vectors, and after a change to the embedding model. Notes whose vectors are current cost one Durable Object call each and no AI call.
