# Retrieval eval

The retrieval eval measures how well `memory_search` finds the notes that answer a question. It compares keyword-only, vector-only, hybrid and reranked hybrid search on one fixed set of notes and questions. The M2 gate is the rule that hybrid search must not rank worse than keyword-only search. A ranking change must keep this gate green.

## What runs

`worker/test/eval/eval.test.ts` runs in Vitest in workerd, like the other Worker tests, and needs no network:

1. Write the corpus into a new vault through the vault Durable Object `write` method, with `on_duplicate: "create"`. This is the commit path with supersession. The Worker-side lookup for similar meaning does not run here, because every corpus note must be written.
2. Run the real Queue consumer (`worker.queue`) on the index jobs that the writes sent. It cuts the notes into chunks, embeds them and writes the vectors.
3. Send each query to the real `memory_search` tool over `/mcp` with a personal access token, once for each mode: `keyword`, `semantic` (vector-only), `auto` (hybrid) with `RANKING.rerank.enabled` off, and `auto` with it on (the `rerank` column). Check that `mode_used` is the mode that was asked for, so a fallback to keyword search cannot pass unseen. Take the paths of the first 10 results.
4. For each dedup pair, ask `nearestNotes` for the notes nearest to `dedupText(title, body)`, the same lookup that `memory_write` makes, and record the score of the existing note. Then send the pair to `memory_write` with `on_duplicate: "return"` and check that it flags the existing note as `similar_meaning` exactly when that score is at least `SIMILAR_MEANING_MIN`.
5. Compute the metrics and print the tables.
6. Fail when one of these gates fails. "Hybrid" here is the ranking that Kioku ships: the `rerank` column when `RANKING.rerank.enabled` is on, otherwise the `hybrid` column.
   - Hybrid recall@5 or hybrid MRR is lower than keyword-only, over all positive queries.
   - Hybrid recall@5 or hybrid MRR is lower than keyword-only on the `exact` or the `short_ja` queries, where keyword search is strong.
   - A labeled non-duplicate reaches `SIMILAR_MEANING_MIN`.

The run takes about 6 seconds.

## Metrics

- **Recall@5**: the share of the relevant notes of a query that are in the first 5 results. A query with two relevant notes and one of them in the top 5 scores 0.5.
- **MRR** (mean reciprocal rank): 1 divided by the rank of the first relevant result, or 0 when no relevant note is in the first 10 results.
- Both are averages over the queries that have relevant notes. Negative queries have no relevant note, so every result of a negative query is a false hit, and the precision of its top 5 is 0 whenever it returns anything. The eval reports them apart: how many give no result, and the mean number of false hits in the top 5.
- **Duplicate detection**: for each labeled pair of a new note and an existing note, the eval checks whether the existing note gets a `similar_meaning` duplicate score at or above each threshold. Precision is the share of flagged pairs that are true duplicates. Recall is the share of true duplicates that are flagged.

## The data

All data is in `worker/test/eval/`:

| File | Content |
| --- | --- |
| `corpus/*.ts` | 120 notes of personal agent memory: decisions with reasons, preferences, facts, people, projects, events and tasks. About half are in Japanese. The set has near-duplicates (the same fact written twice, sometimes in two languages), three supersession chains, and four long notes that make more than one chunk. |
| `queries.ts` | 102 queries. Each names the paths of the active notes that answer it. |
| `dedup.ts` | 30 labeled pairs for the duplicate check: 15 restatements of a corpus note and 15 notes on the same subject that state a different fact. |
| `embeddings.json` | The bge-m3 embedding of every text that the eval sends to Workers AI. |
| `rerank-scores.json` | The bge-reranker-base score of every query and text pair that the eval sends to Workers AI. |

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

## Rerank score cache

The fake AI also answers `@cf/baai/bge-reranker-base`. The eval loads `rerank-scores.json` into the fake (`useRerankCache`), and the fake returns the real score for each pair in the cache.

- The key is the SHA-256 of `JSON.stringify([query, text])`, where `text` is the exact passage that `worker/src/search/rerank.ts` sends (`rerankText`: the title and the snippet lines, one per line). The value is the score as a number.
- A pair that is not in the cache is a cache miss. The fake records it and returns the share of query trigrams in the text, and the eval then fails with `the rerank score cache is stale`.
- Other tests have no cache loaded and get the trigram share. It proves wiring, not quality.

## Rerun

Run from the repository root:

```sh
pnpm eval
```

