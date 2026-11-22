# Operations

Each night a cron trigger runs three jobs for each vault: a snapshot, a reconcile and a Git sync catch-up. The code is in `packages/worker/src/ops/`.

## Schedule

The cron trigger in `packages/worker/cloudflare.config.ts` is `0 18 * * *`. Workers cron uses UTC, so the jobs start at 03:00 in Asia/Tokyo.

The `scheduled` handler in `packages/worker/src/index.ts` reads the vault registry and calls `runNightly` for each registered vault. For each vault it writes the snapshot first, then runs the reconcile, and then runs the Git sync catch-up. The catch-up runs only for a vault with a sync remote. It pulls the branch head when it is not the synced commit, and then commits the pending Kioku changes ([sync.md](sync.md)). When one step fails, the other steps still run. The handler logs each failure (`nightly snapshot failed`, `nightly reconcile failed` or `nightly sync failed`, with the vault) and then throws, so Workers Logs shows the invocation as failed.

A daily cron on Workers Paid gets up to 15 minutes of CPU time. Workers Free gives a cron 10 ms of CPU time, which is not enough for these jobs.

## Snapshot

The snapshot is one zip file in the `MIRROR` bucket:

```text
snapshots/<vault>/<YYYY-MM-DD>.zip
```

The date is the UTC date of the scheduled time. A second run on the same date writes the same key and replaces the file, so there is one snapshot for each vault and day.

| Zip entry | Content |
| --- | --- |
| `notes/<path>.md` | One file for each note, with any status, in the mirror format ([mirror-format.md](mirror-format.md)). Deleted notes are not in the vault, so they are not in the snapshot. |
| `note_versions.jsonl` | One line for each row of `note_versions` |
| `audit.jsonl` | One line for each row of `audit` |
| `tombstones.jsonl` | One line for each row of `tombstones` |
| `links.jsonl` | One line for each row of `links` |
| `observations.jsonl` | One line for each row of `observations` |
| `manifest.json` | `format` (1), `vault`, `created_at`, `migrations` (the number of applied Drizzle migrations) and `counts` (the number of notes and of rows in each JSONL file) |

Each JSONL line is one table row as a JSON object. The keys are the SQLite column names, and the values are the stored values without change. Thus `frontmatter_json`, `actor` and `tags_json` stay JSON text inside the JSON line. The order is the SQLite `rowid` order. The snapshot does not include `chunks`, because the indexer makes them again from the bodies.

The Worker reads the vault in pages through Durable Object RPC. Each page is at most about 4 MiB, the same as the export. The zip uses the STORE method of `packages/worker/src/api/zip.ts`.

### Memory and upload size

An R2 `put` needs a body of known length. The zip is a stream, and its length is known only at the end. A single `put` would need the full zip in memory. So the snapshot always uses an R2 multipart upload with 8 MiB parts. The upload holds one part in memory, whatever the size of the vault. A small vault makes one part.

The zip writer needs each entry as one complete byte array, because the local header holds the size and the CRC before the data. The notes stream one file at a time. Each JSONL file is collected in memory, and during the join it is in memory twice. A Worker has 128 MB of memory. So the largest JSONL file, which is always `note_versions.jsonl`, must stay below about 40 MB. A note body is at most 64 KB, and each version keeps a full body. For example, 5,000 notes with 4 versions each and 2 KB for each version make about 40 MB. Watch `counts.note_versions` in the manifest and the size of the snapshot object in R2. A larger vault needs zip entries with data descriptors, so that a JSONL file can stream.

The pages are separate RPC calls, not one transaction. A write during the snapshot can show in one file and not in another. At 03:00 this is not likely. The vault Durable Object is still the source of truth.

### Retention

The design keeps snapshots for 30 days. An R2 lifecycle rule on the `snapshots/` prefix deletes them. Kioku does not create the rule. The owner applies it once.

`cf r2 buckets lifecycle update` replaces all the rules of the bucket. So first read the current rules:

```sh
cf r2 buckets lifecycle get kioku-mirror
```

A new bucket has one rule, `Default Multipart Abort Rule`. The command below keeps that rule and adds the snapshot rule. If `get` shows other rules, add them to the array too.

```sh
cf r2 buckets lifecycle update kioku-mirror --rules '[
  {"id":"Default Multipart Abort Rule","enabled":true,"conditions":{},"abortMultipartUploadsTransition":{"condition":{"type":"Age","maxAge":604800}}},
  {"id":"Expire snapshots after 30 days","enabled":true,"conditions":{"prefix":"snapshots/"},"deleteObjectsTransition":{"condition":{"type":"Age","maxAge":2592000}}}
]' --force
```

`--force` confirms the replace. Without it, `cf` asks for confirmation, and in a non-interactive shell it prints `Aborted.` and exits 0 without changing anything.

Add `--dry-run` to see the request before you send it. `2592000` seconds is 30 days. Run `cf r2 buckets lifecycle get kioku-mirror` again to make sure that both rules are there. The rule does not touch `notes/`.

