# Spike M0a: FTS5 in Durable Object SQLite

## Result

The trigram tokenizer is available. The local workerd build creates `tokenize='trigram'` tables and accepts the `case_sensitive` and `remove_diacritics` options. `test/fts-tokenizers.test.ts` proves this.

Tested build:

- workerd `1.20261119.1`, through miniflare `5.20261119.0-beta` and `@cloudflare/vitest-plugin` `1.9.0`.
- Compatibility date `2026-11-20`.
- The SQLite source ID in the workerd binary is `2026-10-16 14:45:20 555e07ef33f6...`. The Durable Object SQL API does not let you call `sqlite_version()` ("not authorized to use function: sqlite_version").

## Tokenizer facts from the tests

| Fact | Test |
| --- | --- |
| `trigram` finds the 3-character substring 東京都 in 東京都庁の展望台. | `fts-tokenizers` |
| A trigram phrase of fewer than 3 characters (東京) matches no rows. It does not throw an error. | `fts-tokenizers` |
| `trigram case_sensitive 0 remove_diacritics 1` folds case and Latin diacritics ("cafe" finds "Café"). | `fts-tokenizers` |
| `remove_diacritics 1` keeps kana voicing marks: カート does not match カード. | `fts-tokenizers` |
| `porter unicode61` does not segment Japanese. A run of kana and kanji becomes one token. | `fts-tokenizers` |
| Triggers on a normal table work in Durable Object SQLite. | `fts-search` sync tests |

## Table DDL

The source is the custom Drizzle migration `packages/worker/drizzle/0001_fts.sql`. The constructor of `VaultDurableObject` applies all migrations inside `ctx.blockConcurrencyWhile`.

```sql
CREATE TABLE IF NOT EXISTS notes (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT ''
);

CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
  title, body, tags,
  content='notes', content_rowid='seq',
  tokenize='porter unicode61 remove_diacritics 2'
);

CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts_tri USING fts5(
  title, body, tags,
  content='notes', content_rowid='seq',
  tokenize='trigram case_sensitive 0 remove_diacritics 1'
);
```

Each FTS table has three triggers on `notes` (`AFTER INSERT`, `AFTER DELETE`, `AFTER UPDATE`). The delete and update triggers write the FTS5 `'delete'` command with the old values, and the insert and update triggers insert the new values. Tags are stored as one space-separated string in this probe table.

### Why external-content tables

- The note text is stored one time. Contentless tables cannot return `title` for snippets, and normal FTS tables keep a second and a third copy of each body.
- The triggers keep both tables in sync in the same statement, so a write and its index change cannot separate.
- The tests prove the sync. After the fixture load, an update and a delete, the FTS5 `integrity-check` command with rank 1 (which compares the index with the content table) passes for both tables. A negative control drops one trigger, updates a row, and the same check fails. Thus the check can detect drift.
- `seq INTEGER PRIMARY KEY` is a stable rowid alias. The note ID is a ULID text column. If `notes` used only an implicit rowid, `VACUUM` can renumber the rows and break the link to `content_rowid`.

## Query building

The source is `packages/worker/src/search/query.ts` and `packages/worker/src/search/search.ts`.

1. Replace control characters (`\p{Cc}`) with spaces, then trim. A NUL character cuts a bound SQLite string. Before this step, the query `"\0x"` became the LIKE pattern `%` and matched every note.
2. Count Unicode code points (`[...query].length`), not UTF-16 units.
3. If the query has fewer than 3 code points, run only a `LIKE` scan on titles.
4. Otherwise, split the query on whitespace into terms and make three ranked lists:
   - `notes_fts` (porter): all terms.
   - `notes_fts_tri` (trigram): the terms with 3 or more code points.
   - Title `LIKE`: the terms with fewer than 3 code points.
5. Each FTS term is an FTS5 string: `"` + term with `"` doubled + `"`. Terms are joined with `OR`. The expression is a bound parameter. Thus `"`, `*`, `-`, `:`, `(`, `^`, `NEAR`, `AND`, `OR` and `NOT` are literal text.
6. `LIKE` patterns escape `\`, `%` and `_` with `\` and use `ESCAPE '\'`.

The FTS lists sort by `bm25(table, 4.0, 1.0, 2.0)` (title, body, tags). These weights are a first guess. No measurement supports them. The title `LIKE` list sorts by title prefix match, then title length, then ID. Each list has a limit of 50 rows.

## Fusion formula

Reciprocal Rank Fusion with k = 60:

```text
score(note) = sum over lists L that contain the note of 1 / (60 + rank_L(note))
```

`rank_L` starts at 1. After fusion, a note whose title equals the query (`COLLATE NOCASE`) goes first, before all other notes. Then the order is by score, and then by ID. I did not measure another k. The fixture set is too small to show a difference.

### Expected order for "Cloudflare 東京"

The test asserts this order: `cf-tokyo`, `tokyo`, `cf-workers`, `do`, `d1`, `hyperdrive`, `do-limits`, `tocho`, `tokyo-station`.

- `cf-tokyo` ("Cloudflare 東京 データセンター") is in all three lists. It is first in porter, first in trigram and fourth in title `LIKE`: 1/61 + 1/61 + 1/64 = 0.0484.
- `tokyo` (title 東京) is in two lists. Porter matches its one-token title 東京, and it is first in title `LIKE`: about 0.0325.
- The notes that contain only "Cloudflare" are in porter and trigram, at lower ranks: 0.0301 to 0.0320.
- `tocho` and `tokyo-station` are only in title `LIKE`: about 0.016.
- `trip` has 東京 only in its body, so no list contains it.

Thus a note that matches both terms comes first. Then come notes that match one term in two lists, then notes that match in one list.

## What the short-query fallback misses

- Bodies and tags. A note with 東京 only in its body is not found for 東京 (asserted in the tests). In M2, vector search is the planned cover for this.
- Short English words in bodies. "Go" or "D1" is a 2-character query, so porter does not run, and only titles match.
- Short terms in a mixed query also match titles only.
- Case folding for non-ASCII letters. SQLite `LIKE` folds only ASCII.
- Width and compatibility forms. There is no NFKC normalization, so full-width "Ｇｏ" or half-width katakana do not match their normal forms. This also applies to the FTS lists.
- Performance. The `LIKE` scan reads every title. This is acceptable for a personal vault of some thousands of notes, but I did not measure it.

Other limits of the FTS path:

- Porter matches a Japanese term only when a full kana and kanji run equals the term, for example the tag 東京. Trigram does the Japanese substring work.
- There is no prefix search. `run*` is the literal token `run`.

## What we did not verify

- The deployed Durable Object runtime. Local workerd is the same runtime code, but the production SQLite version and compile options can be different from this build. After the first deploy, run the tokenizer probe against a deployed vault. Until then, the trigram result is local only.
- The SQLite version number. The SQL API blocks `sqlite_version()`.
- Storage size of the trigram index, which is usually several times the text size.
- CPU time and latency with a large vault or 64 KB bodies.
- Ranking quality on real notes. The retrieval eval set (recall@5, MRR) must tune k, the BM25 weights and the list limits.