`scripts/eval` runs the eval test and reads the texts that the cache did not have. It embeds them with `cf ai run @cf/baai/bge-m3` on the account of your `cf` sign-in (`cf auth login`), 50 texts for each call. Then it runs the eval again. When no embedding is missing, it scores the missing rerank pairs with `cf ai run @cf/baai/bge-reranker-base`, one call for each query and up to 20 texts for each call, and runs the eval again. The candidates of a query come from the vector hits, so it scores pairs only after the embeddings are current. When nothing is missing, it removes the vectors and scores that the run did not use, writes `embeddings.json` and `rerank-scores.json`, and writes the result tables below. Commit the two cache files and this file together.

Workers AI bills the embedding calls in neurons: bge-m3 costs 1,075 neurons for each million input tokens. A full refill of about 260 texts is less than 40,000 tokens, so less than 45 neurons, far below the free 10,000 neurons a day. The reranker costs $0.00311 for each million input tokens. A full refill of the rerank cache is about 1,200 pairs in about 100 calls. A timed call reported 2.9 neurons for 10,240 tokens, so a refill costs at most about 170 neurons, with every pair at the 512-token limit. Snippet passages are much shorter. A run with a current cache makes no AI call.

`pnpm test` and `pnpm check` run the same eval from the committed cache.

## Tune the ranking

`worker/test/eval/tune.test.ts` searches the fusion weights. It runs only on request:

```sh
pnpm eval:tune
```

It loads the same vault, gets the vector hits of each query once, and then calls the real vault `search` method for each weight set in its grid, with the values changed in `RANKING`. The grid covers `keyword`, `vector`, `rrfK` and `vectorMinScore`. To limit overfitting to a set that one agent wrote, it holds out every third query of each kind (33 queries), ranks the weight sets on the other 69, and prints the held-out result next to the tune result. A weight set is allowed only if it keeps hybrid at or above keyword-only on the `exact` and `short_ja` tune queries. Change `RANKING` only when the held-out result also improves, then run `pnpm eval`.

A second test in the same file sweeps `RANKING.rerank.weight` over the fused top `RANKING.rerank.topN`. It uses the same hold-out and the same rule for the keyword-strong kinds, and prints the held-out result by query kind. Weight 0 is the fused order. It reads the rerank cache that `pnpm eval` fills, and a weight change does not change the pairs, so it needs no refill.

## Add real questions

The owner's own notes and questions are better evidence than the synthetic set:

1. Export the vault with `pnpm kioku export`. Each file in `notes/<vault>/` has its path and its text.
2. Add the notes to a new file in `worker/test/eval/corpus/` and add it to `corpus/index.ts`. Remove secrets and private data first, because the files go into Git.
3. Add one entry to `queries.ts` for each question: its kind, the question as you would ask an agent, and the paths of the notes that answer it.
4. Run `pnpm eval`, check the new tables, and commit.

## Calibration (M2)

These numbers were measured with real bge-m3 vectors and the fake Vectorize. They set the constants on main.

**Stopwords.** With the first weights (keyword 1, vector 0.8, k = 60), plain English questions matched unrelated notes through words such as `the`, `what` and `I`. A short word such as `I` or `do` also went to the title `LIKE` list, which matches almost every title. Dropping English stopwords from the keyword terms (`keywordTerms` in `worker/src/search/query.ts`) changed these results:

| Ranking | All R@5 | All MRR | Held-out R@5 | Held-out MRR |
| --- | --- | --- | --- | --- |
| keyword-only, before | 0.439 | 0.410 | 0.414 | 0.416 |
| keyword-only, with stopwords dropped | 0.528 | 0.490 | 0.552 | 0.552 |
| hybrid with the first weights, before | 0.744 | 0.718 | 0.707 | 0.683 |
| hybrid with the first weights, with stopwords dropped | 0.883 | 0.839 | 0.845 | 0.839 |

**Weights.** The grid had 240 weight sets. The best sets form a flat region with the vector list at about 4 to 12 times the weight of each keyword list and k = 5 or 10. Kioku uses keyword 1, vector 4, k = 5 and `vectorMinScore` 0.4. On the tune set this gives R@5 0.951 and MRR 0.915. On the held-out queries it gives R@5 0.897 and MRR 0.907, against 0.845 and 0.839 for the first weights with stopwords dropped, and 0.879 and 0.853 for vector-only. The vector list needs the larger weight because a query adds up to three keyword lists (English BM25, trigram BM25 and the short-term title list) and only one vector list.

**Vector score floor.** bge-m3 gives scores of about 0.4 to 0.55 to the nearest note of a question that no note answers, and some right answers score below 0.4 too. So a floor removes few false hits before it removes right answers:

| `vectorMinScore` | Held-out R@5 | Held-out MRR | Negative false hits in the top 5 (hybrid) |
| --- | --- | --- | --- |
| 0 | 0.897 | 0.880 | 5.0 |
| 0.4 | 0.897 | 0.905 | 4.7 |
| 0.45 | 0.862 | 0.846 | 3.1 |
| 0.5 | 0.828 | 0.794 | 1.9 |

Each row is the best weight set for that floor. Kioku uses 0.4, the highest floor that costs no held-out recall. Negative queries still get results. A cosine floor cannot remove them without losing answers.

**Dedup.** The highest labeled non-duplicate scores 0.662 (a farewell lunch for a person with a note of their own), and the lowest duplicate scores 0.665. A false positive stops a write, so the threshold leaves a margin above the highest non-duplicate. `SIMILAR_MEANING_MIN` is 0.75: precision 1.000, recall 0.600. At 0.80 the recall is 0.400, and at 0.70 it is 0.933 with a margin of only 0.04.

## Rerank (M4)

The design asks for an optional rerank of the top 20 with a Workers AI reranker, behind a flag, if the eval shows a gain. The eval shows no gain, so `RANKING.rerank.enabled` is off.

**The model.** The Workers AI catalog has one reranker, `@cf/baai/bge-reranker-base` (checked with `cf ai models list` in November 2026; `@cf/qwen/qwen3-embedding-0.6b` is an embedding model). The input is `query`, `contexts: [{ text }]` and an optional `top_k`. The output is `response: [{ id, score }]`, sorted by score, where `id` is the index of the context and `score` is a sigmoid relevance in [0, 1]. The generated `Ai_Cf_Baai_Bge_Reranker_Base_Input` type leaves out `query`, but the model page and the API need it. The model was trained on English and Chinese. On a Japanese passage it gives very low scores: for an English question, the Japanese statement of the answer scored 0.0002 and the English statement scored 0.076.

**What Kioku does when the flag is on.** `hybridSearch` asks the vault for `max(limit, topN)` fused results, sends the first `topN` (20) to the reranker in one call, and orders all results by one blended score:

`blended = (1 - weight) × fused / topFused + weight × relevance`

`fused` is the fused score after the pinned and recency boosts, `topFused` is the highest fused score of the query, and `relevance` is the reranker score (0 for results after the first `topN`). The passage for each result is the title and the snippet lines. If the reranker call fails, the search logs the error and keeps the fused order. Rerank runs only in `auto` mode when vector search answered (`mode_used: "hybrid"`).

**Weight sweep** (`pnpm eval:tune`, the fused order is the shipped hybrid ranking):

| Rerank weight | Tune R@5 | Tune MRR | Held-out R@5 | Held-out MRR | Held-out exact R@5 / MRR | Held-out paraphrase R@5 / MRR | Held-out cross_lingual R@5 / MRR | Held-out short_ja R@5 / MRR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 0.951 | 0.915 | 0.897 | 0.907 | 1.000 / 1.000 | 0.875 / 0.775 | 0.833 / 0.901 | 0.875 / 1.000 |
| 0.1 | 0.951 | 0.915 | 0.897 | 0.908 | 1.000 / 1.000 | 0.875 / 0.775 | 0.833 / 0.903 | 0.875 / 1.000 |
| 0.2 | 0.951 | 0.907 | 0.897 | 0.908 | 1.000 / 1.000 | 0.875 / 0.775 | 0.833 / 0.903 | 0.875 / 1.000 |
| 0.3 | 0.951 | 0.915 | 0.897 | 0.908 | 1.000 / 1.000 | 0.875 / 0.775 | 0.833 / 0.903 | 0.875 / 1.000 |
| 0.5 | 0.951 | 0.921 | 0.897 | 0.891 | 1.000 / 1.000 | 0.875 / 0.775 | 0.833 / 0.849 | 0.875 / 1.000 |
| 0.7 | 0.951 | 0.915 | 0.897 | 0.891 | 1.000 / 1.000 | 0.875 / 0.775 | 0.833 / 0.849 | 0.875 / 1.000 |
| 1 | 0.926 | 0.870 | 0.897 | 0.845 | 1.000 / 1.000 | 0.875 / 0.775 | 0.944 / 0.796 | 0.625 / 0.786 |

