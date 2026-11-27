# Research: qmd on Cloudflare, and what Kioku must build

> Status: a dated record of the research on 2026-11-26. It does not change when Kioku changes. Its vaults, vault registry and `vault` arguments are gone: Kioku now has one vault. For the current behavior, read [tools.md](../tools.md), [collections.md](../collections.md), [vectors.md](../vectors.md) and [cli.md](../cli.md).

Researched on 2026-11-26. qmd commit `8be0c42395c02ff73bce6d6c2e67d7905b0a771c` (2026-11-20). qmd-cf commit `38a3ac927486bfab529f9815731078d3da40892c` (2026-03-12). Kioku commit `960e90c14a4451fecb1957b89e11ec73e8ed9d64` (2026-11-23).

The goal, from the owner: "ideally I want to build qmd in Cloudflare, with MCP and all the functions to connect local agents and cloud agents." This file treats full qmd parity as the target.

How to read this file: a claim with a file path, a line number or a URL is **sourced**. A claim marked *(inference)* is a judgment of the researcher and has no direct source. qmd paths are relative to the root of the qmd repository. qmd-cf paths start with `qmd-cf/`. Kioku paths are relative to the root of this repository.

## Summary

1. Kioku is already most of "qmd on Cloudflare". It has FTS5 BM25 and vectors with weighted RRF, a remote MCP server with OAuth and PATs, plugins for local agents and an eval. qmd has none of the server, auth or sharing parts (`README.md:184-185` in qmd).
2. The main gap is **collections**. qmd indexes folders of existing Markdown files that a person owns (`README.md:40-48`). Kioku stores memory notes that agents write. Kioku has no way to keep a local folder, such as the `docs/` of a repository, in step with a vault. Build a read-only "file vault" and a `kioku collection sync` command (proposal 1).
3. The second gap is the **agent-facing read surface**: typed sub-queries (`lex`, `vec`, `hyde`), line ranges, a `line` field in results, glob reads, a context tree, a status view and a CLI with `--json` and `--files` (proposals 2 to 5). Each of these fits in the current 7 tools plus the CLI. None needs a new Cloudflare product.
4. **Local and cloud agents** can already share one vault. Every local agent that this file checked (Claude Code, Codex, Cursor, OpenCode, Pi) can connect to a remote Streamable HTTP MCP server with OAuth or a bearer token. So Kioku needs no local stdio bridge. Cloud agents without a browser use a PAT (section "Connect local and cloud agents").
5. **qmd-cf** is a small library (8 commits, one author, no release since 2026-03-12). It is a Durable Object class for FTS5 and Vectorize. It has no MCP, no auth, no CLI and no file ingestion. Kioku is ahead on each part that the goal needs. Take two ideas from it: FTS rows for each chunk, and a character offset for each chunk. Do not take its code (section "qmd-cf compared with Kioku").
6. Keep the earlier decisions. Do not add server-side LLM query expansion or rerank (Kioku measured no gain, `docs/eval.md`, "Rerank experiment (M4)"). Do not move to AI Search. Keeping vectors in the vault DO and deleting Vectorize is still a good subtraction, but do it after the file vaults exist, because file vaults change the chunk counts (proposal 7).
7. The phased plan has five phases. Each phase works end to end: (1) the read surface and the CLI on today's notes, (2) file vaults from local folders, (3) file vaults from Git without the laptop, (4) vectors in the DO, (5) offline use through an export and local qmd.

## What qmd is

### Architecture

- qmd is a local CLI, a library and an MCP server. It indexes Markdown files from folders ("collections") on the local disk (`README.md:1-5`, `README.md:40-56`, `DESIGN.md:3`).
- All state is in one SQLite file, `~/.cache/qmd/index.sqlite` (`README.md:1533-1549`).
- The files on disk are the source of truth. The index is derived data: qmd scans the folders, hashes each file and writes the rows (`README.md:1564-1577`).
- Three local GGUF models run through node-llama-cpp: `embeddinggemma-300M` for embeddings (about 300 MB), `qwen3-reranker-0.6b` for rerank (about 640 MB) and a fine-tuned `qmd-query-expansion-1.7B` for query expansion (about 1.1 GB) (`README.md:596-606`).
- Optional remote providers exist for embeddings (OpenAI-compatible) and rerank (TypeSafe) (`README.md:630-726`, `README.md:1703-1786`).
- The HTTP MCP server has no authentication. It only checks `Origin` and `Host` against loopback. The README says "the endpoints are unauthenticated — put your own auth in front" (`README.md:165-189`).
- The core concept is small, but the code is not small. `src/store.ts` has 7,667 lines and `src/cli/qmd.ts` has 5,531 lines. The repository also has TLA+ specs in `test/formal/` (line counts from `wc -l` at the commit above). So "minimal" describes the data model and the tool surface, not the code size *(inference)*.

### Data shape

The schema is in `src/store.ts:1386-1480` and `src/store.ts:1090-1094`:

| Table | Content |
| --- | --- |
| `content` | Content-addressed text: `hash` (primary key), `doc`, `created_at`. |
| `documents` | `collection`, `path`, `title`, `hash`, `active`. A unique key on `(collection, path)`. |
| `documents_fts` | FTS5 table on `filepath, title, body` with `tokenize='porter unicode61'`. Triggers on `documents` keep it in step (`src/store.ts:977-1015`). |
| `content_vectors` | One row for each chunk: `hash`, `seq`, `pos`, `model`, `embed_fingerprint`. |
| `vectors_by_collection` | The sqlite-vec index, partitioned by collection (`README.md:1541-1547`). |
| `llm_cache` | Cached query expansions and rerank scores (`src/store.ts:1416-1422`). |
| `store_collections` | The collections, with a `context` column (`src/store.ts:1448-1458`). |

- A document ID ("docid") is the first 6 characters of the content hash (`README.md:1568-1571`, `getDocid` at `src/store.ts:3195`).
- Chunks are about 900 tokens (3,600 characters) with 15% overlap. The chunker scores break points (headings 100 to 50, code fence 80, rule 60, blank line 20, list item 5, line break 1) and cuts at the best point in a 200-token window before the target, with a squared distance decay (`src/store.ts:178-185`, `src/store.ts:431-489`, `README.md:1593-1635`).
- The embedded text for a document chunk is `title: <title> | text: <chunk>` for embeddinggemma, and `<title>\n<chunk>` for Qwen3 and remote models (`src/llm.ts:115-122`).

### Search pipeline

`hybridQuery` (`src/store.ts:6942-7286`) does these steps for a plain-text query:

1. **BM25 probe.** Run FTS first. If the top BM25 score is at least 0.85 and leads the second by at least 0.15, skip query expansion (`src/store.ts:491-492`, `src/store.ts:6971-6976`). The BM25 score is normalized as `|x| / (1 + |x|)` (`src/store.ts:5380-5382`).
2. **Query expansion.** The local 1.7B model writes typed lines (`lex:`, `vec:`, `hyde:`) under a GBNF grammar. The prompt is only `/no_think Expand this search query: <query>` (`src/llm.ts:2004`, `src/llm.ts:2012-2017`). The result is cached in `llm_cache` (`src/store.ts:5928-5967`).
3. **Type routing.** `lex` goes to FTS only. `vec` and `hyde` go to vector search only. The original query goes to both. All vector texts are embedded in one batch call (`src/store.ts:7002-7084`).
4. **FTS syntax.** Terms are joined with `AND`. A plain term is a prefix match (`"term"*`). `"phrase"` is an exact phrase, and `-term` becomes `NOT` (`src/store.ts:5184-5268`).
5. **RRF.** `score = Σ weight / (k + rank + 1)` with k = 60. The original-query FTS list and vector list get weight 2, and expansion lists get weight 1. A document at rank 1 in any list gets +0.05, and at rank 2 or 3 gets +0.02 (`src/store.ts:6048-6093`, `src/store.ts:6925-6927`).
6. **Candidates.** Keep the first 40 fused documents (`RERANK_CANDIDATE_LIMIT`, `src/store.ts:495`).
7. **Best chunk.** For each candidate, pick the chunk with the most query-term overlap. Rerank this chunk, not the full body (`src/store.ts:7095-7121`, `src/store.ts:7177-7188`).
8. **Rerank and blend.** The reranker scores each chunk, and the score is cached by query, model and chunk text (`src/store.ts:5983-6045`). Then `blended = w × (1 / rrfRank) + (1 − w) × rerank`, with w = 0.75 for RRF rank 1 to 3, 0.60 for rank 4 to 10 and 0.40 after (`src/store.ts:7196-7206`).
9. Optional `explain` output gives the contribution of each list to each result (`buildRrfTrace`, `src/store.ts:6096`).

The README does not agree with the code on two score formulas. It gives `Math.abs(score)` for BM25 and `1 / (1 + distance)` for vectors (`README.md:551-557`). The code uses `|x| / (1 + |x|)` (`src/store.ts:5380-5382`) and `1 − distance` (`src/store.ts:5681`). Read the code, not the README, for numbers.

### CLI and MCP surface

