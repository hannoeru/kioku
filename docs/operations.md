# Operations

Each night at the backup time a cron trigger runs four steps: a snapshot, the snapshot retention, the GitHub backup and a reconcile. The code is in `packages/worker/src/ops/` and `packages/worker/src/backup/`.

## Schedule

The cron trigger in `packages/worker/cloudflare.config.ts` is `*/15 * * * *`. At each tick, the `scheduled` handler in `packages/worker/src/index.ts` asks the vault (`claimNightly`) if the nightly run is due at the backup time that the owner sets, by default 03:00 in Asia/Tokyo ([backups.md](backups.md#backup-time)). The vault records the local date of the run before it starts and gives each local date one run. Most ticks get no date and end after this one Durable Object call. The rules for a changed time, a failed run and daylight saving time are in [backups.md](backups.md#backup-time).

When the run is due, `runNightly` writes the snapshot first, then deletes the snapshots older than the retention, then runs the GitHub backup ([backups.md](backups.md#github-backup)), then the reconcile. When one step fails, the other steps still run. The handler logs each failure (`nightly snapshot failed`, `nightly retention failed`, `nightly github_backup failed` or `nightly reconcile failed`) and then throws, so Workers Logs shows the invocation as failed. Without the GitHub App secrets or a repository, the GitHub backup step does nothing and does not fail.

A cron on Workers Paid gets up to 15 minutes of CPU time for each tick. Workers Free gives a cron 10 ms of CPU time, which is not enough for these jobs.

## Snapshot

The snapshot is one zip file in the `MIRROR` bucket:

```text
snapshots/<YYYY-MM-DD>.zip
```

The date is the local date of the run in the backup time zone. Each nightly run has a later local date than the run before, so there is one nightly snapshot for each date and no run replaces another one. A UTC date does not have this property: after a change of the backup time, a run at 23:45 and the run of the next local date at 00:00 can have one UTC date. A snapshot taken now from the Backups page has the key `snapshots/<YYYY-MM-DD>T<HHMMSS>Z.zip` and the same content ([backups.md](backups.md#snapshots)).

| Zip entry | Content |
| --- | --- |
| `notes/<path>.md` | One file for each note, with any status, in the mirror format ([mirror-format.md](mirror-format.md)). Deleted notes are not in the vault, so they are not in the snapshot. |
| `note_versions.jsonl` | One line for each row of `note_versions` |
| `audit.jsonl` | One line for each row of `audit` |
| `tombstones.jsonl` | One line for each row of `tombstones` |
| `links.jsonl` | One line for each row of `links` |
| `observations.jsonl` | One line for each row of `observations` |
| `collections.jsonl` | One line for each row of `collections`: the name, the description and the time of the last change of each collection |
| `collection_files.jsonl` | One line for each row of `collection_files`: the file path, the SHA-256 and the note ID of each collection file |
| `settings.jsonl` | The row of `settings`: the snapshot retention, the repository and branch of the GitHub backup, and the backup time and time zone |
| `manifest.json` | `format` (1), `created_at`, `migrations` (the number of applied Drizzle migrations) and `counts` (the number of notes and of rows in each JSONL file) |

Each JSONL line is one table row as a JSON object. The keys are the SQLite column names, and the values are the stored values without change. Thus `frontmatter_json`, `actor` and `tags_json` stay JSON text inside the JSON line. The order is the SQLite `rowid` order. The snapshot does not include `chunks`, because the indexer makes them again from the bodies. It does not include the FTS tables, because they follow `notes`. A test in `packages/worker/test/ops.test.ts` compares the snapshot tables with the tables of the vault, so a new table must go into the snapshot or into the list of tables that the vault makes again.

The Worker reads the vault in pages through Durable Object RPC. Each page is at most about 4 MiB, the same as the export. The zip uses the STORE method of `packages/worker/src/api/zip.ts`.

### Memory and upload size

An R2 `put` needs a body of known length. The zip is a stream, and its length is known only at the end. A single `put` would need the full zip in memory. So the snapshot always uses an R2 multipart upload with 8 MiB parts. The upload holds one part in memory, whatever the size of the vault. A small vault makes one part.

The zip writer needs each entry as one complete byte array, because the local header holds the size and the CRC before the data. The notes stream one file at a time. Each JSONL file is collected in memory, and during the join it is in memory twice. A Worker has 128 MB of memory. So the largest JSONL file, which is always `note_versions.jsonl`, must stay below about 40 MB. A note body is at most 64 KB (512 KB for a collection note), and each version keeps a full body. Each sync of a changed large collection file adds a full version. For example, 5,000 notes with 4 versions each and 2 KB for each version make about 40 MB. Watch `counts.note_versions` in the manifest and the size of the snapshot object in R2. A larger vault needs zip entries with data descriptors, so that a JSONL file can stream.

The pages are separate RPC calls, not one transaction. A write during the snapshot can show in one file and not in another. At night this is not likely. The vault Durable Object is still the source of truth.

### Retention

Kioku keeps each snapshot for the retention that the owner sets on the Backups page: 7, 30, 90 or 365 days, or forever. The default is 30 days. After the snapshot, the nightly job deletes the older snapshots. [backups.md](backups.md#retention) explains it. Do not add an R2 lifecycle rule on `snapshots/`.

## Reconcile

The vault Durable Object is the source of truth. The R2 mirror is a derived copy, and the chunk vectors are derived rows in the vault. The Queue keeps them in step, but a job can be lost, for example when `sendBatch` fails after a commit. The reconcile job finds this drift and repairs it.

1. List `notes/` in R2 with the custom metadata. It lists first, because the consumer writes a mirror only after its note commits. Thus each listed key of a live note is also in the vault pages that come next.
2. Read the vault in pages of 200 notes. For each note the vault tells whether its vectors are current.
3. For each note, compare the mirror. If no object is at `notes/<path>.md`, or its `id` metadata is a different note, or its `version` is lower, the note has a **stale mirror**.
4. A note that gets vectors (not `task` and not `archived`) has **missing vectors** when it has no chunk rows, or a row has no vector, or a row was not checked at the current note version. A note that gets no vectors has missing vectors when it still has chunk rows, for example after a lost archive job.
5. Each listed key that is not the key of a note is an **orphan mirror**, also a key that a note never had.

Then it repairs:

- Missing vectors and stale mirrors: it puts an upsert job on the Queue. The consumer embeds the chunks that have no vector, removes the rows of a note that gets no vectors, and writes the mirror (see [vectors.md](vectors.md)).
- Orphan mirrors: it reads each object again with `head` and deletes it only when its etag is still the etag of the listing. Thus a note that takes the path after the listing keeps its mirror. It deletes only under `notes/`, never under `snapshots/`.

One note gets at most one job. The repairs are idempotent. If a job is lost again, the next night finds the same drift and repairs it again.

A hard delete removes the chunk rows of the note in its own transaction, so no vector can stay behind a deleted note.

### Drift report

The job stores the last report in the vault Durable Object. The dashboard shows it on the Health page (`/health`). It reads it from `GET /api/v1/drift` (the `DriftReport` type in `packages/worker/src/api/v1/contract.ts`). Before the first run, `checked_at` is `null` and the lists are empty.

| Field | Content |
| --- | --- |
| `checked_at` | When the job finished |
| `notes` | The number of notes that it checked |
| `missing_vectors` | Note IDs |
| `stale_mirrors` | Note IDs |
| `orphan_mirrors` | R2 keys |
| `repaired` | The number of jobs it put on the Queue, plus the number of objects that it deleted |

The lists show what the job found before the repair. The repair of missing vectors and stale mirrors completes when the Queue runs the jobs, a few seconds later.

## Health

`GET /api/v1/health` (dashboard session; the Health page shows it) includes `last_snapshot_at`: the `created_at` of the last snapshot, or `null`. The snapshot job writes it into the vault Durable Object, so the health check does not call R2.

## Run the jobs locally

`cf dev` serves the scheduled handler at `/cdn-cgi/local/scheduled`:

```sh
curl 'http://localhost:8788/cdn-cgi/local/scheduled?cron=*/15+*+*+*+*&format=json'
```

A tick runs the nightly job only when it is due. On a vault with no recorded run, set the backup time to 00:00 on the Backups page first, and the next tick runs it. The answer is `{"outcome":"ok"}` or `{"outcome":"exception"}`, and the log shows the failures. The reconcile makes no Workers AI call, so it runs locally too. The repair jobs embed with Workers AI. Locally the AI binding answers `Binding AI needs to be run remotely`, so the repair job of a note with missing vectors fails and the Queue retries it. The `verify-kioku` skill starts an isolated instance where you can do this.

## Recovery

GitHub sign-in can stop. For example, someone deletes the GitHub App, GitHub is down, or the client secret is lost. Then `/login` does not work, and you cannot open the dashboard to revoke clients, manage tokens or export. The break-glass sign-in at `/recover` gives you a dashboard session without GitHub. The page is in the dashboard (`packages/dashboard/src/pages/recover.vue`), and the token check is in the Worker (`packages/worker/src/auth/recover.ts`). The page is static, so it opens also when GitHub is down.

### How it works

- `BREAK_GLASS_TOKEN` is an optional Worker secret of at least 32 characters. When it is not set, `POST /api/recover` answers 404 and the page shows "Break-glass sign-in is off on this server." A value shorter than 32 characters makes `POST /api/recover` fail with 500.
- The `/recover` page shows a form with one password field. It sends the token as JSON (`{ "token": "..." }`) to `POST /api/recover`, which compares it in constant time. The request must have the same `Origin` as the server and the content type `application/json`. A wrong token gets `403` with `{ "error": "forbidden", "message": "Wrong token." }`, and the page shows the message.
- A correct token gets `204` and sets the `__Host-kioku_session` cookie for the first ID in `ALLOWED_GITHUB_IDS`, with the login `break-glass`. The page then opens `/`. A break-glass session has a fixed 12-hour expiry. GitHub sessions use a 14-day sliding window, renew when checked with 7 days or less remaining, and expire at most 30 days after sign-in. Session cookies are stateless. Copies remain usable after sign-out until they expire, and GitHub copies can renew up to the cap. Rotating `COOKIE_SECRET` invalidates all session cookies immediately.
- The burst limit (10 requests for each address and minute) applies to `POST /api/recover`. The daily sign-in cap does not, so strangers who use up the cap with `/login` cannot block recovery.
- Each attempt writes a log line `break-glass sign-in` with `result` (`success`, `wrong_token` or `foreign_origin`) and the client address. The token is never logged. A success also writes an audit row with the op `break_glass_sign_in`.

The production config does not declare `BREAK_GLASS_TOKEN` (`packages/worker/cloudflare.config.ts`). A declared secret must exist before `cf deploy`, so a declaration would make the secret required. A secret that you set with `cf workers secrets update` stays on the Worker after later deploys. Local `cf dev` declares it, so that `.dev.vars` can load it. When it is not in `.dev.vars`, `cf dev` prints a warning about a missing secret, and the break-glass sign-in stays off.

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
3. In the dashboard, do the repair: revoke clients, manage tokens or export the notes.
4. Look at the audit log (Activity). Each `break_glass_sign_in` row that you did not make means that someone else has the token. Rotate it at once.

### Change the allowlist

The Worker cannot change its own secrets. To change who can sign in, update `ALLOWED_GITHUB_IDS` from the terminal:

```sh
pnpm exec cf workers secrets update ALLOWED_GITHUB_IDS --worker kioku --type secret_text --text '<numeric GitHub user IDs, separated by commas>'
```

Get a numeric ID with `gh api users/<login> --jq .id`. The break-glass sign-in uses the first ID in the list. A session, an OAuth access token and a personal access token for an ID that is no longer in the list stop working at once. The next refresh of an OAuth grant for that ID fails with `invalid_grant`, and Kioku deletes the grant.

To repair GitHub sign-in itself, make a new GitHub App or a new client secret as in [deploy.md](deploy.md#manual-steps), step 2. Then update `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` with the same command.