No weight raises held-out recall@5. The best weight on the tune set is 0.5 (tune MRR 0.921 against 0.915), but on the held-out queries it lowers MRR from 0.907 to 0.891, through the cross-lingual queries. Weights 0.1 to 0.3 add 0.001 held-out MRR, which is one query moving by one rank. Pure rerank (weight 1) loses the short Japanese queries (held-out recall@5 0.875 to 0.625). The `rerank` column in the results below is weight 0.5 on all 102 queries: recall@5 is the same as hybrid and MRR is 0.911 against 0.913.

**Longer passages do not help.** A one-time run sent the title and the full note body instead of the snippet (316 more pairs). Every weight below 1 gave the same held-out numbers as the snippet passage, and pure rerank was worse: held-out recall@5 0.862 and MRR 0.863. The snippet passage is not what limits the reranker.

**Latency.** The reranker is one more AI call after the vault search, so it adds its full time to each search. Timed with `cf ai run` from a laptop, five runs each: a call with 1 context took 839 to 1,757 ms (median 956 ms), and a call with 20 long contexts (10,240 input tokens, 512 for each context, 2.9 neurons) took 1,162 to 1,836 ms (median 1,319 ms). Most of each time is the CLI and the network path to the API. The difference, about 360 ms median, is the best estimate of the added time for each search from a Worker with these numbers. Snippet passages are shorter, so the real cost is likely lower (a guess; it was not timed in a Worker).

**Decision.** The gate is that held-out recall@5 and MRR both improve and no keyword-strong kind drops. Recall@5 does not improve, and MRR drops at the weight that the tune set picks. So `RANKING.rerank.enabled` stays `false`, with `topN` 20 and `weight` 0.5. If Workers AI adds a multilingual reranker, test it: change `RERANK_MODEL` (and the model name in `scripts/eval` and the fake), run `pnpm eval` to fill the cache, then run `pnpm eval:tune`.

## Results

<!-- eval:results -->

### Recall@5 and MRR by query kind

| Query kind | Queries | keyword R@5 | keyword MRR | vector R@5 | vector MRR | hybrid R@5 | hybrid MRR | rerank R@5 | rerank MRR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | 25 | 1.000 | 0.960 | 0.860 | 0.860 | 1.000 | 1.000 | 1.000 | 1.000 |
| paraphrase | 26 | 0.462 | 0.384 | 0.923 | 0.875 | 0.923 | 0.854 | 0.923 | 0.828 |
| cross_lingual | 27 | 0.259 | 0.227 | 0.889 | 0.944 | 0.907 | 0.868 | 0.907 | 0.888 |
| short_ja | 12 | 0.292 | 0.333 | 0.833 | 0.875 | 0.875 | 0.958 | 0.875 | 0.958 |
| all positive | 90 | 0.528 | 0.490 | 0.883 | 0.892 | 0.933 | 0.913 | 0.933 | 0.911 |

### Negative queries (no relevant note)

| Mode | Negative queries | No result | Mean false hits in the top 5 |
| --- | --- | --- | --- |
| keyword | 12 | 7 | 1.5 |
| vector | 12 | 0 | 4.3 |
| hybrid | 12 | 0 | 4.7 |
| rerank | 12 | 0 | 4.7 |

### Duplicate detection (similar_meaning)

| Threshold | Flagged | Precision | Recall |
| --- | --- | --- | --- |
| 0.60 | 17 | 0.882 | 1.000 |
| 0.65 | 16 | 0.938 | 1.000 |
| 0.70 | 14 | 1.000 | 0.933 |
| 0.72 | 13 | 1.000 | 0.867 |
| 0.75 | 9 | 1.000 | 0.600 |
| 0.80 | 6 | 1.000 | 0.400 |
| 0.85 | 5 | 1.000 | 0.333 |
| 0.90 | 0 | - | 0.000 |

SIMILAR_MEANING_MIN is 0.75. Pair scores (duplicate, score): d01 dup 0.739, d02 dup 0.853, d03 dup 0.878, d04 dup 0.665, d05 dup 0.756, d06 dup 0.850, d07 dup 0.745, d08 dup 0.888, d09 dup 0.798, d10 dup 0.747, d11 dup 0.863, d12 dup 0.717, d13 dup 0.842, d14 dup 0.737, d15 dup 0.795, x01 not 0.447, x02 not 0.568, x03 not -, x04 not 0.567, x05 not 0.484, x06 not 0.662, x07 not 0.556, x08 not 0.618, x09 not 0.482, x10 not -, x11 not 0.491, x12 not -, x13 not 0.524, x14 not 0.566, x15 not 0.515.

<!-- /eval:results -->
