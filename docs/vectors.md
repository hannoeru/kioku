# Vectors

The vault Durable Object keeps one vector for each chunk of a note, in the `chunks` table next to the notes. The Queue consumer (`packages/worker/src/indexer/`) makes the vectors. After each committed change it writes the mirror, then cuts the note into chunks, embeds the changed chunks with `@cf/baai/bge-m3`, and sends the vectors to the vault Durable Object, which writes them with the chunk rows in one transaction. Keyword search sees a note at once. Search by meaning sees it after the Queue job, a few seconds later.

## Which notes get vectors

| Note | Vectors |
| --- | --- |
| `active` | Yes |
| `superseded` | Yes, so a search with `filters.status` finds old versions by meaning |
| `archived` | No. The index job of the archive deletes them. |
| Hard-deleted | No. The hard delete removes the chunk rows in its transaction. |
| Type `task` | No. Tasks use keyword search only. |

## Chunks

`chunkBody` in `packages/worker/src/semantic/chunk.ts` cuts the body. It gives the same chunks for the same body every time.

1. Cut the body at Markdown headings (`#` to `######`). Headings in fenced code blocks do not count.
2. If a section is longer than 800 tokens, cut it at blank lines (paragraphs). If a paragraph is still longer than 800 tokens, cut it after a sentence end: `。`, `！`, `？`, `!`, `?`, or `.` followed by a space or the end of the text. Closing quotes and brackets stay with the sentence. A run of text with no sentence end is cut at 800 tokens.
3. Join the parts again in order. A new chunk starts when the next part would make the chunk longer than 800 tokens. It also starts at a heading when the current chunk already has 400 tokens or more. So small sections share one chunk.
4. Trim each chunk. An empty body gives one empty chunk.

The token count is an estimate (`estimateTokens`). Each Chinese, Japanese or Korean character, including full-width punctuation, counts as one token. All other characters count as one token for every four characters. The estimate does not count the title.

The `chunks` table in the vault Durable Object keeps one row for each chunk: `idx`, the chunk `text` (without the title), `hash`, `vector` and `embedded_version`. `vector` is a BLOB of 1,024 float32 values, little-endian, 4,096 bytes. The vault scales each vector to unit length before it writes it, so the dot product of two vectors is their cosine similarity. `embedded_version` is the note version that the rows were last checked against.

## The embedded text

The text sent to bge-m3 is the title, one blank line, then the chunk text:

```text
<title>\n\n<chunk text>
```

For an empty chunk, the embedded text is the title alone. `embeddingText(title, text)` builds it. The eval cache keys its vectors on this exact text.

The chunk hash is the SHA-256 of `@cf/baai/bge-m3`, a newline, and the embedded text. A new title changes every hash, so the note is embedded again. A new model name changes every hash too, so a reindex after a model change embeds every note again.

## What the consumer does for one job

1. Load the note and its chunk rows from the vault Durable Object. The rows tell which chunk hashes already have a stored vector. The vectors stay in the vault.
2. Cut the chunks and hash them. If the rows hold these chunks with a vector each, at this note version, stop. A repeated job makes no AI call and no write.
3. Embed only the chunk hashes that have no stored vector. One AI call takes at most 32 texts and about 16,000 estimated tokens. Workers AI refuses a bge-m3 request with more than 60,000 tokens, counted as the number of texts times the tokens of the longest text. A change of status, type or path, and a chunk that moved to a new position, need no AI call.
4. Send the chunks and the new vectors through `applyChunks`. The vault Durable Object accepts them only for the current note version. It takes the vector of each other chunk from its old row with the same hash, and replaces the rows of the note in one transaction.

If `applyChunks` answers `stale`, a newer version was committed while the job ran, or a hash lost its stored vector. The consumer loads the note again and starts over, at most three times. If it answers `not_found`, the note was deleted while the job ran, and there is nothing to do.

## Search by meaning

