# Spike M0b: Vectorize namespaces, metadata filters and cost

This spike checks two things before M2. First, that one Vectorize index with one namespace for each vault and metadata indexes on `type`, `status` and `path_prefix` gives the isolation and filters that semantic search needs. Second, what Vectorize costs for about 5,000 vectors at 1,024 dimensions (`@cf/baai/bge-m3`).

The probe is in `packages/vectorize-probe/`. It has not run against Cloudflare yet. The owner runs it once, as described below.

## Run the probe

1. Make an API token with the permission **Account > Vectorize > Edit** for your account.
2. Look at the plan first. A dry run sends nothing and needs no token:

   ```sh
   pnpm install
   pnpm probe:vectorize probe
   ```

   It prints each request: method, URL, and JSON body. Vectors are shortened to their first three numbers. The URL and the authorization header show `$CLOUDFLARE_ACCOUNT_ID` and `$CLOUDFLARE_API_TOKEN` as placeholders.

3. Run it:

   ```sh
   CLOUDFLARE_ACCOUNT_ID=<account id> CLOUDFLARE_API_TOKEN=<token> pnpm probe:vectorize probe --run
   ```

   The probe does these steps in this sequence:

   1. Create the index `kioku-probe-<UTC timestamp>-<random>`, with 1,024 dimensions and the cosine metric.
   2. Create string metadata indexes on `type`, `status` and `path_prefix`. Then poll the metadata index list until all three are there. No vector is inserted before this step is complete.
   3. Insert 30 seeded vectors: 15 in namespace `personal` and 15 in namespace `work`, with varied metadata.
   4. Poll `GET …/info` until `processedUpToMutation` is the insert's `mutationId` and `vectorCount` is 30. Each poll comes 2 seconds after the previous answer, and the probe stops after 120 seconds.
   5. Send six queries with the same seeded query vector, `topK: 50` and `returnMetadata: "all"`, then check each result.
   6. Delete the probe index. This step also runs when an earlier step fails.

   The exit code is 0 when all checks pass and 1 when a check or a request fails.

4. If the run stops before step 6 (for example, if you press Ctrl+C), delete the leftover index. The command refuses every name that does not start with `kioku-probe-`:

   ```sh
   pnpm probe:vectorize cleanup kioku-probe-<…> --run
   ```

   `pnpm exec cf vectorize list` (in `packages/worker/`) shows any leftover probe indexes.

To run the probe again, run step 3 again. Each run makes a new index name and deletes only that index.

## What to check in the output

The probe prints `PASS` or `FAIL` for each query. Each line also shows the expected and the returned vector IDs. The IDs start with the vault name, for example `personal-03`, so a namespace leak is easy to see.