- CLI: `collection`, `context`, `embed`, `update`, `search` (BM25 only), `vsearch` (vectors only), `query` (hybrid), `get`, `multi-get`, `status`, `doctor`, `cleanup`, `bench`, `mcp` (`src/cli/qmd.ts:5058-5462`, `README.md:979-1003`). `--json` and `--files` outputs are for agents (`README.md:74-87`).
- MCP tools: `query`, `get`, `multi_get`, `status`, `metadata`. All are read-only (`src/mcp/server.ts:335`, `513`, `590`, `663`, `706`). A resource template `qmd://{+path}` reads one document with line numbers (`src/mcp/server.ts:280-320`).
- The `query` tool takes either `query` (plain text, expanded on the server) or `searches` (1 to 10 typed sub-queries) (`src/mcp/server.ts:324-409`, `README.md:191-202`). Its description teaches the agent the lex syntax and when to write `hyde` (`src/mcp/server.ts:339-399`).
- In `structuredSearch`, the first ranked list gets weight 2 (`src/store.ts:7492-7493`). The tool description says "First sub-query gets 2× weight" (`src/mcp/server.ts:365`, `src/mcp/server.ts:406`). But the code pushes all `lex` lists before the `vec` lists (`src/store.ts:7427-7486`). So if the agent puts `vec` first and a `lex` second, the `lex` list gets the double weight *(inference from the code order)*.
- **Context tree.** The owner attaches a text to a collection or to a path prefix (`qmd context add qmd://notes "Personal notes and ideas"`). Each result returns all matching context texts, from the most general to the most specific (`src/store.ts:4581-4620`, `README.md:45-48`). The README calls this "the key feature of QMD".
- **Dynamic instructions.** At `initialize`, the server builds its instructions from the index: document count, collection names, missing embeddings, and the sub-query syntax (`src/mcp/server.ts:158-216`).

### What qmd leaves out

- Authentication, users and scopes (`README.md:184-185`).
- Writes from agents. The MCP surface has no write tool (`src/mcp/server.ts`, the five tools above).
- Versions, history, audit, duplicate checks, secret scans and sync. The files on disk are the only state that a person edits.
- A server that runs when the laptop is off. Everything is local (`README.md:3-5`).

## Kioku today

### Architecture

- One Worker serves OAuth, `/mcp`, the REST API and the dashboard (`AGENTS.md`). The bindings are in `packages/worker/cloudflare.config.ts:62-88`: four SQLite DO classes (`VaultDurableObject`, `DailyLimits`, `VaultRegistry`, `GitSync`), KV for OAuth, R2 for the mirror, one Queue, Workers AI and one Vectorize index.
- The vault DO is the source of truth. One DO holds one vault (`CONTEXT.md`). The R2 mirror and the vectors are derived data that the Queue consumer writes after each commit (`docs/vectors.md`, `docs/mirror-format.md`).

### Data shape

- `notes` has `id` (ULID), `path`, `title`, `type`, `status`, `topic_key`, `body`, tags, `version`, supersession links, `content_hash` and `pinned` (`packages/worker/drizzle/0000_init.sql:43-63`).
- Other tables: `note_versions`, `links`, `observations`, `chunks`, `audit`, `tombstones` (`packages/worker/drizzle/0000_init.sql`).
- Two external-content FTS5 tables on `notes`: `notes_fts` (`porter unicode61 remove_diacritics 2`) and `notes_fts_tri` (`trigram case_sensitive 0 remove_diacritics 1`), each kept in step by three triggers (`packages/worker/drizzle/0001_fts.sql`).
- `chunks` keeps `note_id`, `idx`, `text`, `hash`, `vector_id` and `embedded_version`. It does not keep the vector (`packages/worker/drizzle/0000_init.sql:12-20`).
- Chunks are at most 800 estimated tokens, cut at headings, then paragraphs, then sentences, with no overlap (`packages/worker/src/semantic/chunk.ts:1-2`, `docs/vectors.md`, "Chunks").
- Embeddings: `@cf/baai/bge-m3`, 1,024 dimensions (`packages/worker/src/semantic/embed.ts:3-4`). Vector ID `<vault>:<note id>:<idx>`, namespace = vault, metadata `note_id`, `type`, `status`, `path_prefix`, `version`, `chunk_hash` (`docs/vectors.md`, "Vector IDs and metadata"). Tasks and archived notes get no vectors (`packages/worker/src/indexer/vectors.ts:40`).

### Search pipeline

1. In `auto` mode, the Worker embeds the query and asks Vectorize for 100 nearest chunks, with a 2-second limit. On failure it uses keyword search and sets a notice (`packages/worker/src/search/hybrid.ts:45-72`, `packages/worker/src/search/semantic.ts:7-9`, `semantic.ts:90-101`).
2. The vault DO makes up to three keyword lists: porter BM25, trigram BM25 (terms of 3 or more code points) and a title `LIKE` list (shorter terms). Each list has at most 50 rows and BM25 weights `4.0, 1.0, 2.0` for title, body and tags (`packages/worker/src/search/search.ts:35-36`, `search.ts:73-86`).
3. Terms are each quoted and joined with `OR`. English stopwords are dropped (`packages/worker/src/search/query.ts:11-102`).
4. RRF with k = 5. Keyword lists have weight 1 and the vector list has weight 4. Vector hits below cosine 0.4 are dropped. An exact title or `topic_key` match comes first. Pinned notes get ×1.2. `event` and `task` notes decay with a 30-day half-life and a floor of 0.5 (`packages/worker/src/search/fuse.ts:3-30`, `search.ts:101-152`).
5. Several vaults: one search for each vault, then RRF by rank with weight 1 for each vault (`packages/worker/src/mcp/fanout.ts:26-58`).
6. Snippets: up to 2 lines that contain a query term, or the best chunk for a hit that only the vector list found (`packages/worker/src/search/snippet.ts:19-37`, `packages/worker/src/vault/recall.ts:226-237`).
7. No query expansion. No rerank: the M4 experiment found no held-out gain and about 360 ms more for each search (`docs/eval.md`, "Rerank experiment (M4)").
8. The eval: 120 notes, 102 queries, hybrid R@5 0.933 and MRR 0.913 on all positive queries (`docs/eval.md`, "Results").

### MCP and CLI surface

- Seven memory tools plus `whoami`, and the resource template `memory://{vault}/{+path}` (`docs/tools.md`). The tool count is a deliberate limit, "because each tool costs context in every agent session" (`docs/tools.md`, `memory_forget`).
- `memory_search` takes `query`, `filters`, `mode` (`auto`, `keyword`, `semantic`) and `limit` (`packages/worker/src/mcp/tools.ts:180-196`).
- The server instructions are one fixed string (`packages/worker/src/mcp/instructions.ts:1-9`, used at `packages/worker/src/mcp/server.ts:22`).
- The vault registry keeps only `name`, `created_at` and `is_default` (`packages/worker/src/vault/registry.ts:27-30`).
- The CLI has no search command. It has `init`, `export`, `import`, `sync init` and `plugin chatgpt` (`packages/cli/src/index.ts:28-155`). The REST search route `GET /api/v1/vaults/:vault/search` needs a dashboard session cookie, not a PAT (`packages/worker/src/api/v1/routes.ts:95-96`, `routes.ts:157-166`). The PAT routes are `/mcp`, `/api/context`, `/api/export`, `/api/import` and `/api/reindex` (`docs/tokens.md`, `packages/worker/src/index.ts:33-79`). So a script that searches today calls `/mcp` with JSON-RPC (`docs/tokens.md`, "Use the token in a script").


## qmd-cf

