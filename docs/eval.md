# Retrieval eval

The retrieval eval measures how well `memory_search` finds the notes that answer a question. It compares keyword-only, vector-only and hybrid search on one fixed set of notes and questions. The M2 gate is the rule that hybrid search must not rank worse than keyword-only search. A ranking change must keep this gate green.

## What runs

`worker/test/eval/eval.test.ts` runs in Vitest in workerd, like the other Worker tests, and needs no network:

1. Write the corpus into a new vault through the vault Durable Object `write` method. This is the real write path, with the duplicate check and supersession.
2. Run the real Queue consumer (`worker.queue`) on the index jobs that the writes sent. It cuts the notes into chunks, embeds them and writes the vectors.
3. Send each query to the real `memory_search` tool over `/mcp` with a personal access token, once for each mode: `keyword`, `semantic` (vector-only) and `auto` (hybrid). Take the paths of the first 10 results.
4. Compute the metrics and print the tables.
5. Fail when hybrid recall@5 or hybrid MRR is lower than keyword-only.

The run takes about 5 seconds.

## Metrics

- **Recall@5**: the share of the relevant notes of a query that are in the first 5 results. A query with two relevant notes and one of them in the top 5 scores 0.5.
- **MRR** (mean reciprocal rank): 1 divided by the rank of the first relevant result, or 0 when no relevant note is in the first 10 results.
- Both are averages over the queries that have relevant notes. Negative queries have no relevant note, so the eval reports them apart: how many give no result, and the mean number of results.
- **Duplicate detection**: for each labeled pair of a new note and an existing note, the eval checks whether the existing note gets a `similar_meaning` duplicate score at or above each threshold. Precision is the share of flagged pairs that are true duplicates. Recall is the share of true duplicates that are flagged.

## The data

All data is in `worker/test/eval/`:

| File | Content |
| --- | --- |
| `corpus/*.ts` | 120 notes of personal agent memory: decisions with reasons, preferences, facts, people, projects, events and tasks. About half are in Japanese. The set has near-duplicates (the same fact written twice, sometimes in two languages), three supersession chains, and four long notes that make more than one chunk. |
| `queries.ts` | 102 queries. Each names the paths of the active notes that answer it. |
| `dedup.ts` | 30 labeled pairs for the duplicate check: 15 restatements of a corpus note and 15 notes on the same subject that state a different fact. |
| `embeddings.json` | The bge-m3 embedding of every text that the eval sends to Workers AI. |

The query kinds:

| Kind | Queries | What it tests |
| --- | --- | --- |
| `exact` | 25 | Names, IDs and rare terms that are in the note, such as `KT-2291` or `ワンストップ特例` |
| `paraphrase` | 26 | The same language as the note, with no or few words in common |
| `cross_lingual` | 27 | An English query for a Japanese note, or a Japanese query for an English note |
| `short_ja` | 12 | Two-character Japanese words, which the trigram index cannot match |
| `negative` | 12 | Questions that no note answers |

Queries refer to notes by path, because a path is unique and stays the same in an export. The write path gives each note its ID.

### Limits of the set

- The same agent wrote the notes and the queries. It tried not to copy note wording into the queries, but the set still has the bias of one author. Real questions are better evidence.
- Notes of type `task` get no vectors (see `docs/vectors.md`), so vector-only search cannot find them. Nine queries expect a task note.
- The fake Vectorize in `worker/test/fakes/semantic.mjs` ranks by exact cosine similarity over all vectors. Production Vectorize uses approximate nearest-neighbor search. For a few hundred vectors the two give almost the same order, but not always the same scores.

## Embedding cache

The tests have no Workers AI. The fake AI in `worker/test/fakes/semantic.mjs` gives hashed trigram vectors to all other tests. The eval loads `embeddings.json` into the fake first (`useEmbeddingCache`). Then the fake returns the real bge-m3 vector for each text in the cache.

- The key is the SHA-256 of the exact text that the Worker sends, for example `embeddingText(title, chunk)` from the indexer, or the query text from search. The value is the vector as little-endian float32, in base64.
- A text that is not in the cache is a cache miss. The fake records it and returns a hashed trigram vector, and the eval then fails with `the embedding cache is stale`. The fake records misses instead of failing at once, so one run finds every missing text, from the indexer, the search and the duplicate check.

## Rerun

Run from the repository root:

```sh
pnpm eval
```

`scripts/eval` runs the eval test and reads the texts that the cache did not have. It embeds them with `cf ai run @cf/baai/bge-m3` on the account of your `cf` sign-in (`cf auth login`), 50 texts for each call. Then it runs the eval again. When nothing is missing, it removes the vectors that the run did not use, writes `embeddings.json`, and writes the result tables below. Commit `embeddings.json` and this file together.

Workers AI bills the embedding calls in neurons: bge-m3 costs 1,075 neurons for each million input tokens. A full refill of about 260 texts is less than 40,000 tokens, so less than 45 neurons, far below the free 10,000 neurons a day. A run with a current cache makes no AI call.

`pnpm test` and `pnpm check` run the same eval from the committed cache.

## Add real questions

The owner's own notes and questions are better evidence than the synthetic set:

1. Export the vault with `pnpm kioku export`. Each file in `notes/<vault>/` has its path and its text.
2. Add the notes to a new file in `worker/test/eval/corpus/` and add it to `corpus/index.ts`. Remove secrets and private data first, because the files go into Git.
3. Add one entry to `queries.ts` for each question: its kind, the question as you would ask an agent, and the paths of the notes that answer it.
4. Run `pnpm eval`, check the new tables, and commit.

## Results

<!-- eval:results -->
<!-- /eval:results -->