| Query | It shows that |
| --- | --- |
| `personal`, namespace only | The `namespace` field in the REST query body works. The [Query Vectors reference](https://developers.cloudflare.com/api/resources/vectorize/subresources/indexes/methods/query/) does not list it, but wrangler sends it in the same body. If the API ignores it, this query returns all 30 vectors and fails. |
| `work`, namespace only | The isolation works in the other direction too. |
| `personal`, `status = active` | `$eq` filters, so superseded vectors drop out of default search. |
| `work`, `type $in [decision, preference]` | `$in` works on the `type` index. |
| `personal`, `path_prefix` starts with `projects/kioku/` | A string range does a prefix match. The result includes `projects/kioku/spikes/` and a path longer than 64 bytes. It excludes `projects/kioku-old/`. |
| `work`, `status` + `type $in` + `path_prefix` | All three filters work together with a namespace. This is the shape of a real `memory_search`. |

Each check fails when:

- a vector from the other namespace comes back. The probe checks the vector ID and also the `namespace` field of the match.
- a returned vector's metadata does not match the filter. This shows that the filter was dropped or not applied.
- an expected vector does not come back. This shows that a metadata index is missing for that vector, or that the query is approximate at this size.
- an ID is unknown or comes back two times.

Copy the full output into this file under "Results". A failure is a finding, not a defect in the probe. Write down which check failed.

## Results

Not run yet.

## Driver: REST API, not wrangler

The probe calls the Cloudflare REST API with `fetch` from Node 26. It reads the token from `CLOUDFLARE_API_TOKEN` and sends it only in the `authorization` header. It never prints the token, and error messages do not contain it.

`wrangler vectorize` would reuse the owner's `wrangler login`, but in wrangler 4.166.0 it cannot run this probe:

- `wrangler vectorize query --filter` passes the filter through `validateQueryFilter`, which lists the operator `"gte"` instead of `"$gte"`. When a filter uses `$gte`, wrangler marks that key as invalid and drops it without an error. So the `path_prefix` prefix filter would never reach Vectorize, and the query would return the whole namespace. The same code is on `main` of `cloudflare/workers-sdk` (`packages/wrangler/src/vectorize/query.ts`, line 195, last changed in commit `0827815`).
- `wrangler vectorize insert --json` prints only `{ index, count }`. It drops the `mutationId` that the probe needs to know when the insert is queryable.
- `wrangler vectorize query` has no `--json` flag. It prints log lines before the JSON result.

The REST API takes the same JSON as the Workers binding, and it returns the `mutationId`. The probe validates every response envelope with zod.

## `path_prefix`: store one string

Recommendation: store the note's folder as one normalized string, with no leading slash and with a trailing slash, for example `projects/kioku/`. Query a prefix with a half-open string range:

```json
{ "path_prefix": { "$gte": "projects/kioku/", "$lt": "projects/kioku0" } }
```

The upper bound is the prefix with its last character raised by one code point (`/` becomes `0`). `prefixRange()` in `packages/vectorize-probe/src/filters.ts` builds it.

Evidence:

- Range operators work on strings, and strings are ordered lexicographically. The docs give this exact prefix-search pattern ("This is also like a starts_with filter"). Source: [Metadata filtering, "Range query involving strings"](https://developers.cloudflare.com/vectorize/reference/metadata-filtering/).
- Metadata indexes have the types `string`, `number` and `boolean` only. In filters, `$in` and `$nin` take arrays, but the docs do not say that an array stored as a metadata value is indexed. Source: [Metadata filtering, "Metadata indexes"](https://developers.cloudflare.com/vectorize/reference/metadata-filtering/). So "several prefix values" means one key for each depth (`path_1`, `path_2`, …). Each key uses one of the 10 metadata indexes for each Vectorize index ([Limits](https://developers.cloudflare.com/vectorize/platform/limits/)), and the folder depth would be fixed. Three are already used by `type`, `status` and `path_prefix`.
- A string metadata index keeps only the first 64 bytes of each value ([Metadata filtering](https://developers.cloudflare.com/vectorize/reference/metadata-filtering/), [Limits](https://developers.cloudflare.com/vectorize/platform/limits/)). With one string, a prefix query that is 64 bytes or shorter is still exact: a truncated value starts with the prefix only when the full value does. The probe has a 78-byte path to show this. A per-depth design has the same 64-byte limit on each key.
- The trailing slash keeps sibling folders apart: `projects/kioku/` does not match `projects/kioku-old/`. Both the unit tests and the probe check this.

Limit: a prefix query longer than 64 bytes can also match other paths that have the same first 64 bytes. The search flow already hydrates every hit from the vault Durable Object, so the Worker can check the full path there and drop the false matches.

## Cost model

Sources: [Vectorize pricing](https://developers.cloudflare.com/vectorize/platform/pricing/) (page dated 2026-10-30) and [Vectorize limits](https://developers.cloudflare.com/vectorize/platform/limits/) (page dated 2026-10-30).

### Formulas

From the pricing page, "Billing metrics" and "Calculating vector dimensions":

- Queried vector dimensions in a month = (queries in the month + stored vectors) × dimensions.
- Stored vector dimensions = stored vectors × dimensions.
- List price = (queried vectors + stored vectors) × dimensions × $0.01 / 1,000,000 + stored vectors × dimensions × $0.05 / 100,000,000.

Allowances, from the same page:

| | Workers Free | Workers Paid |
| --- | --- | --- |
| Queried vector dimensions | 30 million a month | First 50 million a month included, then $0.01 per million |
| Stored vector dimensions | 5 million | First 10 million included, then $0.05 per 100 million |

Queries from the Workers API, the HTTP API and the CLI all count as usage (pricing page, FAQ). The page uses 30 days for a month ("1,000 times per day (30,000 times per month)"), and so does this model.

Kioku sends one Vectorize query for each `memory_search` in each vault it searches, and one dedup query for each `memory_write` (a nearest-neighbor query on an inline embedding of the title and first paragraph, from the design's write flow). Inserts and upserts do not add queried dimensions. They change only the stored count.

### 5,000 vectors at 1,024 dimensions

Assumption: 20 writes a day, so 20 dedup queries a day, added to the searches. `topK` does not change the cost. The table comes from `pnpm probe:vectorize cost`, and the calculator in `packages/vectorize-probe/src/cost.ts` reproduces the worked example and the "Production" row on the pricing page (see `test/cost.test.ts`).

| Searches / day | Dedup queries / day | Queries / month | Queried dimensions | Stored dimensions | Free: queried fits | Free: stored fits | List price, no allowance | Paid overage / month |
| ---: | ---: | ---: | ---: | ---: | :---: | :---: | ---: | ---: |
| 50 | 20 | 2,100 | 7.27M | 5.12M | yes | no | $0.0753 | $0.0000 |
| 200 | 20 | 6,600 | 11.88M | 5.12M | yes | no | $0.1213 | $0.0000 |
| 1,000 | 20 | 30,600 | 36.45M | 5.12M | no | no | $0.3671 | $0.0000 |

What the table shows:

- **Free does not hold 5,000 vectors.** 5,000 × 1,024 = 5.12M stored dimensions, which is more than the 5M allowance. Free holds at most 4,882 vectors at 1,024 dimensions. This agrees with the design's "about 4,900 chunks".
- **On Free, queries are the second limit.** With 5,000 vectors stored, 30M queried dimensions allow 24,296 queries a month, about 809 a day. So 1,000 searches a day is over the limit, even with no writes.
- **On Paid, all three rows cost $0 for Vectorize.** The highest row uses 36.45M of the 50M queried allowance and 5.12M of the 10M stored allowance. Even with no allowance, the list price is less than $0.37 a month. Paid holds 9,765 vectors at 1,024 dimensions in the allowance.
- A search over several vaults fans out to one query for each vault, so multiply the searches by the number of vaults searched.

## Changes to propose for the design

- In "Cost and limits", the Vectorize row says "Check the queried-dimension formula against expected query volume in M0". The answer: on Free, the query limit is about 800 queries a day at about 4,900 vectors. On Paid, Vectorize costs nothing up to about 9,700 vectors and about 39,000 queries a month.
- In "Architecture" (Indexer), define `path_prefix` as the note's folder: normalized, no leading slash, with a trailing slash. Query it with a string range, and check paths longer than 64 bytes in the Durable Object.
- `kioku init` (M3) and the M2 indexer should use the REST API or the Workers binding for filtered queries, not `wrangler vectorize query`, until the `"gte"` bug is fixed.