The Worker embeds the semantic texts of the search with bge-m3 in one Workers AI call: the plain query, or each `vec` and `hyde` item of typed searches ([tools.md](tools.md#memory_search)). It sends the query vectors to the vault Durable Object with the search. The vault scores the chunks in one SQL pass and a JavaScript loop (`nearestNotes` in `packages/worker/src/semantic/vectors.ts`):

1. Read the vector of each chunk of the notes that get vectors and pass the filters of the search: `status`, `type`, `path_prefix`, `tags` and `since`. A note that became a `task` or `archived` keeps its old chunks until the Queue removes them, and the scan skips them. The filters are SQL on the `notes` table, the same as for keyword search. The scan reads each chunk row once for all query vectors.
2. Score each chunk by cosine similarity with each query vector. Keep the best chunk of each note for each query vector. The best of these chunks gives the snippet of a hit that keyword search did not find.
3. For each query vector, keep the 100 best notes, drop the notes that score below `RANKING.vectorMinScore` (0.4), and fuse the rest with the keyword lists as one vector list.
4. A note that gets no vectors (a `task` or an `archived` note) cannot be in a vector list. So its fused score is the score of its keyword lists only, multiplied by the total weight of all the lists divided by the weight of the keyword lists. Without this factor, a task that is first in the word and the trigram list (2/6) ranks below each of the first 6 vector hits (4/11 or more) ([eval.md](eval.md#calibration)).

The scan is exact. There is no approximate index, so the tests run the same code as production. Semantic dedup in `memory_write` uses the same scan over the active notes.

### Cost

`pnpm bench:scan` (`packages/worker/test/vector-scan.test.ts`) measures one search with one `vec` item in a local vault (workerd, Apple laptop, five chunks for each note). Each time is the median of nine searches:

| Chunks | Rows read by the scan | Median time of the search | Keyword-only search |
| --- | --- | --- | --- |
| 1,000 | 1,399 | 6 to 7 ms | 1 ms |
| 5,000 | 6,999 | 25 to 59 ms | 1 ms |

The times are the range of five runs on a laptop that also ran other work; three of the five runs gave 25 to 27 ms for 5,000 chunks. The rows read match one row for each chunk, one for each note and one more key probe for each note but one (1,000 + 200 + 199).

The time is the wall time of the call to the vault Durable Object, so it includes the SQL read of the vectors, the scan and the RPC. The dot products alone take about 2 ms for 1,000 chunks and 10 ms for 5,000 chunks (Node 26 on the same laptop). The rest is most likely the SQL read and the copy of 4 KB for each chunk. The benchmark does not measure them apart.

Compare with the limits:

- **CPU time.** A Durable Object request can use 30 seconds of CPU on Workers Paid, so the scan is far from the limit. Workers Free allows 10 ms of CPU for each request. By these numbers, a vault with more than about 1,500 chunks goes past it with each search by meaning. Use Workers Paid.
- **Rows read.** Each search by meaning reads about one row for each chunk and one for each note. At 5,000 chunks and 200 searches a day, that is 1.4 million rows a day. Workers Paid includes 25 billion rows read each month. Workers Free allows 5 million rows each day.
- **Storage.** 4 KB for each chunk: 20 MB for 5,000 chunks. A Durable Object can store 10 GB on Workers Paid.

The scan reads the vectors from SQL for each search. It keeps no copy in memory. On Workers Paid the measured time does not need one, and on Workers Free a copy does not help enough: it removes the SQL read but not the dot products.

## Reindex

`POST /api/reindex` puts one upsert job for each note of the vault on the Queue, 100 jobs for each send. It needs a personal access token with the `memory:admin` scope.

```sh
curl -X POST -H "Authorization: Bearer $KIOKU_TOKEN" https://<your-host>/api/reindex
```

```json
{ "enqueued": 42 }
```

Use it after a change to the embedding model, or when `waiting_for_vectors` in `memory_status` stays above 0, so that the chunks of existing notes get vectors. Notes whose vectors are current cost one Durable Object call each and no AI call.