The forget tool tells the user that snapshots keep deleted content until 30 days after the delete. That is true only when this rule exists.

## Reconcile

The vault Durable Object is the source of truth. Vectorize and the R2 mirror are derived copies. The Queue keeps them in step, but a job can be lost, for example when `sendBatch` fails after a commit. The reconcile job finds this drift and repairs it.

1. List `notes/<vault>/` in R2 with the custom metadata. It lists first, because the consumer writes a mirror only after its note commits. Thus each listed key of a live note is also in the vault pages that come next.
2. Read the vault in pages of 200 notes with their chunk rows.
3. For each note, compare the mirror. If no object is at `notes/<vault>/<path>.md`, or its `id` metadata is a different note, or its `version` is lower, the note has a **stale mirror**.
4. For each note that has vectors (not `task` and not `archived`), compare the vectors. If the note has no chunk rows, or a row is not embedded at the current version, or the vector ID of a row is not `<vault>:<note id>:<idx>`, or Vectorize (`getByIds`, 20 IDs for each call) does not have the vector in the vault namespace with this note ID and version in its metadata, the note has **missing vectors**.
5. Look for **orphan vectors** (see below).
6. Each listed mirror key that is not the key of a note is an **orphan mirror**.

Then it repairs:

- Missing vectors: it clears `embedded_version` of the note's chunk rows and puts an upsert job on the Queue. A cleared row makes the consumer write all vectors of the note again. Without this step the consumer sees current rows and stops (see [vectors.md](vectors.md)).
- Stale mirrors: it puts an upsert job on the Queue. The consumer writes the mirror.
- Orphan vectors: it deletes them with `deleteByIds`.
- Orphan mirrors: it reads each object again with `head` and deletes it only when its etag is still the etag of the listing. Thus a note that takes the path after the listing keeps its mirror. It deletes only under `notes/<vault>/`, never under `snapshots/`.

One note gets at most one job. The repairs are idempotent. If a job is lost again, the next night finds the same drift and repairs it again.

### Orphan vectors

The Vectorize Workers binding cannot list vectors. Only the REST API and Wrangler can list vector IDs, and they need an API token that the Worker does not have. So the reconcile job looks only at vector IDs that the vault can name. A vector ID is `<vault>:<note id>:<chunk index>`, and the chunk indexes of a note start at 0 with no gaps. The job asks Vectorize for:

- the first index after the last chunk of each current note, for vectors that remain after a note got shorter,
- index 0 of each archived or `task` note,
- index 0 of each note that the audit log shows as hard-deleted.

When a vector is there, the job also asks for the next index, until one is not there. A vector counts as an orphan only when its metadata version is not newer than the note version that the job read. Thus a vector that a write made during the reconcile is safe.

The job cannot see:

- vectors in other namespaces (vaults that are not in `defaultVaults`),
- vectors after a gap in the chunk indexes,
- vectors with IDs that are not in the `<vault>:<note id>:<index>` form.

Normal operation makes none of these. To find them, list the index with `cf vectorize list-vectors kioku-notes` and compare.

### Vault-scoped vector IDs

Vectorize vector IDs are unique in the whole index, not in each namespace. `getByIds` and `deleteByIds` take no namespace. Before vector IDs had the vault in them, they were `<note id>:<chunk index>`. A note with the same ID in two vaults, for example after an export of one vault and an import into another, then had one set of vectors for both vaults. An upsert in one vault moved the vectors out of the other vault, and an archive in one vault deleted them for both.

Now the ID is `<vault>:<note id>:<chunk index>`. The longest ID is 63 bytes: a vault name of 32 characters, a ULID of 26 characters, chunk index 999 (a note has at most 1,000 chunks) and two colons. The Vectorize limit is 64 bytes.

After the deploy that brings this ID form, migrate the vectors once:

1. For each vault, run `POST /api/reindex` with a `memory:admin` token for that vault ([vectors.md](vectors.md#reindex)).
2. Each upsert job writes the vectors with the new IDs. It also deletes the old IDs that the note's chunk rows name, and it uses their values again, so the job makes no AI call for an unchanged chunk.

Until the reindex runs, semantic search ignores the old IDs, so those notes are found by keyword search only. If you do not run the reindex, the nightly reconcile reports each note with old IDs in its chunk rows as **missing vectors**, and its repair job migrates the note the same way.

The migration cannot name an old ID that no chunk row holds. An archive, a `task` note and a hard delete removed those vectors already, so normally none remain. To make sure, list the index with `cf vectorize list-vectors kioku-notes`, and delete the IDs that do not start with a vault name and a colon with `cf vectorize delete-by-ids kioku-notes`.

### Drift report

The job stores the last report in the vault Durable Object. The dashboard shows it on the Health page (`/vaults/<vault>/health`). It reads it from `GET /api/v1/vaults/<vault>/drift` (the `DriftReport` type in `packages/worker/src/api/v1/contract.ts`). Before the first run, `checked_at` is `null` and the lists are empty.

| Field | Content |
| --- | --- |
| `checked_at` | When the job finished |
| `notes` | The number of notes that it checked |
| `missing_vectors` | Note IDs |
| `orphan_vectors` | Vector IDs |
| `stale_mirrors` | Note IDs |
| `orphan_mirrors` | R2 keys |
| `repaired` | The number of jobs it put on the Queue, plus the number of vectors and objects that it deleted |

The lists show what the job found before the repair. The repair of missing vectors and stale mirrors completes when the Queue runs the jobs, a few seconds later.

## Health

`GET /api/health` includes `last_snapshot_at` for each vault in `vaults`: the `created_at` of the last snapshot of that vault, or `null`. The snapshot job writes it into the vault Durable Object, so the health check does not call R2.

## Run the jobs locally

`cf dev` serves the scheduled handler at `/cdn-cgi/local/scheduled`:

```sh
curl 'http://localhost:8788/cdn-cgi/local/scheduled?cron=0+18+*+*+*&format=json'
```

The answer is `{"outcome":"ok"}` or `{"outcome":"exception"}`, and the log shows the failures. Local Vectorize and Workers AI need remote bindings. Without them, the reconcile fails when it must call Vectorize, but the snapshot still runs. The `verify-kioku` skill starts an isolated instance where you can do this.

## Recovery

GitHub sign-in can stop. For example, someone deletes the GitHub App, GitHub is down, or the client secret is lost. Then `/login` does not work, and you cannot open the dashboard to revoke clients, manage tokens or export. The break-glass sign-in at `/recover` gives you a dashboard session without GitHub. The code is in `packages/worker/src/auth/recover.ts`.

### How it works

- `BREAK_GLASS_TOKEN` is an optional Worker secret of at least 32 characters. When it is not set, `/recover` answers 404 and the feature is off. A value shorter than 32 characters makes `/recover` fail with 500.
- `GET /recover` shows a form with one password field. `POST /recover` compares the token in constant time. The request must have the same `Origin` as the server.
- A correct token sets the normal `__Host-kioku_session` cookie for the first ID in `ALLOWED_GITHUB_IDS`, with the login `break-glass`, and redirects to `/`. The session lasts 12 hours, the same as after GitHub sign-in.
- The burst limit (10 requests for each address and minute) applies to `POST /recover`. The daily sign-in cap does not, so strangers who use up the cap with `/login` cannot block recovery.
- Each attempt writes a log line `break-glass sign-in` with `result` (`success`, `wrong_token` or `foreign_origin`) and the client address. The token is never logged. A success also writes an audit row with the op `break_glass_sign_in` in the `personal` vault.

The production config does not declare `BREAK_GLASS_TOKEN` (`packages/worker/cloudflare.config.ts`). A declared secret must exist before `cf deploy`, so a declaration would make the secret required. A secret that you set with `cf workers secrets update` stays on the Worker after later deploys. Local `cf dev` declares it, so that `.dev.vars` can load it. When it is not in `.dev.vars`, `cf dev` prints a warning about a missing secret, and `/recover` stays off.

### Set or rotate the token

Set the token before you need it. Run these commands from `packages/worker/`:

```sh
TOKEN=$(openssl rand -base64 48)
printf '%s\n' "$TOKEN"
pnpm exec cf workers secrets update BREAK_GLASS_TOKEN --worker kioku --type secret_text --text "$TOKEN"
unset TOKEN
```

Write the printed token down and keep it offline, for example on paper in a safe place or in a password manager that does not depend on GitHub. Do not put it in the repository, in a shell history file or in a note in Kioku.

To rotate the token, run the same commands again. The new value replaces the old one when the new Worker version is live. Sessions that exist stay valid until they expire. To end them as well, rotate `COOKIE_SECRET`.

To turn the feature off, delete the secret:

```sh
pnpm exec cf workers secrets delete BREAK_GLASS_TOKEN --worker kioku
```

### Sign in with the token

1. Open `<public origin>/recover`.
2. Enter the token and select **Sign in**.
3. In the dashboard, do the repair: revoke clients, manage tokens or export the vault.
4. Look at the audit log of the `personal` vault. Each `break_glass_sign_in` row that you did not make means that someone else has the token. Rotate it at once.

### Change the allowlist

The Worker cannot change its own secrets. To change who can sign in, update `ALLOWED_GITHUB_IDS` from the terminal:

```sh
pnpm exec cf workers secrets update ALLOWED_GITHUB_IDS --worker kioku --type secret_text --text '<numeric GitHub user IDs, separated by commas>'
```

Get a numeric ID with `gh api users/<login> --jq .id`. The break-glass sign-in uses the first ID in the list. A session, an OAuth access token and a personal access token for an ID that is no longer in the list stop working at once. The next refresh of an OAuth grant for that ID fails with `invalid_grant`, and Kioku deletes the grant.

To repair GitHub sign-in itself, make a new GitHub App or a new client secret as in [deploy.md](deploy.md#manual-steps), step 3. Then update `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` with the same command.