qmd-cf (https://github.com/StableModels/qmd-cf) calls itself "a DO-native reimagination of qmd" (`qmd-cf/README.md:3`).

### Maturity

- 8 commits by one author, from 2026-03-01 to 2026-03-12. No commit since (`git log` at the commit above). The repository has 0 stars and 0 forks (`gh repo view`, read on 2026-11-26).
- npm package `@stablemodels/qmd-cf`, version 0.3.0 (`qmd-cf/package.json:2-3`). Three releases: 0.1.0 and 0.2.0 on 2026-03-01, 0.3.0 on 2026-03-12 (`npm view @stablemodels/qmd-cf time`).
- MIT license (`qmd-cf/LICENSE`).
- 181 unit tests on `bun test` with a `bun:sqlite` mock, and 26 tests in workerd through `@cloudflare/vitest-pool-workers` (`qmd-cf/CLAUDE.md:76-79`; the `it(` and `test(` counts in `qmd-cf/tests/` agree). CI runs Biome, the build and the tests on each pull request (`qmd-cf/.github/workflows/ci.yml`).
- About 1,600 lines of source in `qmd-cf/src/` (`wc -l`). `qmd-cf/src/qmd.ts` has 783 lines.

### Architecture

- It is a library, not a Worker. The consumer writes a Durable Object and calls `new Qmd(ctx.storage.sql, { vectorize, embedFn })` (`qmd-cf/README.md:15-48`). The `wrangler.toml` is only for tests: "This library is not a Worker itself" (`qmd-cf/wrangler.toml:1-2`).
- Cloudflare products: DO SQLite with FTS5, and optional Vectorize and Workers AI through an `embedFn` callback (`qmd-cf/CLAUDE.md:7-33`). It does not use D1, R2, Queues, KV, AI Search or Workflows (no reference in `qmd-cf/src/`).
- It has no runtime dependencies (`qmd-cf/package.json:31-48`).

### Data shape

The schema is in `qmd-cf/src/schema.ts:15-146`:

| Table | Content |
| --- | --- |
| `qmd_documents` | `id` (the caller's ID, for example a file path), `title`, `doc_type`, `namespace`, `metadata` (JSON), `content_hash`, timestamps. |
| `qmd_chunks` | `doc_id`, `seq`, `content`, `char_offset`. |
| `qmd_chunks_fts` | FTS5 on `title` and `content` for each chunk, `tokenize='unicode61'` by default. Triggers on `qmd_chunks` keep it in step. |
| `qmd_contexts` | `prefix`, `namespace`, `description`. |
| `qmd_meta` | The schema version (2). |

- The full text is not stored. `get()` rebuilds it from the chunks with `char_offset` (`qmd-cf/src/qmd.ts:505-555`).
- Content change detection uses a 32-bit FNV-1a hash (`qmd-cf/src/hash.ts:6`, `qmd-cf/CLAUDE.md:41`).
- Chunks are 3,200 characters with 480 characters of overlap, cut at scored break points as in qmd (`qmd-cf/src/types.ts:105-110`, `qmd-cf/CLAUDE.md:43`).

### Search pipeline

1. FTS first. The query builder makes `(phrase) OR (NEAR(terms, 10)) OR (term OR term …)`, or a prefix match for one term. It removes the characters `'"(){}[]*^~:` from each term (`qmd-cf/src/fts.ts:13-34`). BM25 weights: title 10, content 1 (`qmd-cf/src/fts.ts:94`).
2. Strong-signal probe. If the top normalized BM25 score is at least 0.85 and leads by at least 0.15, return the FTS results and skip vector search (`qmd-cf/src/qmd.ts:456-477`).
3. Otherwise, embed the query and query Vectorize with `topK = limit × 3` (`qmd-cf/src/vector.ts:113-152`).
4. RRF with k = 60, weight 1 for each list, and the qmd top-rank bonus (+0.05, +0.02) (`qmd-cf/src/rrf.ts:17-115`).
5. No query expansion, no typed sub-queries, no rerank (no such code in `qmd-cf/src/`).

### Vectors

- Vector ID `${docId}_${seq}`. The Vectorize namespace is the first path segment of the document namespace. Metadata: `docId`, `seq`, `docType`, `directory` (`qmd-cf/src/vector.ts:61-71`).
- The `docType` and deep directory filters run after the Vectorize query, on the `limit × 3` matches, not as Vectorize metadata filters (`qmd-cf/src/vector.ts:169-186`).
- A context description goes into the embedded text as `context: … | title: … | text: …` (`qmd-cf/src/vector.ts:8-18`). It is not returned with results (`qmd-cf/src/types.ts:67-82`).
- `index()` deletes the old vectors, rewrites the rows, then embeds and upserts in the same call (`qmd-cf/src/qmd.ts:159-229`).

### MCP, auth and ingestion

- No MCP server, no HTTP routes, no auth, no CLI (no such code in `qmd-cf/src/`; `qmd-cf/README.md` documents only the class API).
- Files get in only when the consumer calls `index({ id, content })` or `indexBatch` (`qmd-cf/README.md:63-76`). There is no folder scan, upload or Git path.

### What it keeps from qmd, and what it drops

| qmd | qmd-cf |
| --- | --- |
| FTS5 BM25, scored-break-point chunker, RRF k = 60 with top-rank bonus, strong-signal probe, path contexts | Kept (`qmd-cf/CLAUDE.md:37-44`) |
| Porter tokenizer | Replaced by `unicode61` without stemming (`qmd-cf/CLAUDE.md:47`) |
| Context text returned with each result | Dropped: context only changes the embedded text |
| LLM query expansion, typed sub-queries, rerank, position blend | Dropped |
| Collections, CLI, MCP tools and resource, docids, line ranges, `multi_get`, status | Dropped (`stats()` remains, `qmd-cf/src/qmd.ts:650`) |

### Defects found in reading *(inference from the code, not run)*

- Vector IDs are unique in the whole Vectorize index, not in each namespace (`docs/vectors.md`, "Vector IDs and metadata"). qmd-cf IDs hold no DO identity, so two DOs that share one index and index the same document ID overwrite each other's vectors.
- Vectorize allows vector IDs of at most 64 bytes ([Vectorize limits](https://developers.cloudflare.com/vectorize/platform/limits/)). A long file path as `docId` makes the upsert fail.
- The post-filter on `limit × 3` matches can return fewer than `limit` hits, or none, when most near vectors have another `docType`.
- `index()` deletes the old vectors before the new rows and vectors exist. A failure between the steps leaves a document with FTS rows and no vectors, with no retry.
- `setContext()` only writes a row (`qmd-cf/src/qmd.ts:708-716`). Documents indexed before the change keep their old embedded text.
- `unicode61` does not segment Japanese (`docs/spikes/fts.md`, "Tokenizer facts"), so Japanese keyword search fails on most terms.

## qmd on Cloudflare: the target

This table takes each qmd capability and says how Kioku gives it on Cloudflare, or what to build. "Built" means it exists in Kioku at the commit above.

| qmd capability | qmd source | Kioku on Cloudflare | Status |
| --- | --- | --- | --- |
| Collections from local folders, with a glob mask (`qmd collection add ~/notes --name notes`) | `README.md:749-790` | A **file vault**: one vault for each collection, with `source: files` in the vault registry. `kioku collection sync <dir> --vault <name> [--glob '**/*.md']` keeps it in step (proposal 1). A vault is the right unit, because tokens, consent and search fan-out already work by vault (`docs/tools.md`, "Rules for all tools"). | Build |
| Include or exclude a collection from default queries | `README.md:782-784` | `vaults: "*"` searches every vault of the connection, and `vault` is one (`docs/tools.md`). Add an `include_by_default` flag to the registry for `"*"` *(inference)*. | Build (S) |
| Update command before `qmd update` (for example `git pull`) | `README.md:786-789` | Not needed on the server. The CLI runs on the folder as it is. For Git, proposal 6 reads the repository on each push. | Not needed |
| Context tree (`qmd context add qmd://notes/meetings "…"`) | `src/store.ts:4581-4620` | Vault description plus path contexts in the vault DO, returned with search results and resources (proposal 4). | Build |
| `qmd update` (scan and index) | `README.md:1416-1424` | `kioku collection sync`. Index jobs on the Queue do the rest (`docs/vectors.md`). | Build |
| `qmd embed` and `embed -f` | `README.md:791-822` | Automatic: the Queue consumer embeds after each commit. `POST /api/reindex` is `embed -f` (`docs/vectors.md`, "Reindex"). | Built |
| `qmd search` (BM25 only) | `README.md:992-993` | `memory_search` with `mode: "keyword"` today; with proposal 2, `searches: [{ type: "lex" }]`. | Built, then change |
| `qmd vsearch` (vectors only) | `README.md:995-996` | `mode: "semantic"` today; with proposal 2, `vec` items only. | Built, then change |
| `qmd query` (hybrid with expansion and rerank) | `README.md:998-1003` | `mode: "auto"` is hybrid without expansion and rerank. Proposal 2 lets the agent send the expansion. Rerank stays out (measured, `docs/eval.md`). | Partly built |
| `get` by path or docid | `README.md:1432-1436` | `memory_read` takes note IDs, paths and `memory://` URLs (`docs/tools.md`, `memory_read`). A ULID and a path do the job of a docid. | Built |
| `get` with a line range (`file.md:120:40`, `fromLine`, `maxLines`) and the `line` field in results | `README.md:1438-1446`, `src/mcp/server.ts:341` | Build: `from_line` and `max_lines` on `memory_read`, and `line` on each search hit (proposal 3). | Build |
| `multi_get` by glob, comma list or docids, with `maxBytes` | `README.md:1448-1458` | `memory_read` takes 1 to 50 IDs. Add a glob form to `memory_read`, with a byte budget (proposal 3). | Build |
| `status` | `README.md:1419-1420`, `src/mcp/server.ts:663` | `whoami` and `GET /api/health` (`docs/tools.md`). Add counts and the index state for each vault to `whoami` and to the instructions (proposal 4). | Partly built |
| `metadata` discovery tool | `src/mcp/server.ts:706` | Not needed: Kioku has a fixed note schema. File vaults keep extra frontmatter in `extra_frontmatter` (`docs/mirror-format.md`). | Not needed |
| MCP resource `qmd://{+path}` with line numbers | `src/mcp/server.ts:280-320` | `memory://{vault}/{+path}` (`docs/tools.md`, "Resources"). | Built |
| HTTP MCP server and a REST `/query` | `README.md:133-163` | `/mcp` with OAuth and PATs (`docs/tools.md`). | Built |
| CLI `--json`, `--files`, `--min-score`, `-n`, `--all` | `README.md:74-87`, `README.md:1005-1040` | `kioku search`, `vsearch`, `query`, `get`, `multi-get`, `status` that call `/mcp` with `KIOKU_TOKEN` (proposal 5). | Build |
| `qmd mcp` (stdio for local clients) | `README.md:89-131` | Not needed: local clients connect to remote `/mcp` (section "Connect local and cloud agents"). | Not needed |
| Local GGUF models | `README.md:596-606` | Workers AI bge-m3 (`packages/worker/src/semantic/embed.ts:3-4`). | Built |

### Items in "Things not to copy" that the new goal changes

The earlier version of this file said not to copy some qmd parts. The goal of full parity changes four of them:

| Item | Before | Now | Why |
| --- | --- | --- | --- |
| A CLI search command | Not needed: agents use `/mcp`, and scripts use REST. | Build it (proposal 5). | Parity asks for qmd's agent CLI. Also, the REST search route needs a dashboard session, not a PAT (`packages/worker/src/api/v1/routes.ts:95-96`), so scripts have no simple search path today. |
| `multi_get` by glob and line ranges | Not needed: notes are small. | Build them as options of `memory_read` (proposal 3), not as new tools. | File vaults hold documents that are longer than a memory note, and agents need part of a file. |
| Collections | Not in scope. | Build file vaults (proposal 1). | This is the main capability of qmd. |
| Context tree | Only a vault description. | Vault description plus path contexts (proposal 4). | A repository of docs has folders with different meaning, as qmd's examples show (`README.md:45-48`). |

The other items stay: no local models, no server-side query expansion, no rerank, no AI Search, no `AND` rule for plain queries, no `metadata` tool, no `Origin` guard instead of auth.

## Connect local and cloud agents

### Cloud agents

ChatGPT, Claude.ai, cloud coding agents and other remote MCP clients run on their own servers. They can reach only a public address (`docs/chatgpt-and-claude.md`, "Check your plan first").

| Client | How it connects today | Source |
| --- | --- | --- |
| Claude.ai and the Claude apps | Custom connector, remote MCP, OAuth with GitHub sign-in | `docs/chatgpt-and-claude.md`, "Connect Claude" |
| ChatGPT on the web | Custom MCP server with OAuth. On Pro, read tools only. | `docs/chatgpt-and-claude.md`, "Check your plan first", "Connect ChatGPT" |
| Scripts and headless agents | PAT as a bearer token on `/mcp`; `/api/context` for a session-start text | `docs/tokens.md` |
| Cloud coding agents (for example Claude Code on the web, Cursor cloud agents, Codex cloud tasks) | No browser at run time, so OAuth sign-in cannot happen there *(inference)*. Use a PAT in a secret of the cloud agent, and an MCP entry with `Authorization: Bearer ${KIOKU_TOKEN}`, as `docs/tokens.md` shows for Claude Code. This file did not check how each cloud product passes secrets to MCP headers. | `docs/tokens.md`, "Use the token in Claude Code" |

- Transport: Streamable HTTP, MCP SDK v2, stateless (`docs/tools.md`).
- What to build for cloud agents: nothing new to connect. They gain from proposals 1 to 4, because a file vault that a laptop syncs is readable from ChatGPT at once. Proposal 6 lets the docs of a GitHub repository reach cloud agents with no laptop.

### Local agents

Claude Code, Pi, Codex, Cursor and OpenCode run on the owner's computer.

**Option A: remote MCP (recommended, built).** Each of these clients can use a remote Streamable HTTP server with OAuth or a static bearer header:

| Client | Remote HTTP | OAuth | Bearer header | Source |
| --- | --- | --- | --- | --- |
| Claude Code | Yes | Yes | Yes | [Claude Code MCP](https://code.claude.com/docs/en/mcp), "Option 1: Add a remote HTTP server"; `docs/tokens.md` |
| Codex and the ChatGPT desktop app | Yes | Yes, with CIMD and DCR | Yes | [Codex MCP](https://developers.openai.com/codex/mcp) |
| Cursor | Yes | Yes | Yes (`headers` in `mcp.json`) | [Cursor MCP](https://cursor.com/docs/context/mcp) |
| OpenCode | Yes | Yes, the default for remote servers | Not checked | [OpenCode MCP servers](https://opencode.ai/docs/mcp-servers/) |
| Pi | Yes | Yes, with CIMD | Yes (`KIOKU_TOKEN`) | `docs/integrations.md`, "Pi" |

Kioku ships plugins for Claude Code, Pi, ChatGPT desktop and Codex (`integrations/claude/`, `integrations/pi/`, `packages/cli/src/plugin.ts`). Cursor and OpenCode need only the URL. Add a short section for them to `docs/integrations.md` *(inference: no code change)*.

**Option B: a local stdio bridge (`kioku mcp`).** A local process that speaks stdio to the agent and HTTP to `/mcp`. Every client in the table already does remote HTTP, so a bridge adds a process and gives no capability *(inference)*. A bridge also cannot work offline, because the data is on Cloudflare. Do not build it.

**Option C: CLI commands that agents call (qmd style).** `kioku search|vsearch|query|get|multi-get|status` with `--json` and `--files`. qmd says that its CLI "works perfectly fine when you just tell your agent to use it on the command line" (`README.md:91`). A CLI costs no MCP context in a session, and works in any agent that can run a shell. Build it as proposal 5. It calls `/mcp` with JSON-RPC and the PAT in `KIOKU_TOKEN`, as `kioku import` and `kioku export` read their token (`docs/cli.md`). No new dependency: `fetch` and zod.

**Offline.** Kioku has no offline mode: every path needs the Worker. The cheapest offline path is to run qmd itself on an export: `kioku export` writes `notes/<vault>/<path>.md` files (`docs/cli.md`, "kioku export"), and qmd indexes `**/*.md` by default (`src/store.ts:105`). This needs no code in Kioku *(inference, not tried)*. Phase 5 documents it.

### Local Markdown folders as collections

| Option | Cloudflare primitive | Data shape | Effort | What exists |
| --- | --- | --- | --- | --- |
| **CLI sync into a file vault** (recommended) | Worker route + vault DO + the index Queue | `file_sync(path PRIMARY KEY, sha256, note_id, size)` in the vault DO, as qmd's `file_sync_state` (`src/store.ts:1470-1480`) | M | `kioku import` reads folders and zips, skips dot folders and symlinks, and sends batches of 50 files and 8 MiB (`docs/cli.md`, "kioku import"). But import never rewrites a note, so a second run does not update a changed file (`docs/cli.md`). |
| **Git sync, as today** | GitHub App webhook + `GitSync` DO | Sync state of each file (`CONTEXT.md`, "Sync state") | Built | Two-way sync for an Obsidian vault (`docs/sync.md`). Kioku writes frontmatter and commits back to the repository. That is wrong for a code repository's `docs/` folder *(inference)*. |
| **One-way Git collection** | The same webhook and `GitSync` DO, import only | The same sync state, with no write-back | M | Proposal 6. It reuses the push import of `docs/sync.md` and turns off the Kioku-to-Git commits. |
| **R2 upload with event notifications** | R2 bucket + an event notification rule to a Queue ([R2 event notifications](https://developers.cloudflare.com/r2/buckets/event-notifications/)) | `sources/<vault>/<path>.md` objects | M | The `MIRROR` bucket and the Queue exist (`packages/worker/cloudflare.config.ts:84-85`). But the CLI would need R2 credentials or a Worker upload route, and the owner must create the notification rule. It adds a second copy of each file and gives nothing over a direct route *(inference)*. Do not build it. |

### Agent-to-agent sharing

- A local agent writes a note, and a cloud agent reads it from the same vault. Keyword search sees it at once, and vector search a few seconds later (`docs/tools.md`, `memory_search`).
- Each change records the client ID, the client name and the PAT ID, so the reader can see which agent wrote a note (`docs/tools.md`, "Actor"; the `source` in the provenance).
- Each PAT and each OAuth grant is bound to scopes and vaults (`docs/tokens.md`, "Create a token"; `docs/chatgpt-and-claude.md`, "Allow saving"). Recommended pattern *(inference)*:
  - Each agent or machine gets its own token or grant, with `memory:write` only where it must save.
  - File vaults are read-only for agents (proposal 1), so an agent cannot change a synced document and lose the change at the next sync.
  - A shared vault such as `work` holds the notes that agents hand to each other. A private vault stays out of the cloud agents' grants.
- What to build: nothing for basic sharing. The read-only rule for file vaults is part of proposal 1.

## qmd-cf compared with Kioku

Kioku is ahead on each part that the goal needs. qmd-cf is a search component. Kioku is the product around a better component.

| Part | qmd-cf | Kioku |
| --- | --- | --- |
| MCP server, OAuth, PATs, scopes, consent | None | Built (`docs/tools.md`, `docs/tokens.md`) |
| Keyword search for Japanese | `unicode61` only | Porter and trigram tables plus a short-term title list (`packages/worker/drizzle/0001_fts.sql`, `packages/worker/src/search/search.ts:73-86`) |
| Vector indexing | Inline in `index()`, delete first, no retry | Queue consumer with idempotent jobs, retries and stale-version checks (`docs/vectors.md`, "What the consumer does for one job") |
| Vector IDs | `${docId}_${seq}`, no DO identity | `<vault>:<note id>:<idx>` (`docs/vectors.md`) |
| Filters on vector hits | Post-filter on `topK × 3` | Vectorize metadata filters, then a full check in the DO (`docs/tools.md`, `memory_search`) |
| Ranking tuned by an eval | No eval | 102-query eval with held-out gates (`docs/eval.md`) |
| Versions, audit, secrets, sync, export | None | Built |
| Chunk FTS and chunk offsets | Yes (`qmd-cf/src/schema.ts:49-69`) | Note-level FTS; chunks have no offset (`packages/worker/drizzle/0000_init.sql:12-20`) |

Adopt these ideas, not the code:

1. **A character offset for each chunk.** Add `pos` to `chunks`. It gives the `line` field and line ranges of proposal 3 *(inference: qmd uses `pos` for the same reason, `src/store.ts:1426-1437`)*.
2. **Chunk-level FTS for file vaults** (optional). With FTS rows for each chunk, a keyword hit names its best chunk, so the snippet and the `line` come from the right part of a long file. Kioku notes are short, so test it only for file vaults, in the eval *(inference)*.

Do not adopt the code. It uses Bun and Biome, a mock SQLite and a Vectorize design with the defects above. Its parts that work (chunker, RRF, strong signal) are already in qmd or in Kioku. The strong-signal probe saves a vector call, but Kioku's eval shows hybrid above keyword even on the `exact` kind (MRR 1.000 against 0.960, `docs/eval.md`, "Results"), so a skip can lose rank *(inference)*.

## Gap table

Effort: S (a day or less), M (some days), L (a week or more). Value is the value for the goal of qmd parity with local and cloud agents *(inference)*.

| qmd feature | Kioku today | Cloudflare equivalent | Effort | Value |
| --- | --- | --- | --- | --- |
| Collections from local folders | None; `kioku import` creates only | File vault (vault DO + Worker route + Queue) and `kioku collection sync` | M | High |
| Typed sub-queries (`lex`, `vec`, `hyde`) | One `query` and a `mode` enum | None needed; bge-m3 takes a list of texts ([bge-m3](https://developers.cloudflare.com/workers-ai/models/bge-m3/)) | M | High |
| Line ranges, `line` field, glob reads | Whole notes, 1 to 50 IDs | `chunks.pos` in the vault DO | S to M | High for file vaults |
| Context tree, status, dynamic instructions | Fixed instructions, no descriptions | `VaultRegistry` DO and vault DO tables | S to M | Medium to high |
| Agent CLI with `--json`, `--files` | None | `/mcp` with a PAT | M | Medium to high |
| Docs from GitHub with no laptop | Two-way Git sync only | `GitSync` DO, import-only mode | M | Medium |
| Vectors in the same store as the text | Vectorize | DO SQLite BLOB and an exact scan ([SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)) | L | Medium (subtraction) |
| Score trace (`explain`) | Only in `tune.test.ts` | None needed | S | Low to medium |
| Lex syntax: `"phrase"`, `-term`, prefix | All terms quoted and `OR` | FTS5 | S | Low to medium |
| Local stdio MCP | Not needed | None | none | None |
| LLM query expansion | None | Workers AI text models ([pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)) | M | Low |
| Rerank | Tested, no gain | `@cf/baai/bge-reranker-base` ([model](https://developers.cloudflare.com/workers-ai/models/bge-reranker-base/)) | M | Low (measured) |
| Managed hybrid search | Own pipeline | AI Search ([search modes](https://developers.cloudflare.com/ai-search/concepts/search-modes/)) | L | Negative |

## Proposals, ranked

The ranking is by value for the goal. The phased plan after the proposals gives the build order.

### 1. File vaults and `kioku collection sync`

**Change.** A vault gets a `source` of `memory` (today) or `files`. A file vault holds a mirror of one folder:

- `kioku collection add <dir> --name <vault> [--glob '**/*.md'] [--description …]` creates the vault through the registry and does the first sync. `kioku collection sync [<dir>] --vault <name>` repeats it. A small local file `.kioku-collection.json` in the folder keeps the vault name and the glob, so `kioku collection sync` with no arguments works in that folder *(inference)*.
- The CLI walks the folder with the glob, skips dot folders and symbolic links as `kioku import` does (`docs/cli.md`), and sends the SHA-256 of each file.
- The Worker compares the list with the `file_sync` table and answers with the paths it needs. The CLI uploads only those files, in batches of 50 files and 8 MiB, as `kioku import` does. A path that is gone from the list archives its note.
- Each file becomes a note: the path is the file path without `.md`, the title is the frontmatter `title` or the first heading or the file name, as in the Obsidian import path (`docs/cli.md`, "kioku import") and qmd's `extractTitle` (`src/store.ts:3988`). The type is `note` unless the frontmatter says otherwise.
- Secret scanning stays on (`docs/secret-scanning.md`). A refused file is reported and not indexed. Duplicate checks are off in file vaults, because a file is not a memory claim *(inference)*.
- Agents can read and search a file vault. `memory_write`, `memory_edit` and `memory_forget` refuse it with a tool error that names the folder as the source *(inference: this keeps one owner for each file)*.
- The note body limit is 64 KB (`packages/worker/src/vault/model.ts:18`). Repository docs can be larger: qmd's own `README.md` has 1,794 lines. Raise the limit for file vaults only, for example to 512 KB. A DO row can be 8 MB ([DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/)). The chunker already handles long bodies (`docs/vectors.md`, "Chunks").

**Cloudflare primitive.** The Worker (one PAT route with `memory:write` on the vault), the vault DO (rows) and the existing index Queue (chunks, vectors, mirror). No new binding.

**Data shape.**

```sql
-- vault registry
ALTER TABLE vaults ADD COLUMN source TEXT NOT NULL DEFAULT 'memory'; -- 'memory' | 'files'
-- vault DO, file vaults only
CREATE TABLE file_sync (
  path TEXT PRIMARY KEY,   -- relative path with .md
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL,
  note_id TEXT NOT NULL
);
```

```ts
const syncPlanInput = z.strictObject({
  files: z.array(z.strictObject({
    path: z.string(),
    sha256: z.string().length(64),
    size: z.number().int()
  })).max(50_000),
})
const syncPlanOutput = z.object({
  upload: z.array(z.string()),
  archive: z.array(z.string()),
  unchanged: z.number()
})
```

**Cost.** One index job for each changed file, as for a note write today. Workers AI embeds only changed chunks (`docs/vectors.md`, step 4). A docs folder of 500 files at 2,000 tokens each is 1M tokens, about $0.012 with bge-m3 at $0.0118 per M tokens ([bge-m3](https://developers.cloudflare.com/workers-ai/models/bge-m3/)) *(inference from the price)*. Vectorize stored dimensions grow with chunks: 10M are included on Workers Paid, about 9,700 vectors at 1,024 dimensions (`docs/spikes/vectorize.md`, "What the table shows"). Several large file vaults can pass this, at $0.05 for each 100M more ([Vectorize pricing](https://developers.cloudflare.com/vectorize/platform/pricing/)).

**Risk.** A repository folder can hold secrets that the scan refuses, which leaves holes in the vault. The plan request for a large folder can be big: 50,000 entries are about 5 MB of JSON *(inference)*. A new note type `document` would be cleaner than `note`, but it changes the domain language (`CONTEXT.md`, "Note type"), so it is an open question.

**Delete or simplify.** Nothing is deleted. `kioku import` stays for one-time imports of memory notes. Its folder walker becomes shared code with `collection sync`.

### 2. Typed sub-queries in `memory_search`

**Change.** Add an optional `searches` argument: 1 to 10 items of `{ type: 'lex' | 'vec' | 'hyde', query }`. `query` and `searches` are mutually exclusive. A plain `query` works as today. Remove `mode`: `searches` with only `lex` items is keyword search, and only `vec` or `hyde` items is semantic search. Teach the syntax in the tool description and in the instructions, as qmd does (`src/mcp/server.ts:189-199`, `src/mcp/server.ts:339-399`). Tell the agent to write one `hyde` in the language of the notes it expects, and one in the language of the question *(inference: this targets the `cross_lingual` kind in `docs/eval.md`)*.

**Cloudflare primitive.** Workers AI bge-m3 embeds all `vec` and `hyde` texts in one call. The input is a list of strings ([bge-m3](https://developers.cloudflare.com/workers-ai/models/bge-m3/)). One vector query for each text, in parallel. No new binding.

**Data shape.**

```ts
const subSearch = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('lex'),
    query: searchQuerySchema
  }),
  z.object({
    type: z.literal('vec'),
    query: searchQuerySchema
  }),
  z.object({
    type: z.literal('hyde'),
    query: z.string().min(1).max(2000)
  }),
])
// memory_search input: { query } | { searches: subSearch[] (1..10) }, plus vault, vaults, filters, limit
// vault DO search input: { lex: string[], vector: VectorHit[][], filters, limit }
```

Each `lex` item gives the three keyword lists of today. Each `vec` or `hyde` item gives one vector list. RRF fuses all lists with the weights in `RANKING`. Put the order rule in code, not in prose: weight by the item position in `searches`, not by the list order. qmd has a gap here (see "CLI and MCP surface").

**Cost.** bge-m3 costs $0.0118 per M input tokens ([bge-m3](https://developers.cloudflare.com/workers-ai/models/bge-m3/)). A `hyde` of 100 words is about 150 tokens, so the AI cost stays near zero *(inference)*. Vectorize bills each query as 1,024 queried dimensions in addition to the stored dimensions ([Vectorize pricing](https://developers.cloudflare.com/vectorize/platform/pricing/)). Three vector items cost three queries instead of one. At 200 searches a day that is about 18,000 queries a month, or about 18.4M queried dimensions plus the stored count, inside the 50M of Workers Paid *(inference from the pricing formula)*. Latency: one AI call and parallel vector queries, so close to one search of today *(inference, measure it)*.

**Risk.** Agents can write poor sub-queries. The tool description gets longer, and that costs context in every session (`docs/tools.md`). The eval cannot test agent behavior. It can only test fixed sub-queries that a person writes into `queries.ts`. A change to the MCP input is a breaking change for agents that send `mode` *(inference)*.

**Eval gate.** Add a fixed `searches` list to each query in `packages/worker/test/eval/queries.ts`, embed the new texts with `pnpm eval`, and add a `typed` column. Ship only if typed search is at or above hybrid on held-out R@5 and MRR, and on the `exact` and `short_ja` kinds. This uses the existing gate rules (`docs/eval.md`, "Tune the ranking").

**Delete or simplify.** The `mode` argument and its enum (`packages/worker/src/vault/inputs.ts:33`, `packages/worker/src/mcp/tools.ts:194`). The `?mode=` parameter of the REST search route (`packages/worker/src/api/v1/routes.ts:157-158`). Keep the notice, because a vector failure still falls back to keyword search.


### 3. Line ranges, a `line` field and glob reads

**Change.**

- `memory_read` gets `from_line` (1-based) and `max_lines`, applied to each note it returns. qmd has the same pair (`README.md:203-206`).
- Each `memory_search` hit gets `line`: the 1-based line of the best match in the body. qmd's description tells the agent to read `line − 20` to `line + 60` next (`src/mcp/server.ts:341`).
- `memory_read` accepts a glob in `ids`, for example `memory://docs/api/*`, with `max_bytes` (default 10 KB, as qmd's `multi_get`, `README.md:208`). The result lists the notes that did not fit in `omitted`. No new tool: the 7-tool limit stays (`docs/tools.md`).

**Cloudflare primitive.** The vault DO. For a vector-only hit, the chunk gives the line, so add `pos` (the character offset of the chunk in the body) to `chunks`. For a keyword hit, the snippet code already finds the first matching line (`packages/worker/src/search/snippet.ts:19-37`).

**Data shape.** `ALTER TABLE chunks ADD COLUMN pos INTEGER NOT NULL DEFAULT 0`. `chunkBody` returns `{ idx, text, pos }`.

**Cost and risk.** Low cost. A reindex fills `pos` for old notes (`POST /api/reindex`, `docs/vectors.md`). Line numbers change when a note changes, so a `line` is valid only for the `version` in the same result *(inference)*.

**Delete or simplify.** Nothing.

### 4. Context tree, status and dynamic instructions

**Change.**

- Each vault gets a `description` (at most 200 characters) in the registry.
- Each vault DO gets path contexts: a text for a path prefix, as `qmd context add` (`src/store.ts:4581-4620`). A search hit and a resource read return the joined texts that match its path, from the most general to the most specific, as qmd does. In `memory_search`, return each distinct context text once in a `contexts` map, and give each hit only a key, to save context *(inference)*.
- The owner sets contexts in the dashboard and with `kioku context add memory://<vault>/<prefix> "<text>"` (with `memory:admin`). Agents cannot set them, because a context changes how every later agent reads the vault *(inference)*.
- The server instructions are built for each request from the vaults of the connection: name, source (`memory` or `files`), description, note count, the number of notes that wait for vectors and, for a file vault, the last sync time. qmd builds its instructions the same way (`src/mcp/server.ts:158-216`). Kioku builds one `McpServer` for each request already (`packages/worker/src/mcp/server.ts:22`), so it needs no cache.
- `whoami` returns the same counts. That is qmd's `status` without a new tool.

**Cloudflare primitive.** `VaultRegistry` DO (one column) and the vault DO (one table, counts).

**Data shape.**

```sql
ALTER TABLE vaults ADD COLUMN description TEXT NOT NULL DEFAULT '';
CREATE TABLE path_contexts (prefix TEXT PRIMARY KEY, text TEXT NOT NULL); -- in the vault DO
```

**Cost and risk.** One registry read and one count query for each vault on `initialize`. The instructions grow with the number of vaults. Keep each line short, as qmd names collections only and points to `status` for details (`src/mcp/server.ts:169-176`).

**Delete or simplify.** The fixed string in `packages/worker/src/mcp/instructions.ts` becomes the static part of the builder.

### 5. Agent CLI: `kioku search`, `vsearch`, `query`, `get`, `multi-get`, `status`

**Change.** New CLI commands that call `/mcp` with JSON-RPC and the PAT in `KIOKU_TOKEN`, as `docs/tokens.md` shows with curl:

| Command | Calls | qmd equivalent |
| --- | --- | --- |
| `kioku search <q>` | `memory_search` with one `lex` item | `qmd search` |
| `kioku vsearch <q>` | `memory_search` with one `vec` item | `qmd vsearch` |
| `kioku query <q>` or `kioku query --lex … --vec … --hyde …` | `memory_search` with `query` or `searches` | `qmd query` |
| `kioku get <ref>[:from[:count]]` (ref: ID, path or URL) | `memory_read` with `from_line`, `max_lines` | `qmd get` |
| `kioku multi-get <glob>` | `memory_read` with a glob | `qmd multi-get` |
| `kioku status` | `whoami` | `qmd status` |

Common flags: `--vault`, `--vaults`, `-n`, `--min-score`, `--format json` (the `structuredContent`), `--format files` (one `memory://` URL, score and title for each line), `--origin` or `KIOKU_ORIGIN`. qmd has the same output modes. Its current flag is `--format json|files|…`, and `--json` and `--files` are legacy aliases (`README.md:74-87`, `README.md:1026-1028`). Kioku can start with `--format` and skip the aliases.

**Cloudflare primitive.** None new. `/mcp` already accepts PATs (`docs/tokens.md`).

**Data shape.** The CLI reuses the tool output schemas. To avoid a second copy, export the zod schemas of the tool outputs from one shared module that both packages import *(inference: today they are inside `packages/worker/src/mcp/tools.ts`)*.

**Cost and risk.** The CLI depends on the MCP wire format. A JSON-RPC call over `fetch` needs no MCP client library *(inference)*. An agent that calls the CLI does not see the server instructions, so the skill must teach the commands (`integrations/claude/skills/kioku-memory/SKILL.md`).

**Delete or simplify.** Nothing. The origin and token code of `kioku export` and `kioku import` becomes shared (`packages/cli/src/origin.ts`, `packages/cli/src/session.ts`).

### 6. One-way Git collections

**Change.** A file vault can take its files from a GitHub repository and branch, with an optional folder (for example `docs/`), instead of from the CLI. Kioku imports each push and never commits back.

**Cloudflare primitive.** The `GitSync` DO and the GitHub App webhook of `docs/sync.md`. The push import, the nightly catch-up and the retry rules stay. Turn off the Kioku-to-Git commit step for vaults with `source: files`.

**Data shape.** `GITHUB_SYNC_REPOS` today maps a vault to `<owner>/<name>@<branch>` (`docs/sync.md`, step 4). Add a direction and a folder: `{ repo, branch, folder?, mode: 'two-way' | 'import' }` *(inference)*.

**Cost and risk.** The App needs only read access for import-only repositories, but the App of today has `contents: write` on every repository it is installed on (`docs/sync.md`). The owner chooses which repositories to install it on. A private code repository with docs is then readable by every agent that has the vault.

**Delete or simplify.** Nothing. This reuses the sync engine.

### 7. Vectors in the vault Durable Object; delete Vectorize

**Change.** Store each chunk vector in the `chunks` table of the vault DO. The Queue consumer still embeds the chunks, and `applyChunks` writes the vectors with the chunk rows (`packages/worker/src/vault.ts:887-888`). At search time, the Worker embeds the query and sends the query vector to the DO. The DO scores every chunk of the eligible notes by cosine similarity in one SQL-filtered pass, keeps the best chunk of each note, and fuses as today. The DO can keep a `Float32Array` of all vectors in memory and load it once when it wakes *(inference)*.

**Why.** qmd keeps text, FTS and vectors in one SQLite file, so one transaction sees one state (`README.md:1533-1549`, `src/store.ts:5627-5690`). Kioku has two stores and pays for it in code:

- Filters run twice. Vectorize gets `type`, `status` and the first 64 bytes of the folder. The DO checks the full path, `tags`, `since` and `status` again, "because vector metadata can be a few seconds old" (`docs/tools.md`, `memory_search`; `packages/worker/src/search/semantic.ts:30-60`).
- Vectorize keeps only the first 64 bytes of a string metadata value, and has at most 10 metadata indexes ([Vectorize limits](https://developers.cloudflare.com/vectorize/platform/limits/)).
- The consumer reuses stored values through `getByIds`, because "Vectorize `upsert` replaces the full vector, so the values are necessary to change the metadata" (`docs/vectors.md`, step 3).
- The tests use a fake that ranks by exact cosine over all vectors, not the approximate search of production (`docs/eval.md`, "Limits of the set"). With an exact scan in the DO, the tests run the production code.
- Semantic dedup misses a duplicate written in the few seconds before Vectorize shows it (`docs/tools.md`, `memory_write`). With vectors in the DO, the window becomes the Queue delay only *(inference)*.

**Cloudflare primitive.** DO SQLite: a `vector BLOB` column. DO SQLite supports FTS5, JSON and math functions, not sqlite-vec ([SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)), so the scan runs in JavaScript. A row can be 8 MB, and a DO can store 10 GB ([DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/)).

**Data shape.**

```sql
ALTER TABLE chunks ADD COLUMN vector BLOB; -- 1,024 float32 values, little-endian, 4,096 bytes
-- vector_id is no longer needed
```

**Cost and limits.**

- Memory: 5,000 chunks × 1,024 × 4 bytes = 20 MB. A Worker or DO isolate has 128 MB ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/)). At about 20,000 chunks the array is 80 MB, which is too close to the limit *(inference)*. The design estimate for Free is "about 4,900 chunks" (`docs/spikes/vectorize.md`, "What the table shows").
- CPU: 5,000 × 1,024 = 5.1M multiply-adds for each query vector. That is a few milliseconds *(guess, measure it)*. Workers Free allows 10 ms of CPU for each request, and Workers Paid allows 30 seconds by default ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/)). The README already recommends Workers Paid (`README.md`, "Get started").
- Rows read: a scan from SQL reads one row for each chunk. Workers Paid includes 25 billion rows read a month, and Free allows 5 million a day ([DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)). 5,000 rows for each search × 200 searches a day = 1M rows a day *(inference)*. An in-memory array reads the rows only when the DO wakes.
- Storage: 4 KB for each chunk, so 20 MB for 5,000 chunks. Workers Paid includes 5 GB-month of SQL storage ([DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)).
- Vectorize cost that goes away: $0 on Workers Paid for these sizes (`docs/spikes/vectorize.md`, "Cost model"). The gain is simplicity, not money.

**Risk.** It changes the design, which names Vectorize. It does not scale past some tens of thousands of chunks in one vault *(inference)*. The first search after the DO wakes pays the load time *(inference, measure it)*. Measure CPU and wake latency on a deployed vault with the `verify-kioku` skill before the switch.

**Delete or simplify.** The `VECTORIZE` binding (`packages/worker/cloudflare.config.ts:87`). Vector IDs and `prefixRange` (`packages/worker/src/semantic/vectors.ts`). `vectorFilter`, `indexedPrefix` and the 64-byte rule (`packages/worker/src/search/semantic.ts:30-60`). The `getByIds` reuse, the delete-by-ID path and the `stale` rewrite in the consumer (`packages/worker/src/indexer/vectors.ts`, `docs/vectors.md`). The fake Vectorize in `packages/worker/test/fakes/semantic.mjs`. `packages/vectorize-probe/` and the cost part of `docs/spikes/vectorize.md`. The `Vectorize Write` permission of the build token (`docs/cli.md`, step 7). The `/api/reindex` route stays, because a model change still needs new embeddings.

### 8. Score trace for the dashboard and REST

**Change.** Add `explain=true` to `GET /api/v1/vaults/:vault/search`. Return, for each hit, the rank and the RRF contribution of each list, the exact-match flag and the boost factor, as qmd's `buildRrfTrace` does (`src/store.ts:6096`). Show it in the dashboard search. Do not add it to MCP, because it costs context.

**Cloudflare primitive.** None.

**Data shape.** `explain: { lists: [{ name: 'porter' | 'trigram' | 'title_like' | 'vector', rank, contribution }], exact, boost }`.

**Cost and risk.** Low. It lets the owner see why a real query failed, and so add better real queries to the eval (`docs/eval.md`, "Add real questions") *(inference)*.

**Delete or simplify.** Nothing.

### 9. Phrase, negation and prefix syntax in `lex` items

**Change.** Only for `lex` items of proposal 2: `"exact phrase"`, `-term` and `-"phrase"` become FTS5 phrase and `NOT`. A trailing `*` is a prefix match. Plain queries keep the `OR` and stopword rules that the eval tuned (`docs/eval.md`, "Stopwords"). qmd parses these tokens and builds the FTS5 expression from the parts, so the user text never reaches FTS5 as syntax (`src/store.ts:5184-5268`). Kioku must do the same: build each term with `quoteFtsString` (`packages/worker/src/search/query.ts:96-98`).

**Cloudflare primitive.** FTS5 in DO SQLite.

**Cost and risk.** Low cost. The trigram table needs 3 or more code points for each term, so a short negated Japanese term does nothing (`docs/spikes/fts.md`, "Tokenizer facts") *(inference)*. Ship it only if a typed eval query needs it.

**Delete or simplify.** Nothing.

### 10. Test the removal of the title `LIKE` list

**Change.** qmd has no `LIKE` list. Kioku added it for terms shorter than 3 code points, and the vector list now covers most of `short_ja` (vector R@5 0.833 against keyword R@5 0.292, `docs/eval.md`, "Results"). Run `pnpm eval:tune` with the list weight at 0. Remove the list only if held-out `short_ja` and `exact` do not drop.

**Cloudflare primitive.** None.

**Cost and risk.** The `LIKE` scan reads every title (`docs/spikes/fts.md`, "What the short-query fallback misses"). It is also the only keyword path for a two-character query, and that path still works when Workers AI fails *(inference)*. Keep it if the eval shows any loss.

**Delete or simplify.** `titleLikeIds` and its branch in `rankedLists` (`packages/worker/src/search/search.ts:57-86`), if the eval allows it.


## Phased plan

Each phase ends with a product that works end to end and passes `pnpm check` and the eval gate (`docs/eval.md`). Prove each phase on a real, isolated instance with the `verify-kioku` skill (`AGENTS.md`).

| Phase | Proposals | End-to-end check | Effort |
| --- | --- | --- | --- |
| 1. Read surface and agent CLI on today's notes | 2 (typed sub-queries), 3 (line ranges, glob reads), 4 (contexts, status, dynamic instructions), 5 (CLI) | A local agent runs `kioku query --lex … --vec … --format json` and `kioku get <url>:<line>:40`. ChatGPT calls `memory_search` with `searches` and gets `line` and `contexts`. The typed eval column is at or above hybrid. | M to L |
| 2. File vaults from local folders | 1 | `kioku collection add ./docs --name kioku-docs`, edit one file, `kioku collection sync`, then Claude.ai finds the edit with `memory_search` and reads lines with `memory_read`. A `memory_write` to the vault fails with a clear error. | M |
| 3. File vaults from GitHub, no laptop | 6 | A push to `docs/` of a repository reaches a cloud agent's search with no CLI run. | M |
| 4. Vectors in the vault DO | 7 | The eval passes with the in-DO scan in place of the fake Vectorize. A deployed vault measures search CPU and wake latency. Then remove `VECTORIZE`. | L |
| 5. Offline and polish | 8, 9, 10; docs for Cursor, OpenCode and offline use | `kioku export` plus `qmd collection add` gives offline search on a laptop. | S to M |

Why this order *(inference)*:

- Phase 1 changes only the read path on data that exists, so each change has the eval as its gate.
- Phase 2 needs `pos` and line ranges from phase 1, because file vaults hold long documents.
- Phase 4 comes after phase 2, because file vaults show the real chunk counts for each vault. If a file vault passes about 20,000 chunks, the in-DO scan is near the 128 MB memory limit (proposal 7), and the decision can change.

## Things not to copy from qmd, and why

- **Local GGUF models, node-llama-cpp, VRAM and GPU settings, the daemon and the PID file.** qmd runs on one device (`README.md:585-606`, `README.md:133-160`). Kioku runs on Workers AI.
- **A local stdio MCP server or bridge.** All local clients checked here connect to remote HTTP MCP (section "Connect local and cloud agents"). A bridge cannot work offline either.
- **Server-side query expansion with an LLM.** The caller of Kioku is always an LLM, so it can write the sub-queries (proposal 2). qmd itself lets callers skip expansion with typed queries (`README.md:1727-1728`). AI Search says that its own query rewriting "adds an extra LLM call to the query pipeline, which may increase latency" ([query rewriting](https://developers.cloudflare.com/ai-search/configuration/retrieval/query-rewriting/)).
- **Rerank and the position-aware blend.** Kioku measured `@cf/baai/bge-reranker-base`: no held-out gain, a loss on cross-lingual queries at the tuned weight, and about 360 ms more for each search (`docs/eval.md`, "Rerank experiment (M4)"). It is still the only reranker in the AI Search model list ([supported models](https://developers.cloudflare.com/ai-search/configuration/models/supported-models/)). Repeat the M4 steps when a multilingual reranker comes. File vaults with long English documents can change this result, so run the M4 steps again after phase 2 *(inference)*.
- **The strong-signal BM25 probe.** It skips the vector call when BM25 has a clear winner (`src/store.ts:491-492`, `qmd-cf/src/qmd.ts:456-477`). Kioku's hybrid beats keyword-only even on `exact` queries (`docs/eval.md`, "Results"), so a skip can lose rank *(inference)*.
- **embeddinggemma-300m.** The Workers AI model page marks it as deprecated on 11/20/2026 ([embeddinggemma-300m](https://developers.cloudflare.com/workers-ai/models/embeddinggemma-300m/)). `@cf/qwen/qwen3-embedding-0.6b` (8,192-token context, $0.0118 per M input tokens) is an option to test against bge-m3 in the eval ([qwen3-embedding-0.6b](https://developers.cloudflare.com/workers-ai/models/qwen3-embedding-0.6b/)). Two Cloudflare pages disagree on the bge-m3 input size: 60,000 tokens ([bge-m3](https://developers.cloudflare.com/workers-ai/models/bge-m3/)) against 512 ([AI Search supported models](https://developers.cloudflare.com/ai-search/configuration/models/supported-models/)). Kioku chunks of 800 estimated tokens are above 512. Check this before file vaults with long chunks.
- **AI Search as the whole pipeline.** It does hybrid search with RRF ([hybrid search](https://developers.cloudflare.com/ai-search/configuration/indexing/hybrid-search/)), but:
  - It has one keyword tokenizer for each instance, `porter` or `trigram` ([keyword search](https://developers.cloudflare.com/ai-search/configuration/indexing/keyword-search/)). Kioku needs both (`docs/spikes/fts.md`).
  - It allows 5 custom metadata fields for each instance and 64 bytes of filterable data for each string ([limits and pricing](https://developers.cloudflare.com/ai-search/platform/limits-pricing/)).
  - Billing starts on December 1, 2026: 1,000 semantic queries a month are included, then $0.75 for each 1,000 ([limits and pricing](https://developers.cloudflare.com/ai-search/platform/limits-pricing/)).
  - The vault DO stays the source of truth for versions and audit, so Kioku would keep two stores and add a sync delay *(inference)*.
- **qmd's `AND` term rule for plain queries.** qmd joins terms with `AND` (`src/store.ts:5261`). Kioku's eval tuned `OR` with stopword removal (`docs/eval.md`, "Stopwords"). Allow `AND` only in a `lex` item (proposal 9).
- **6-character docids.** A ULID, a path and a `memory://` URL already name a note (`docs/tools.md`, "URLs").
- **The `metadata` discovery tool.** Kioku has a fixed schema. Each new tool costs context (`docs/tools.md`).
- **The `Origin` and `Host` guard instead of auth.** qmd needs it because its server has no auth (`README.md:165-189`). Kioku has OAuth, PATs and the allowlist (`CONTEXT.md`).
- **R2 upload with event notifications for collections.** It adds a second copy of each file and a resource that the owner must create, and gives nothing over a direct route (section "Local Markdown folders as collections").
- **Workflows and KV caches for search.** The Queue already does the index work with retries (`packages/worker/cloudflare.config.ts:29`, `docs/mirror-format.md`, "Write rules"). An LLM cache is not needed without an LLM step *(inference)*.

## Open questions for the owner

1. **File vaults.** Do you approve a vault `source` (`memory` or `files`) and read-only file vaults? Is a vault the right unit for a collection, or do you want collections as folders inside one vault?
2. **Note type for files.** Use `note` for synced files, or add a `document` type to `CONTEXT.md`?
3. **Body limit.** May file vaults have a larger body limit than 64 KB, for example 512 KB?
4. **Breaking change.** May `memory_search` drop `mode` and add `searches`? The dashboard uses `mode` too (`packages/worker/src/api/v1/routes.ts:158`).
5. **Git collections.** Is it acceptable that the one GitHub App has `contents: write` on code repositories that you install it on for import-only sync? A separate read-only App means a second App and more secrets.
6. **Vectorize.** After phase 2, do you approve vectors in the vault DO and no Vectorize? Which size limit for one vault is acceptable? Do you need Workers Free support, given its 10 ms CPU limit ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/))?
7. **Cloud coding agents.** Which cloud agents do you use (Claude Code on the web, Cursor, Codex cloud)? This file did not check how each passes a secret to an MCP header.
8. **Offline.** Is "export, then local qmd" enough for offline use, or do you want a Kioku-owned offline mode?
9. **Embedding model and eval data.** Do you want an eval run of `@cf/qwen/qwen3-embedding-0.6b`? Who writes the fixed `searches` lists for the eval queries? A second author reduces the one-author bias (`docs/eval.md`, "Limits of the set").

No proposal adds a dependency. All schemas stay in zod. No proposal needs a Wrangler file.

### Proposed design changes

The design page is private and must not be edited (`AGENTS.md`). These are proposals for the owner to put there:

- Scope: "Kioku is qmd on Cloudflare: memory vaults that agents write, and file vaults that mirror Markdown folders or Git repositories, both behind one remote MCP server and one CLI."
- Search: "The agent can send typed sub-queries (`lex`, `vec`, `hyde`). The server does no LLM query expansion and no rerank."
- Vault registry: "Each vault has a source (`memory` or `files`) and a description. Each vault has path contexts."
- Architecture, after phase 4: "The vault DO keeps the chunk vectors. Vectorize is not used." (only if question 6 is yes)

### Inconsistencies found

- qmd's README and code disagree on the BM25 and vector score formulas (see "Search pipeline").
- qmd says "first sub-query gets 2× weight", but the code gives it to the first ranked list, and `lex` lists always come first (see "CLI and MCP surface").
- Two Cloudflare pages disagree on the bge-m3 input size (see "Things not to copy").
- The first version of this file said that scripts can call the REST search route. That route needs a dashboard session (`packages/worker/src/api/v1/routes.ts:95-96`). This version corrects it.
- No inconsistency was found between Kioku's docs and code for the search constants that this file cites.

## Sources

### qmd (commit `8be0c42395c02ff73bce6d6c2e67d7905b0a771c`, https://github.com/tobi/qmd)

- `README.md`: lines 1-26, 40-91, 89-222, 487-583, 585-726, 749-822, 979-1040, 1416-1458, 1533-1549, 1564-1675, 1703-1786
- `DESIGN.md`
- `src/store.ts`: lines 105, 178-185, 431-489, 491-495, 977-1015, 1090-1094, 1386-1480, 3195, 3988, 4581-4620, 5184-5268, 5310-5400, 5627-5690, 5928-5967, 5983-6045, 6048-6096, 6925-7286, 7379-7494
- `src/mcp/server.ts`: lines 158-247, 255-270, 280-320, 324-409, 513, 590, 663, 706
- `src/llm.ts`: lines 101-122, 1980-2060
- `src/cli/qmd.ts`: lines 5058-5462

### qmd-cf (commit `38a3ac927486bfab529f9815731078d3da40892c`, https://github.com/StableModels/qmd-cf)

- `README.md`, `CLAUDE.md`, `package.json`, `wrangler.toml`, `LICENSE`, `.github/workflows/ci.yml`
- `src/index.ts`, `src/qmd.ts` (lines 131-233, 420-500, 505-555, 650, 708-716), `src/schema.ts`, `src/fts.ts`, `src/vector.ts`, `src/rrf.ts`, `src/namespace.ts`, `src/types.ts`, `src/hash.ts`
- `tests/` (test counts only)
- `gh repo view StableModels/qmd-cf` and `npm view @stablemodels/qmd-cf time`, read on 2026-11-26

### Kioku (commit `960e90c14a4451fecb1957b89e11ec73e8ed9d64`)

- `README.md`, `CONTEXT.md`, `AGENTS.md`
- `docs/tools.md`, `docs/vectors.md`, `docs/eval.md`, `docs/cli.md`, `docs/mirror-format.md`, `docs/tokens.md`, `docs/integrations.md`, `docs/chatgpt-and-claude.md`, `docs/sync.md`, `docs/secret-scanning.md` (named only)
- `docs/spikes/fts.md`, `docs/spikes/vectorize.md`, `docs/spikes/sync.md` (searched for Workflow notes only)
- `packages/worker/cloudflare.config.ts`
- `packages/worker/drizzle/0000_init.sql`, `packages/worker/drizzle/0001_fts.sql`
- `packages/worker/src/index.ts`
- `packages/worker/src/search/hybrid.ts`, `search.ts`, `query.ts`, `semantic.ts`, `fuse.ts`, `snippet.ts`
- `packages/worker/src/semantic/embed.ts`, `packages/worker/src/semantic/chunk.ts`
- `packages/worker/src/indexer/vectors.ts`
- `packages/worker/src/mcp/tools.ts`, `fanout.ts`, `instructions.ts`, `server.ts`
- `packages/worker/src/vault/inputs.ts`, `recall.ts`, `registry.ts`, `model.ts`, `packages/worker/src/vault.ts`
- `packages/worker/src/api/v1/routes.ts`
- `packages/cli/src/index.ts`, the file list of `packages/cli/src/` and `integrations/`

### Cloudflare documentation (read on 2026-11-26)

- AI Search index: https://developers.cloudflare.com/ai-search/llms.txt
- AI Search limits and pricing: https://developers.cloudflare.com/ai-search/platform/limits-pricing/
- AI Search search modes: https://developers.cloudflare.com/ai-search/concepts/search-modes/
- AI Search hybrid search: https://developers.cloudflare.com/ai-search/configuration/indexing/hybrid-search/
- AI Search keyword search: https://developers.cloudflare.com/ai-search/configuration/indexing/keyword-search/
- AI Search supported models: https://developers.cloudflare.com/ai-search/configuration/models/supported-models/
- AI Search query rewriting: https://developers.cloudflare.com/ai-search/configuration/retrieval/query-rewriting/
- Workers AI bge-m3: https://developers.cloudflare.com/workers-ai/models/bge-m3/
- Workers AI bge-reranker-base: https://developers.cloudflare.com/workers-ai/models/bge-reranker-base/
- Workers AI qwen3-embedding-0.6b: https://developers.cloudflare.com/workers-ai/models/qwen3-embedding-0.6b/
- Workers AI embeddinggemma-300m: https://developers.cloudflare.com/workers-ai/models/embeddinggemma-300m/
- Workers AI pricing: https://developers.cloudflare.com/workers-ai/platform/pricing/
- Vectorize limits: https://developers.cloudflare.com/vectorize/platform/limits/
- Vectorize pricing: https://developers.cloudflare.com/vectorize/platform/pricing/
- Durable Objects limits: https://developers.cloudflare.com/durable-objects/platform/limits/
- Durable Objects pricing: https://developers.cloudflare.com/durable-objects/platform/pricing/
- Durable Objects SQLite storage API: https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/
- Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- R2 event notifications: https://developers.cloudflare.com/r2/buckets/event-notifications/

### Agent clients (read on 2026-11-26)

- Claude Code MCP: https://code.claude.com/docs/en/mcp
- Codex MCP: https://developers.openai.com/codex/mcp
- Cursor MCP: https://cursor.com/docs/context/mcp
- OpenCode MCP servers: https://opencode.ai/docs/mcp-servers/
