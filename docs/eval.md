# Retrieval eval

The retrieval eval measures how well `memory_search` finds the notes that answer a question. It compares keyword-only, vector-only, hybrid and typed search on one fixed set of notes and questions. The gate is the rule that hybrid search must not rank worse than keyword-only search. A ranking change must keep this gate green.

## What runs

`packages/worker/test/eval/eval.test.ts` runs in Vitest in workerd, like the other Worker tests, and needs no network:

1. Write the corpus into an empty vault through the vault Durable Object `write` method, with `on_duplicate: "create"`. This is the commit path with supersession. The Worker-side lookup for similar meaning does not run here, because every corpus note must be written.
2. Run the real Queue consumer (`worker.queue`) on the index jobs that the writes sent. It cuts the notes into chunks, embeds them and writes the vectors.
3. Send each query to the real `memory_search` tool over `/mcp` with a personal access token, four times: `keyword` (one `lex` item with the query text), `vector` (one `vec` item), `hybrid` (the plain `query`) and `typed` (the fixed `searches` of the query, see [Typed searches](#typed-searches)). Check that no result has a `notice`, so a fallback to keyword search cannot pass unseen. Take the paths of the first 10 results.
4. For each dedup pair, embed `dedupText(title, body)` and run `nearestNotes` in the vault over the active notes, the same scan that `memory_write` makes, and record the score of the existing note. Then send the pair to `memory_write` with `on_duplicate: "return"` and check that it flags the existing note as `similar_meaning` exactly when that score is at least `SIMILAR_MEANING_MIN`, and as `nearby_meaning` exactly when the score is from `SIMILAR_MEANING_HINT_MIN` to less than `SIMILAR_MEANING_MIN`.
5. Compute the metrics and print the tables.
6. Fail when one of these gates fails:
   - Hybrid recall@5 or hybrid MRR is lower than keyword-only, over all positive queries.
   - Hybrid recall@5 or hybrid MRR is lower than keyword-only on the `exact` or the `short_ja` queries, where keyword search is strong.
   - Typed recall@5 or typed MRR is lower than hybrid, over all positive queries or on the `exact` or the `short_ja` queries.
   - A labeled non-duplicate reaches `SIMILAR_MEANING_MIN` or `SIMILAR_MEANING_HINT_MIN`.
   - A recall@5 or an MRR of a mode, over all positive queries or for one kind, is lower than its value in `baseline.json`. These floors catch a change that makes all modes worse together, which the comparisons between modes do not catch.

The run takes about 10 seconds.

## Metrics

- **Recall@5**: the share of the relevant notes of a query that are in the first 5 results. A query with two relevant notes and one of them in the top 5 scores 0.5.
- **MRR** (mean reciprocal rank): 1 divided by the rank of the first relevant result, or 0 when no relevant note is in the first 10 results.
- Both are averages over the queries that have relevant notes. Negative queries have no relevant note, so every result of a negative query is a false hit, and the precision of its top 5 is 0 whenever it returns anything. The eval reports them apart: how many give no result, and the mean number of false hits in the top 5.
- **Held-out queries**: every third query of each kind (33 positive queries), the same split as in `pnpm eval:tune`. The results show hybrid and typed search on them, because the weights were tuned on the other queries.
- **Duplicate detection**: for each labeled pair of a new note and an existing note, the eval checks whether the existing note gets a `similar_meaning` duplicate score at or above each threshold. Precision is the share of flagged pairs that are true duplicates. Recall is the share of true duplicates that are flagged.

## The data

All data is in `packages/worker/test/eval/`:

| File | Content |
| --- | --- |
| `corpus/*.ts` | 131 notes of personal agent memory: decisions with reasons, preferences, facts, people, projects, events and tasks. About half are in Japanese. Eleven are in Chinese (`corpus/chinese.ts`): seven in Traditional Chinese with Taiwan usage (`臺北` and `台北`), and four in Simplified Chinese. The set has near-duplicates (the same fact written twice, sometimes in two languages), three supersession chains, and four long notes that make more than one chunk. |
| `queries.ts` | 118 queries. Each names the paths of the active notes that answer it, and has a fixed list of typed searches. |
| `dedup.ts` | 30 labeled pairs for the duplicate check: 15 restatements of a corpus note and 15 notes on the same subject that state a different fact. |
| `embeddings.json` | The bge-m3 embedding of every text that the eval sends to Workers AI. |
| `baseline.json` | The recall@5 and MRR of each mode, over all positive queries and for each kind, from the last `pnpm eval`. The eval fails when a value is lower. |

The query kinds:

| Kind | Queries | What it tests |
| --- | --- | --- |
| `exact` | 25 | Names, IDs and rare terms that are in the note, such as `KT-2291` or `ワンストップ特例` |
| `paraphrase` | 26 | The same language as the note, with no or few words in common |
| `cross_lingual` | 27 | An English query for a Japanese note, or a Japanese query for an English note |
| `short_ja` | 12 | Two-character Japanese words, which the trigram index cannot match |
| `short_zh` | 8 | Two-character Chinese words in the body of a note, also a word inside a longer word (`民國` in `中華民國`) |
| `variant_zh` | 8 | A Chinese query in the other script, with `台` for `臺`, or with `API` for `ＡＰＩ`, so the query text is not in the note |
| `negative` | 12 | Questions that no note answers |

Queries refer to notes by path, because a path is unique and stays the same in an export. The write path gives each note its ID.

### Limits of the set

- The same agent wrote the notes and the queries. It tried not to copy note wording into the queries, but the set still has the bias of one author. Real questions are better evidence.
- Notes of type `task` get no vectors (see `docs/vectors.md`), so vector-only search cannot find them. Nine queries expect a task note.
- The vector scan is exact in the tests and in production, because it is the same code in the vault Durable Object ([vectors.md](vectors.md#search-by-meaning)). Only the embeddings come from a cache instead of Workers AI.

## Embedding cache

The tests have no Workers AI. The fake AI in `packages/worker/test/fakes/semantic.mjs` gives hashed trigram vectors to all other tests. The eval loads `embeddings.json` into the fake first (`useEmbeddingCache`). Then the fake returns the real bge-m3 vector for each text in the cache.

- The key is the SHA-256 of the exact text that the Worker sends, for example `embeddingText(title, chunk)` from the indexer, or the query text from search. The value is the vector as little-endian float32, in base64.
- A text that is not in the cache is a cache miss. The fake records it and returns a hashed trigram vector, and the eval then fails with `the embedding cache is stale`. The fake records misses instead of failing at once, so one run finds every missing text, from the indexer, the search and the duplicate check.

## Rerun

Run from the repository root:

```sh
pnpm eval
```

`packages/eval` runs the eval test and reads the texts that the cache did not have. It embeds them with `cf ai run` and the model that `embeddings.json` names in `model` (`@cf/baai/bge-m3`), on the account of your `cf` sign-in (`cf auth login`), 50 texts for each call. Then it runs the eval again. When nothing is missing, it removes the vectors that the run did not use, writes `embeddings.json`, writes `baseline.json` from the run, and writes the result tables below. Commit the three files together. A drop below the old baseline fails the run, but `pnpm eval` still writes the new baseline, so an intended drop shows in the diff of `baseline.json`.

Workers AI bills the embedding calls in neurons: bge-m3 costs 1,075 neurons for each million input tokens. A full refill of about 380 texts is less than 60,000 tokens, so less than 65 neurons, far below the free 10,000 neurons a day. A run with a current cache makes no AI call.

`pnpm test` and `pnpm check` run the same eval from the committed cache.

## Tune the ranking

`packages/worker/test/eval/tune.test.ts` searches the fusion weights. It runs only on request:

```sh
pnpm eval:tune
```

It loads the same vault, embeds each query and each typed search once, and then calls the real vault `search` method for each weight set in its grid, with the values changed in `RANKING`. The grid covers `keyword`, `vector`, `rrfK` and `vectorMinScore`. To limit overfitting to a set that one agent wrote, it holds out every third query of each kind (37 queries), ranks the weight sets on the other 81, and prints the held-out result next to the tune result. A weight set is allowed only if it keeps hybrid at or above keyword-only on the `exact` and `short_ja` tune queries. Change `RANKING` only when the held-out result also improves, then run `pnpm eval`. It also sweeps `firstSearch` for typed searches.

## Typed searches

Each query in `queries.ts` has a fixed `searches` list: the typed searches that an agent could write for it. The lists were written from the query text alone, without the wording of the notes, by one rule:

- `exact` and `short_ja`: a `lex` item and a `vec` item with the query text.
- `paraphrase`, `cross_lingual` and `negative`: a `vec` item with the query text, a `hyde` passage in the language of the query, a `hyde` passage in the other language, and a `lex` item with the key nouns in both languages.

The eval runs them as the `typed` column. It fails when typed search is below hybrid search on recall@5 or MRR, over all positive queries or on the `exact` or `short_ja` queries.

**Weight of the first item.** `pnpm eval:tune` sweeps `firstSearch`, the factor for the lists of the first item, with the other weights at their current values:

| `firstSearch` | Tune R@5 | Tune MRR | Held-out R@5 | Held-out MRR |
| --- | --- | --- | --- | --- |
| 1 | 0.943 | 0.975 | 0.897 | 0.931 |
| 1.5 | 0.943 | 0.975 | 0.897 | 0.914 |
| 2 | 0.951 | 0.967 | 0.897 | 0.914 |
| 3 | 0.951 | 0.959 | 0.897 | 0.914 |
| 4 | 0.951 | 0.951 | 0.897 | 0.914 |

Factors 1, 1.5 and 2 have the same tune objective (R@5 + MRR = 1.918). Kioku uses 2. It has the highest tune recall, and on all 90 positive queries it keeps typed search at or above hybrid search on recall@5 and MRR in each kind. With factor 1, paraphrase recall@5 drops to 0.904, below hybrid (0.923). Factor 1 has a higher held-out MRR (0.931 against 0.914), which is one or two queries that move by one rank.

**Limits.** The same agent wrote the notes, the queries and the typed searches. It removed names and terms that it knew only from the relevant paths or from other queries, but real agents write other searches. The eval cannot measure how well agents follow the tool description.

## Add real questions

The owner's own notes and questions are better evidence than the synthetic set:

1. Export the vault with `pnpm kioku export`. Each file in `notes/` has its path and its text.
2. Add the notes to a new file in `packages/worker/test/eval/corpus/` and add it to `corpus/index.ts`. Remove secrets and private data first, because the files go into Git.
3. Add one entry to `queries.ts` for each question: its kind, the question as you would ask an agent, the paths of the notes that answer it, and the typed searches by the rule in [Typed searches](#typed-searches).
4. Run `pnpm eval`, check the new tables, and commit.

## Calibration

These numbers were measured with real bge-m3 vectors and an exact cosine ranking. They set the constants on main.

**Stopwords.** With the first weights (keyword 1, vector 0.8, k = 60), plain English questions matched unrelated notes through words such as `the`, `what` and `I`. A short word such as `I` or `do` also went to the title `LIKE` list, which matches almost every title. Dropping English stopwords from the keyword terms (`keywordTerms` in `packages/worker/src/search/query.ts`) changed these results:

| Ranking | All R@5 | All MRR | Held-out R@5 | Held-out MRR |
| --- | --- | --- | --- | --- |
| keyword-only, before | 0.439 | 0.410 | 0.414 | 0.416 |
| keyword-only, with stopwords dropped | 0.528 | 0.490 | 0.552 | 0.552 |
| hybrid with the first weights, before | 0.744 | 0.718 | 0.707 | 0.683 |
| hybrid with the first weights, with stopwords dropped | 0.883 | 0.839 | 0.845 | 0.839 |

**Weights.** Without k = 3, the grid has 240 weight sets. The best sets form a flat region with the vector list at about 4 to 12 times the weight of each keyword list and k = 5 or 10. The grid picked keyword 1, vector 4, k = 5 and `vectorMinScore` 0.4. On the tune set this gives R@5 0.951 and MRR 0.915. On the held-out queries it gives R@5 0.897 and MRR 0.907, against 0.845 and 0.839 for the first weights with stopwords dropped, and 0.879 and 0.853 for vector-only. The vector list needs the larger weight because a query adds up to three keyword lists (word BM25, trigram BM25 and bigram BM25) and only one vector list.

**Rank constant.** After the factor for notes without vectors (below), a lower k ranks the first vector hit of a cross-lingual query above a note that is a little lower in the vector list but first in an English keyword list. With keyword 1, vector 4 and `vectorMinScore` 0.4, on all 106 positive queries through the eval:

| k | hybrid MRR | held-out hybrid MRR | typed MRR |
| --- | --- | --- | --- |
| 10 | 0.900 | 0.914 | 0.970 |
| 5 | 0.914 | 0.914 | 0.975 |
| 4 | 0.925 | 0.929 | 0.975 |
| 3 | 0.929 | 0.929 | 0.975 |
| 2 | 0.929 | 0.929 | 0.970 |
| 1 | 0.929 | 0.929 | 0.970 |

Recall@5 is the same for each k. Kioku uses k = 3, the highest k with the best hybrid MRR, because typed MRR drops from k = 2. Three cross-lingual queries move to rank 1: `when is my mom's birthday`, `when does my personal domain name expire` and `how often do I take piano lessons`. Hybrid cross-lingual MRR goes from 0.864 to 0.926, the same as vector-only.

**Bigram weight.** The bigram list finds a substring of a Chinese or Japanese run, also inside a longer word, so it can rank a note that has the characters in another word. For `車検`, it finds `車検証` in the moving checklist, while the relevant note (`facts/car`) says "shaken inspection" in English. With the bigram list at the keyword weight 1, the first `lex` item of a typed search (factor 2) put that note first, and typed MRR on `short_ja` fell below hybrid (0.875 against 0.917), which fails the gate. Weights 0.5 and 0.25 gave the same results: every gate passes, and typed MRR over all positive queries is 0.947 (0.942 at weight 1). Kioku uses `bigram` 0.5, the larger weight, because the list is the only keyword list for a run that the segmenter splits into single characters.

**Notes without vectors.** A `task` note gets no vectors, so only the keyword lists can rank it. With the vector list at 4 times the weight of a keyword list, each of the first 6 vector hits (4/11 or more) scores more than a task that is first in the word and the trigram list (2/6). For the cross-lingual query `when does my personal domain name expire`, the task `tasks/renew-domain` was first or second in the keyword lists and ninth in the hybrid result. Now the vault multiplies the keyword score of a note without vectors by the total weight of all the lists divided by the weight of the keyword lists, as if the note were at the same rank in the vector lists. This changed these numbers on all 106 positive queries:

| Mode | R@5 before | R@5 after | MRR before | MRR after | Held-out MRR before | Held-out MRR after |
| --- | --- | --- | --- | --- | --- | --- |
| hybrid | 0.939 | 0.948 | 0.910 | 0.914 | 0.902 | 0.914 |
| typed | 0.948 | 0.991 | 0.947 | 0.975 | 0.924 | 0.985 |

The hybrid gain is the one query above (rank 9 to 2), which also raises hybrid cross-lingual R@5 from 0.907 to 0.944. The typed gain is larger, because the `lex` item of a paraphrase or cross-lingual query often names the words of the task: typed paraphrase and cross-lingual R@5 go to 1.000. Keyword-only and vector-only results do not change, because a search with one kind of list gets the factor 1. Negative queries keep the same false hits.

**Vector score floor.** bge-m3 gives scores of about 0.4 to 0.55 to the nearest note of a question that no note answers, and some right answers score below 0.4 too. So a floor removes few false hits before it removes right answers:

| `vectorMinScore` | Held-out R@5 | Held-out MRR | Negative false hits in the top 5 (hybrid) |
| --- | --- | --- | --- |
| 0 | 0.897 | 0.880 | 5.0 |
| 0.4 | 0.897 | 0.905 | 4.7 |
| 0.45 | 0.862 | 0.846 | 3.1 |
| 0.5 | 0.828 | 0.794 | 1.9 |

Each row is the best weight set for that floor. Kioku uses 0.4, the highest floor that costs no held-out recall. Negative queries still get results. A cosine floor cannot remove them without losing answers.

**Dedup.** The highest labeled non-duplicate scores 0.662 (a farewell lunch for a person with a note of their own), and the lowest duplicate scores 0.665. A false positive stops a write, so the threshold leaves a margin above the highest non-duplicate. `SIMILAR_MEANING_MIN` is 0.75: precision 1.000, recall 0.600. At 0.80 the recall is 0.400, and at 0.70 it is 0.933 with a margin of only 0.04.

**Dedup hint.** A note from 0.70 (`SIMILAR_MEANING_HINT_MIN`) to less than 0.75 comes back as `nearby_meaning` and does not stop the write. A false hint costs less than a false block, but the floor still stays above every labeled non-duplicate. At 0.70 the precision is 1.000 and the recall is 0.933 (14 of 15 restatements get a hint or a block). 0.67 gives the same recall with a margin of only 0.008 above the highest non-duplicate, so Kioku uses 0.70.

## Rerank experiment

The design allows an optional rerank of the top 20 with a Workers AI reranker, behind a flag, if the eval shows a gain. The eval shows no gain, so Kioku does not rerank. Commit `76516d4` (branch `experiments/rerank`, kept outside `main`) holds the reference implementation that gave these numbers.

**The model.** The Workers AI catalog has one reranker, `@cf/baai/bge-reranker-base` (checked with `cf ai models list --search rerank` in November 2026; `@cf/qwen/qwen3-embedding-0.6b` is an embedding model). The input is `query`, `contexts: [{ text }]` and an optional `top_k`. The output is `response: [{ id, score }]`, sorted by score, where `id` is the index of the context and `score` is a sigmoid relevance in [0, 1]. The generated `Ai_Cf_Baai_Bge_Reranker_Base_Input` type leaves out `query`, but the model page and the API need it. The model was trained on English and Chinese. On a Japanese passage it gives very low scores: for an English question, the Japanese statement of the answer scored 0.0002 and the English statement scored 0.076.

**Method.** `hybridSearch` asked the vault for `max(limit, 20)` fused results, sent the first 20 to the reranker in one call, and ordered all results by one blended score:

`blended = (1 - weight) × fused / topFused + weight × relevance`

`fused` is the fused score after the pinned and recency boosts, `topFused` is the highest fused score of the query, and `relevance` is the reranker score (0 for results after the first 20). The passage for each result was the title and the snippet lines. The eval cached the real score of each query and passage pair (about 1,200 pairs) and the fake AI returned them, so the runs needed no network. A tune test swept the weight on the tune set (69 queries) and checked it on the held-out third (33 queries), with the same split and the same rule for the keyword-strong kinds as the fusion weights.

**Weight sweep.** Weight 0 is the hybrid ranking that Kioku ships.

| Rerank weight | Tune R@5 | Tune MRR | Held-out R@5 | Held-out MRR | Held-out exact R@5 / MRR | Held-out paraphrase R@5 / MRR | Held-out cross_lingual R@5 / MRR | Held-out short_ja R@5 / MRR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 0.951 | 0.915 | 0.897 | 0.907 | 1.000 / 1.000 | 0.875 / 0.775 | 0.833 / 0.901 | 0.875 / 1.000 |
| 0.1 | 0.951 | 0.915 | 0.897 | 0.908 | 1.000 / 1.000 | 0.875 / 0.775 | 0.833 / 0.903 | 0.875 / 1.000 |
| 0.2 | 0.951 | 0.907 | 0.897 | 0.908 | 1.000 / 1.000 | 0.875 / 0.775 | 0.833 / 0.903 | 0.875 / 1.000 |
| 0.3 | 0.951 | 0.915 | 0.897 | 0.908 | 1.000 / 1.000 | 0.875 / 0.775 | 0.833 / 0.903 | 0.875 / 1.000 |
| 0.5 | 0.951 | 0.921 | 0.897 | 0.891 | 1.000 / 1.000 | 0.875 / 0.775 | 0.833 / 0.849 | 0.875 / 1.000 |
| 0.7 | 0.951 | 0.915 | 0.897 | 0.891 | 1.000 / 1.000 | 0.875 / 0.775 | 0.833 / 0.849 | 0.875 / 1.000 |
| 1 | 0.926 | 0.870 | 0.897 | 0.845 | 1.000 / 1.000 | 0.875 / 0.775 | 0.944 / 0.796 | 0.625 / 0.786 |

No weight raises held-out recall@5. The best weight on the tune set is 0.5 (tune MRR 0.921 against 0.915), but on the held-out queries it lowers MRR from 0.907 to 0.891, through the cross-lingual queries. Weights 0.1 to 0.3 add 0.001 held-out MRR, which is one query moving by one rank. Pure rerank (weight 1) loses the short Japanese queries (held-out recall@5 0.875 to 0.625).

On all 102 queries through `memory_search`, weight 0.5 gave:

| Query kind | Queries | hybrid R@5 | hybrid MRR | rerank R@5 | rerank MRR |
| --- | --- | --- | --- | --- | --- |
| exact | 25 | 1.000 | 1.000 | 1.000 | 1.000 |
| paraphrase | 26 | 0.923 | 0.854 | 0.923 | 0.828 |
| cross_lingual | 27 | 0.907 | 0.868 | 0.907 | 0.888 |
| short_ja | 12 | 0.875 | 0.958 | 0.875 | 0.958 |
| all positive | 90 | 0.933 | 0.913 | 0.933 | 0.911 |

Negative queries kept the same 4.7 mean false hits in the top 5.

**Longer passages do not help.** A one-time run sent the title and the full note body instead of the snippet (316 more pairs). Every weight below 1 gave the same held-out numbers as the snippet passage, and pure rerank was worse: held-out recall@5 0.862 and MRR 0.863. The snippet passage is not what limits the reranker.

**Latency.** The reranker is one more AI call after the vault search, so it adds its full time to each search. Timed with `cf ai run` from a laptop, five runs each: a call with 1 context took 839 to 1,757 ms (median 956 ms), and a call with 20 long contexts (10,240 input tokens, 512 for each context, 2.9 neurons) took 1,162 to 1,836 ms (median 1,319 ms). Most of each time is the CLI and the network path to the API. The difference, about 360 ms median, is the best estimate of the added time for each search. It was not timed in a Worker. Snippet passages are shorter, so the real cost is likely lower (a guess).

**Conclusion.** The gate was that held-out recall@5 and MRR both improve and no keyword-strong kind drops. Recall@5 does not improve, and MRR drops at the weight that the tune set picks. A rerank would add a second AI call and about 360 ms to each search for no gain, so Kioku does not ship it.

**Repeat the experiment.** Do this when Workers AI adds a new reranker, preferably one that handles many languages:

1. Start a branch from `main` and port the reference implementation from commit `76516d4` (`git show --stat 76516d4`). That commit has the older layout without `packages/`: `worker/src/search/rerank.ts`, the `RANKING.rerank` flag in `fuse.ts`, the call in `hybrid.ts`, the reranker in `worker/test/fakes/semantic.mjs`, the rerank score cache (`worker/test/eval/rerank-scores.json`, `harness.ts` and the eval script), the `rerank` column in `eval.test.ts` and the weight sweep in `tune.test.ts`.
2. Set the new model name in `rerank.ts`, in the eval cache script and in the fake, and check its input and output on its model page.
3. Run `pnpm eval`. After the embeddings are current, it scores the missing pairs with `cf ai run`, one call for each query. A full refill is about 1,200 pairs in about 100 calls, at most about 170 neurons for `bge-reranker-base`.
4. Run `pnpm eval:tune` and read the held-out rows. Ship the rerank only if held-out recall@5 and MRR both improve and no keyword-strong kind drops. Otherwise update this section with the new numbers.

## Embedding model experiment

`@cf/qwen/qwen3-embedding-0.6b` is the default embedding model of AI Search. It has 1,024 dimensions like bge-m3, an 8,192-token context and the same price for each token. Its input has `queries` with an `instruction` and `documents` without one, and it takes at most 32 texts in one call. The eval ran it in place of bge-m3 in November 2026. Kioku keeps bge-m3.

**Method.** Commit `6113578` (branch `exp-qwen3`, kept outside `main`) holds the code. The Worker sent the chunks, the dedup text and the import dedup text as `documents`, and the plain query, each `vec` and `hyde` item and the topic as `queries` with the instruction. The fake AI keyed a query by its instruction and its text. `pnpm eval` filled a new cache (379 texts), and `pnpm eval:tune` searched the weights again with three more floors (0.2, 0.25 and 0.3), because qwen3 gives lower scores than bge-m3. Three query variants ran: the default instruction of the model ("Given a web search query, retrieve relevant passages that answer the query"), no instruction (queries sent as documents), and an instruction for Kioku ("Given a question, a name or a few keywords in English or Japanese, retrieve the personal memory notes that answer it"). All runs used less than about 110 neurons.

**Tune results.** Each row is the weight set that the tune queries picked. The held-out columns are the 29 positive held-out queries.

| Model and query input | Weights picked | Held-out hybrid R@5 | Held-out hybrid MRR | Negative false hits in the top 5 (hybrid) |
| --- | --- | --- | --- | --- |
| bge-m3 (shipped) | kw 1, vec 4, k 5, min 0.4 | 0.897 | 0.907 | 4.7 |
| qwen3, default instruction | kw 0.5, vec 2, k 5, min 0.35 | 0.810 | 0.850 | 2.5 |
| qwen3, no instruction | kw 0.5, vec 0.8, k 5, min 0.4 | 0.845 | 0.850 | 4.3 |
| qwen3, Kioku instruction | kw 0.5, vec 2, k 5, min 0.4 | 0.810 | 0.815 | 2.1 |

No qwen3 weight set reaches the bge-m3 held-out MRR. The best held-out row of the grid (default instruction, kw 0.5, vec 1, k 5, min 0.2) gives 0.914 and 0.872, with 4.9 negative false hits.

**Held-out queries by kind.** bge-m3 with the shipped weights, against qwen3 with the default instruction and its tuned weights:

| Query kind | Queries | bge-m3 hybrid R@5 / MRR | qwen3 hybrid R@5 / MRR | bge-m3 typed R@5 / MRR | qwen3 typed R@5 / MRR |
| --- | --- | --- | --- | --- | --- |
| exact | 8 | 1.000 / 1.000 | 1.000 / 1.000 | 1.000 / 1.000 | 1.000 / 1.000 |
| paraphrase | 8 | 0.875 / 0.775 | 0.625 / 0.643 | 0.875 / 0.813 | 1.000 / 0.817 |
| cross_lingual | 9 | 0.833 / 0.901 | 0.944 / 0.944 | 0.833 / 0.889 | 1.000 / 0.917 |
| short_ja | 4 | 0.875 / 1.000 | 0.500 / 0.750 | 0.875 / 1.000 | 0.500 / 0.750 |
| all positive | 29 | 0.897 / 0.907 | 0.810 / 0.850 | 0.897 / 0.914 | 0.931 / 0.889 |

qwen3 is better on cross-lingual queries and on typed recall. It is worse on the two-character Japanese queries (all 12 queries: hybrid R@5 0.625 against 0.875) and on plain paraphrase queries (all 26: hybrid R@5 0.808 against 0.923).

**Negatives and dedup.** qwen3 gives fewer false hits to negative queries (hybrid 2.5 against 4.7 in the top 5), because its floor removes more of them. Dedup is worse: the lowest duplicate scores 0.620 and the highest non-duplicate 0.666, so no threshold separates them. At 0.70 the recall is 0.800 against 0.933 for bge-m3, and at 0.65 the precision is 0.933 with a recall of 0.933.

**Conclusion.** The gate was that held-out recall@5 and MRR do not drop on any kind, and that negatives and dedup do not get worse. qwen3 drops held-out hybrid recall@5 and MRR on paraphrase and short_ja queries, drops held-out typed MRR overall, and makes dedup worse. Kioku keeps bge-m3.

**Repeat the experiment** for a new embedding model:

1. Start a branch from `main` and port the role code from `6113578` (`git show 6113578`): the `EmbedRole` argument of `embedTexts` in `packages/worker/src/semantic/embed.ts` and its callers, the input shapes in `packages/worker/test/fakes/semantic.mjs`, and the instruction key in `packages/eval`.
2. Set `EMBEDDING_MODEL` to the new model, and replace `embeddings.json` with `{ "model": "<model>", "dimensions": 1024, "vectors": {} }`. Check the input shape and the batch limit on its model page.
3. Run `pnpm eval` to fill the cache, then `pnpm eval:tune`, and add floor values to its grid if the model scores lower or higher than bge-m3.
4. Ship the model only if the held-out recall@5 and MRR do not drop on any kind, and negatives and dedup do not get worse. Then retune `RANKING` and `SIMILAR_MEANING_MIN`, and reindex the vault after the deploy (`POST /api/reindex`), because the chunk hash includes the model name. Otherwise update this section with the new numbers.

## Results

<!-- eval:results -->

### Recall@5 and MRR by query kind

| Query kind | Queries | keyword R@5 | keyword MRR | vector R@5 | vector MRR | hybrid R@5 | hybrid MRR | typed R@5 | typed MRR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | 25 | 1.000 | 0.980 | 0.860 | 0.860 | 1.000 | 1.000 | 1.000 | 1.000 |
| paraphrase | 26 | 0.462 | 0.384 | 0.923 | 0.873 | 0.885 | 0.853 | 1.000 | 0.981 |
| cross_lingual | 27 | 0.259 | 0.209 | 0.889 | 0.926 | 0.944 | 0.926 | 1.000 | 0.981 |
| short_ja | 12 | 0.500 | 0.500 | 0.833 | 0.833 | 0.917 | 0.917 | 0.917 | 0.917 |
| short_zh | 8 | 1.000 | 1.000 | 0.750 | 0.625 | 1.000 | 0.917 | 1.000 | 0.917 |
| variant_zh | 8 | 1.000 | 1.000 | 1.000 | 0.938 | 1.000 | 1.000 | 1.000 | 1.000 |
| all positive | 106 | 0.623 | 0.586 | 0.882 | 0.865 | 0.948 | 0.929 | 0.991 | 0.975 |

### Held-out queries: hybrid and typed

| Query kind | Queries | hybrid R@5 | hybrid MRR | typed R@5 | typed MRR |
| --- | --- | --- | --- | --- | --- |
| exact | 8 | 1.000 | 1.000 | 1.000 | 1.000 |
| paraphrase | 8 | 0.750 | 0.771 | 1.000 | 0.938 |
| cross_lingual | 9 | 0.944 | 0.944 | 1.000 | 1.000 |
| short_ja | 4 | 1.000 | 1.000 | 1.000 | 1.000 |
| short_zh | 2 | 1.000 | 1.000 | 1.000 | 1.000 |
| variant_zh | 2 | 1.000 | 1.000 | 1.000 | 1.000 |
| all positive | 33 | 0.924 | 0.929 | 1.000 | 0.985 |

### Negative queries (no relevant note)

| Mode | Negative queries | No result | Mean false hits in the top 5 |
| --- | --- | --- | --- |
| keyword | 12 | 7 | 1.3 |
| vector | 12 | 0 | 4.4 |
| hybrid | 12 | 0 | 4.6 |
| typed | 12 | 0 | 5.0 |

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

SIMILAR_MEANING_MIN is 0.75 and SIMILAR_MEANING_HINT_MIN is 0.7. Pair scores (duplicate, score): d01 dup 0.739, d02 dup 0.853, d03 dup 0.878, d04 dup 0.665, d05 dup 0.756, d06 dup 0.850, d07 dup 0.745, d08 dup 0.888, d09 dup 0.798, d10 dup 0.747, d11 dup 0.863, d12 dup 0.717, d13 dup 0.842, d14 dup 0.737, d15 dup 0.795, x01 not 0.447, x02 not 0.568, x03 not -, x04 not 0.567, x05 not 0.484, x06 not 0.662, x07 not 0.556, x08 not 0.618, x09 not -, x10 not -, x11 not 0.491, x12 not -, x13 not 0.524, x14 not 0.566, x15 not 0.515.

<!-- /eval:results -->
