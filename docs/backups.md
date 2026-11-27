# Backups

Kioku keeps two kinds of backup of the vault:

- A **snapshot**: one zip file of the whole vault in the R2 bucket `kioku-mirror`. Kioku writes one each night. You can take one at any time, download each one, and choose how long Kioku keeps them.
- A **GitHub backup**: the notes as Markdown files in a GitHub repository that you choose. Kioku commits the changed files each night, and when you select **Back up now**.

Both run each night at the [backup time](#backup-time), with the snapshot retention and the reconcile ([operations.md](operations.md#schedule)). The dashboard page is Settings, Backups (`/settings/backups`).

## Backup time

The backup time is the local time of the nightly run, in steps of 15 minutes, in an IANA time zone. The default is 03:00 in Asia/Tokyo. The vault Durable Object keeps both in the `settings` table. Change them on the Backups page, or with `PATCH /api/v1/backups` and `{ "backup_time": "02:30", "time_zone": "Europe/Berlin" }`. The page offers every zone of the browser (`Intl.supportedValuesOf('timeZone')`) with a search, and the zone of the browser. It shows the next run, which the server calculates, in the chosen zone.

The cron trigger fires every 15 minutes. At each tick the vault decides if the nightly run is due: the local time is at or after the backup time, and the local date is later than the date of the last run. The vault records the date before the run starts, so one date gets one run, also when two ticks come at the same time.

- When you change the time to a time that already passed today, and the run of today did not happen yet, it runs at the next tick, within 15 minutes. When the run of today already happened, the next run is tomorrow at the new time.
- A run that fails keeps its date. It does not run again every 15 minutes. The next local date runs again. The Backups page and the Health page show the failure.
- On a day when daylight saving time skips the backup time (for example 02:30 in Europe/Berlin on the last Sunday of March), the run comes at the first tick after it (03:00). On a day when the backup time occurs twice (the last Sunday of October), only the first one runs.
- When you change the time zone to the west, the local date there can be the date of the last run or earlier. Then the next run waits for a later local date, and one night can have no run.
- A vault with no recorded run (a new deploy, or the first deploy of this schedule) runs at the first tick after the backup time on that day.

## Snapshots

A snapshot holds every note in the mirror format, every version, the audit log, the tombstones, the links, the observations, the collections and the settings. [operations.md](operations.md#snapshot) lists the zip entries.

| Snapshot | R2 key |
| --- | --- |
| Nightly | `snapshots/<YYYY-MM-DD>.zip`, the local date of the run in the backup time zone. Each run has a later local date than the run before, so a nightly snapshot never replaces another one. |
| Taken now | `snapshots/<YYYY-MM-DD>T<HHMMSS>Z.zip`, the UTC time to the second. It never replaces a nightly snapshot. |

The Backups page lists them, newest first, with the time, the size and a download link. **Take a snapshot now** writes one at once.

The API (dashboard session):

| Route | Result |
| --- | --- |
| `GET /api/v1/snapshots` | `{ snapshots: [{ name, key, kind, created_at, size }] }`, newest first. `kind` is `nightly` or `manual`. Other objects under `snapshots/` are not in the list. |
| `POST /api/v1/snapshots` | `201` and `{ snapshot }`, after the snapshot is in R2. |
| `GET /api/v1/snapshots/:name` | The zip as an attachment (`kioku-snapshot-<name>`), streamed from R2. A name that is not one of the two forms above gets `400`. A name with no object gets `404`. |

### Retention

The retention is the time that Kioku keeps a snapshot: 7, 30, 90 or 365 days, or forever. The default is 30 days. The vault Durable Object keeps it in the `settings` table. Change it on the Backups page, or with `PATCH /api/v1/backups` and `{ "snapshot_retention_days": 90 }` (`null` is forever).

Each night at the backup time, after the new snapshot, Kioku deletes each snapshot that R2 got more than the retention ago. This applies to nightly snapshots and to snapshots taken now. It deletes only objects whose names have one of the two snapshot forms, so your own files under `snapshots/` stay. With forever, it deletes nothing.

A hard delete with `memory_forget` tells the agent until when snapshots can keep the deleted content: the first nightly run at the current backup time after the retention ends, because the deletion runs then. With forever, there is no date.

Kioku does the deletion. Do not also keep an R2 lifecycle rule that expires `snapshots/`, because the rule would delete snapshots that you chose to keep longer. [Remove the old rule](#remove-the-old-lifecycle-rule) once.

### Remove the old lifecycle rule

A bucket can have the rule `Expire snapshots after 30 days` on the prefix `snapshots/`. Run these commands in `packages/worker/` to remove it. `cf r2 buckets lifecycle update` replaces all the rules of the bucket, so first read the current rules:

```sh
pnpm exec cf r2 buckets lifecycle get kioku-mirror
```

Then write the rules again without the snapshot rule. A bucket that has only the default rule and the snapshot rule keeps only the default rule:

```sh
pnpm exec cf r2 buckets lifecycle update kioku-mirror --rules '[
  {"id":"Default Multipart Abort Rule","enabled":true,"conditions":{},"abortMultipartUploadsTransition":{"condition":{"type":"Age","maxAge":604800}}}
]' --force
```

If `get` showed other rules, add them to the array too. Run `get` again to make sure that the snapshot rule is gone.

## GitHub backup

Kioku commits the vault in the export layout to the repository and branch that you set:

| Path | Content |
| --- | --- |
| `notes/<path>.md` | One file for each note, with any status, in the mirror format with frontmatter ([mirror-format.md](mirror-format.md)). These are the same files as in `kioku export`. |
| `kioku-manifest.json` | `format` (1) and `notes`: the `id`, `path`, `version` and `status` of each note, in ID order. |

Kioku owns only these paths. Other files in the repository, for example a README, stay as they are.

Each run makes at most one commit:

1. It gets an installation token for the one repository, with Contents write only. The token lasts one hour and is not stored or logged.
2. It reads the branch head and the files under `notes/`, and compares the Git blob SHA of each file with the vault.
3. It sends the new and changed files and the deletions in trees of about 2 MiB of text each, then one commit, then a fast-forward update of the branch. A run makes about eight GitHub requests for a small vault, and one more for each 2 MiB of changed text. It does not call GitHub once for each note.
4. When no file changed, it makes no commit.
5. When someone pushed to the branch after step 2, GitHub refuses the update. Kioku then starts once more on the new head. If the branch moves again, the run fails, and the next run tries again.

For an empty repository, the first run makes the branch with a commit of `kioku-manifest.json`, then commits the notes on top of it.

A deleted note goes out of the next commit, but the Git history keeps each version that Kioku committed. To remove a note from the history too, rewrite the history of the repository yourself. `memory_forget` names the repository in its residual copies.

Only one run happens at a time. The vault keeps a lock for the run. A second run during the first (for example **Back up now** during the nightly run) gets `409` and does nothing. A lock older than 15 minutes is from a run that stopped, and the next run takes it.

The Backups page shows the last run: the time, the result (`committed`, `unchanged` or `failed`), the number of changed files, the error of a failed run, and a link to the last commit.

The API (dashboard session):

| Route | Result |
| --- | --- |
| `GET /api/v1/backups` | `{ settings: { snapshot_retention_days, github: { repository, branch } \| null, backup_time, time_zone }, nightly: { next_run_at }, github: { set_up, running_since, last_run, last_commit } }`. `set_up` is `false` when the Worker has no App secrets. `next_run_at` is the tick of the next nightly run. |
| `PATCH /api/v1/backups` | Changes one or more of `snapshot_retention_days`, `github`, `backup_time` (`HH:MM` in steps of 15 minutes) and `time_zone` (an IANA name; the vault stores the name that `Intl` gives back, for example `UTC` for `utc`). `github: null` stops the GitHub backup. A new repository or branch clears the last run. |
| `POST /api/v1/backups/github` | Runs one backup now and returns `{ run }`. `409` when the backup is not set up, has no repository, or runs already. |

### Set up the GitHub backup

Kioku uses the GitHub App that you made for sign-in ([deploy.md](deploy.md#manual-steps), step 2). Sign-in does not change: Kioku uses the sign-in token only to read your user ID, and does not keep it.

1. **Make the repository.** A private repository is best, because it holds all of your notes. It can be empty:

   ```sh
   gh repo create <you>/kioku-backup --private
   ```

2. **Give the App the permission.** On GitHub, open Settings, Developer settings, GitHub Apps, your Kioku App, Edit, Permissions and events. Under Repository permissions, set **Contents** to **Read and write**. Leave all other permissions at No access (GitHub adds Metadata: Read-only by itself). Keep Webhook off. Select **Save changes**.

3. **Install the App on the repository.** On the App page, open Install App, select your account, select **Only select repositories**, and select the backup repository. If the App was already installed, GitHub asks you to accept the new permission: open the installation and accept it.

4. **Make a private key.** On the App page, open General. Write down the **App ID** at the top. Under Private keys, select **Generate a private key**. GitHub downloads a `.pem` file. Kioku reads this file as it is (PKCS#1), so you do not have to convert it.

5. **Store the two secrets** on the Worker. Run in `packages/worker/`:

   ```sh
   pnpm exec cf workers secrets update GITHUB_APP_ID --worker kioku --type secret_text --text '<App ID>'
   pnpm exec cf workers secrets update GITHUB_APP_PRIVATE_KEY --worker kioku --type secret_text --text "$(cat /path/to/your-app.private-key.pem)"
   ```

   Then delete the `.pem` file, or keep it offline. Do not put it in a repository or in a note.

6. **Choose the repository and branch** on the Backups page, for example `<you>/kioku-backup` and `main`, and select **Save**. Then select **Back up now**. The first commit appears in the repository.

The branch must let the App push: a branch rule that requires pull requests or status checks stops the backup. Use a branch without such rules.

The production config does not declare `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` (`packages/worker/cloudflare.config.ts`), for the same reason as `BREAK_GLASS_TOKEN`: a declared secret must exist before `cf deploy`. A secret that you set with `cf workers secrets update` stays on the Worker after later deploys. Without the two secrets, the Backups page says that backup to GitHub is not set up and lists these steps, and the nightly job skips the GitHub backup.

To rotate the key, generate a new key on the App page, store it with the same command, and then delete the old key on the App page. To stop the backup, select **Stop** on the Backups page. To turn the feature off, also delete the secrets:

```sh
pnpm exec cf workers secrets delete GITHUB_APP_ID --worker kioku
pnpm exec cf workers secrets delete GITHUB_APP_PRIVATE_KEY --worker kioku
```

### Errors

| Error on the Backups page | What to do |
| --- | --- |
| The GitHub App is not installed on `<repository>` | Do step 3 for that repository. |
| The GitHub App cannot write to `<repository>` | Do step 2, then accept the new permission on the installation. |
| The branch `<branch>` does not exist | Create the branch, or choose a branch that exists. An empty repository needs no branch. |
| Someone else pushed during the backup, two times | Wait for the next run, or select **Back up now** again. |
| `GITHUB_APP_PRIVATE_KEY is not a PEM private key` | Store the `.pem` file again with the command in step 5. |
