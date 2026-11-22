# Git sync with Obsidian

Git sync connects one vault to one private GitHub repository. You open the repository as an Obsidian vault, edit notes in Obsidian, and the Obsidian Git plugin pushes your edits. GitHub sends each push to Kioku, and Kioku applies the changed notes through the same write path as an agent. An agent can read the edit as soon as Kioku has applied the push.

Sync uses the same GitHub App as sign-in. `kioku init` makes the App with the repository permission `contents: write`, the `push` event and an active webhook at `<origin>/api/sync/github`. You install the App only on the vault repositories, so the write access reaches only those repositories. Sign-in does not use the permission: the Worker drops your GitHub user token right after `GET /user`.

## What sync does

- **Obsidian to Kioku.** Kioku applies each added, changed, renamed or deleted `.md` file in a push. A push gets to an agent a few seconds after it reaches GitHub.
- **Kioku to Obsidian.** After a note changes in Kioku, Kioku waits about 2 seconds and then writes all the notes that changed in that time in one commit, as the App's bot. An active note goes to `<path>.md`. A renamed note goes to its new path, and Kioku deletes the old file. Kioku deletes the file of a superseded, archived or deleted note. Obsidian gets the commit at its next pull.
- **No loop.** Kioku does not write your edit back to Git after it applies it, so your next pull has nothing to merge. Kioku also knows its own commits and does not apply them again, also when GitHub moved the branch but its answer to Kioku was lost. The webhook ignores the pushes of the App's own bot. A push by another bot, for example GitHub Actions, is applied as a push by you. The `version` and `updated_at` in the file can thus be older than the note in Kioku. That is correct: Kioku keeps the version check in its sync state, not in the file.
- **One seed commit.** `kioku sync init` writes all active notes of the vault to the repository in one commit. Superseded and archived notes are not in the repository. The export zip and the nightly snapshot keep them. A note that changes while the seed runs can be missing from the seed commit. The next catch-up writes it.
- **Another repository.** When you point a vault that syncs at another repository or branch (`kioku sync init` with a new `--repo`), Kioku clears the sync state of the old repository: the synced commit, the file list, the waiting notes and the issues. The seed step then writes the vault to the new repository.
- **Catch-up.** Each night, Kioku compares the last synced commit with the branch head. If they are different (for example, a webhook delivery was lost), Kioku imports the push. Then Kioku compares each note of the vault with its sync state, and adds each note that Git does not have in its current version to the next commit: an active note with no file, an older file or a file at an other path, and a superseded, archived or deleted note that still has a file. This repairs a change that did not get to Git, for example because the notify after the commit failed. Kioku compares 500 notes in each run and continues in the next run until it has compared all notes, and when it adds notes, it logs a warning with their number (`git sync catch-up found notes that Git did not have`). Then Kioku writes the notes that wait. **Sync now** in the dashboard starts the same run at once (`POST /api/v1/vaults/<vault>/sync/run`).

## Set up

You need:

- Kioku deployed with `kioku init` ([cli.md](cli.md)), and a Kioku checkout with `pnpm install` done.
- `cf` signed in (`pnpm --dir packages/worker exec cf auth login`) and the GitHub CLI signed in (`gh auth login`).
- A personal access token with the `memory:admin` scope and the vault ([tokens.md](tokens.md)).

Run this from the root of the checkout:

```sh
KIOKU_TOKEN=kioku_pat_... pnpm kioku sync init --vault personal --repo <you>/kioku-vault-personal
```

| Flag | Effect |
| --- | --- |
| `--vault <name>` | The vault to sync. Required. |
| `--repo <owner>/<name>` | The GitHub repository. Required. It must be private. |
| `--branch <name>` | The branch to sync. The default is `main`. |
| `--origin <origin>` | The public origin of Kioku. Without it, the command asks and offers the `workers.dev` URL. |
| `--account <id>` | The Cloudflare account. Without it, the command asks when `cf` can reach more than one account. |
| `--private-key-file <path>` | A private key (`.pem`) of the sign-in App. You need it only when the Worker does not have the App secrets, which is the case for a Kioku that `kioku init` set up before sign-in and sync used one App. See step 3. |
| `--dry-run` | Runs only the read-only commands. Each command that changes something is printed or runs with `cf --dry-run`. No secret is printed. |
| `--yes` | Uses the default answers and asks no questions. With `--yes`, the command creates a missing repository, and it does not replace the repository of a vault that syncs already. |

The steps:

1. **Account.** The same as `kioku init`: `cf auth whoami`, then the public origin. Then `GET <origin>/api/health` lists the vaults of the Worker, and the command stops if `--vault` is not one of them.
2. **Repository.** `gh repo view` checks the repository. If it does not exist, the command asks, then runs `gh repo create --private`. A public repository stops the command. A new or empty repository gets one commit with a `.gitignore` that excludes `.obsidian/workspace*.json`. In a repository that has commits, the branch must exist.
3. **GitHub App.** The command reads the secret names with `cf workers secrets list` and the sync setup with `GET <origin>/api/sync`. It does not make a new App.
   - **The Worker has the App secrets** `GITHUB_SYNC_APP_ID`, `GITHUB_SYNC_PRIVATE_KEY` and `GITHUB_SYNC_WEBHOOK_SECRET` (`kioku init` uploads them). The command uses that App. `GET <origin>/api/sync` names the App only when `GITHUB_SYNC_REPOS` is set too, so on the first run the command reads the App name after step 4.
   - **The Worker has `GITHUB_SYNC_REPOS`, but `GET <origin>/api/sync` reports no App** (an App secret is missing or not valid). The command stops and changes nothing, so the other vaults keep their entries in `GITHUB_SYNC_REPOS`.
   - **The Worker does not have the App secrets.** The sign-in App was made before it had sync permissions. The command prints these steps and stops. On GitHub, open **Settings**, **Developer settings**, **GitHub Apps**, select the App and select **Edit**:
     1. Page **Permissions & events**, **Repository permissions**: set **Contents** to **Read and write**.
     2. Same page, **Subscribe to events**: select **Push**. Select **Save changes**.
     3. Page **General**, **Webhook**: select **Active** and set the **Webhook URL** to `<origin>/api/sync/github`. Leave the secret empty. Select **Save changes**.
     4. Page **General**, **Private keys**: select **Generate a private key**. GitHub downloads a `.pem` file.
     5. If the App is installed somewhere already, accept the new permissions on the installation.

     Then run the command again with `--private-key-file <path of the .pem file>`. The command gets the client ID of the sign-in App from the redirect of `GET <origin>/login`. It signs an App JWT with that client ID as the issuer and requests `GET /app`. GitHub accepts the JWT only when the key belongs to the App. The answer gives the App ID and the name, and the command checks the `contents: write` permission and the `push` event. Then it makes a new random webhook secret and sets it, with the webhook URL, through `PATCH /app/hook/config`. The command converts the key to PKCS#8 with `node:crypto`, because the Worker can import only PKCS#8. After the upload, delete the `.pem` file.
4. **Secrets.** The command uploads the secrets that change with `cf workers secrets bulk-edit --file <file>`. `GITHUB_SYNC_REPOS` is a JSON object from vault to `<owner>/<name>@<branch>`. The command adds the new vault to the vaults that `GET <origin>/api/sync` reports, so other vaults keep syncing. One repository syncs with one vault only: the command refuses a repository that another vault uses (on any branch), and the Worker turns sync off and logs an error when `GITHUB_SYNC_REPOS` has a repository twice. With `--private-key-file`, it also uploads the three App secrets. The upload is a JSON Merge Patch, so the other secrets on the Worker, such as `GITHUB_CLIENT_ID` and `COOKIE_SECRET`, stay as they are.
5. **Install.** The command prints `https://github.com/apps/<app>/installations/new`. Choose **Only select repositories** and select the vault repository. With `--private-key-file`, the command signs an App JWT and requests `GET /repos/<owner>/<name>/installation` every 3 seconds until GitHub answers. It stops after 15 minutes. Without it, the seed step waits for the installation.
6. **Seed.** `POST <origin>/api/sync/seed?vault=<vault>` writes the seed commit. While the Worker answers `503`, or `409` with the status `disabled` or `not_installed` (the new secrets are not live yet, or the installation is not visible yet), the command tries again every 3 seconds. A repeated seed answers the same `seeded` result, so a rerun succeeds. `not_empty` stops the command with the message from the Worker.

You can run the command again after an error. Each step checks what exists and skips it. The seed is safe to run again.

To sync a second vault, run the command with the other vault and a second repository. It uses the same App. Add the second repository to the installation on the install page.

### Where secrets go

No secret goes in a command argument. The command writes the secrets to a JSON file with mode `0600` in a new temporary directory. `cf workers secrets bulk-edit --file` sends the file as the request body. The command deletes the directory after the upload, also when the upload fails. The secrets of one upload go into one new Worker version. The command replaces each secret in its output with `***`. `KIOKU_TOKEN` goes only into the `Authorization` header.

When one of the four secrets is missing on the Worker, sync is off. To stop sync, delete `GITHUB_SYNC_REPOS` with `cf workers secrets delete GITHUB_SYNC_REPOS --worker kioku`, and uninstall the App from the vault repositories on GitHub. Do not delete the App, because sign-in uses it too.

## Set up Obsidian

1. Clone the repository. The repository root is the vault folder: `git clone https://github.com/<you>/kioku-vault-personal.git`. Use your own GitHub credential for Git. It is separate from the Kioku GitHub App.
2. In Obsidian, select **Open folder as vault** and select the clone.
3. Install the community plugin **Git** (Obsidian Git) and turn it on.
4. In the plugin settings, page **Automatic**, set **Auto commit-and-sync interval (minutes)** to `1` and **Auto pull interval (minutes)** to `1`.
5. On page **Sync**, turn on **Pull on startup**.
6. Make sure that `.gitignore` has the line `.obsidian/workspace*.json`. A repository that `kioku sync init` made has it. Obsidian changes these files each time that you move a pane, and they make conflicts between devices.

Do these steps on each device.

**Timing.** The plugin waits at least 1 minute before an automatic commit-and-sync. An edit gets to Kioku about a minute after you stop typing. To send an edit at once, run the command **Git: Commit-and-sync**.

## Which files Kioku reads

- Kioku reads only `*.md` files. It ignores dot folders (`.obsidian/`, `.trash/`, `.git*`) and conflict copies (`*.conflict-*.md`), and it never changes them.
- The file location is the note path. A `path` in the frontmatter has no effect. A path can have spaces, for example `Meeting notes.md`. A path cannot have the characters `\ : * ? " < > |`.
- The file uses the mirror format ([mirror-format.md](mirror-format.md)). Kioku applies the title, type, tags, topic key, pinned, other frontmatter properties and the body. Kioku owns `id`, `status`, `version`, `supersedes`, `superseded_by`, `source` and the timestamps, and it ignores your changes to them.
- A new file without an `id` becomes a new note.
- Windows line ends (CRLF) are accepted.
- Kioku does not write a note to Git when Kioku would not read the file back: the path `README`, a folder or file name that starts with `.`, or a conflict copy name. Kioku records an `invalid` sync issue for the note. Move the note to another path to sync it.

Kioku skips a file and records a sync issue when the file does not parse (`invalid`), is larger than 64 KB (`too_large`), is refused by the write rules, for example because it contains a secret (`rejected`), or has the content of a note that you deleted for good (`tombstoned`). The next push of a valid version of the file is applied. If the note changes in Kioku first, the next Kioku commit writes the note to its file. For an `invalid`, `too_large` or `tombstoned` file, that commit also saves your file as a conflict copy, and the issue changes to `conflict` and names the copy. A `rejected` file gets no copy: Kioku writes over it, so the secret leaves the current files. The secret stays in the Git history.

## Renames, deletes and conflicts

- **Rename or move a file.** Kioku changes the note path to the new file location. If you also changed the content, Kioku applies it in the same step.
- **Delete a file.** Kioku archives the note as `Git sync`, with the commit in the reason. The archived note stays readable in Kioku and in the export, with all its versions. Kioku does not delete a note for good because of a Git change. If the note also changed in Kioku after the last sync of the file, Kioku still archives it and records a `conflict` sync issue. Un-archive the note to keep the Kioku change. A note that is superseded or archived already keeps its status.
- **Bring a file back.** A file that comes back in Git un-archives its note: revert the delete in Git, or add a file again at the same path. Kioku makes the note active again with the file's content as one new version. Kioku does not write the file back. If the note changed in Kioku after the delete archived it, you get a conflict copy and the note stays archived. If the note was archived in Kioku (by an agent or in the dashboard) and its file was removed from Git, a file that you add again is applied without a version check, because you added it on purpose, and the note's history says so. If the file is still in Git because your Obsidian did not pull the removal yet, your edit of it is a conflict: you get a conflict copy and the note stays archived. A superseded note does not come back this way (you get a conflict copy), and the content of a note that you deleted for good is refused (`tombstoned`). You can also select **Unarchive** on the note in the dashboard (set the status filter to `archived`), and the next Kioku commit writes the file back. An agent can do the same with `memory_forget` and `mode: "unarchive"`.
- **Copy a file.** A copy of a note file, for example with **Make a copy** in Obsidian, has the same `id` as the original. While the original file stays, the copy becomes a new note, and the original note does not change. A new file with the `id` of a note moves the note only when the same push removes the note's file.
- **New file.** A new file without an `id` becomes a new note. Kioku does not write the file back: the sync state links the file path to the note, so you can keep editing the file at once, and your next pull has nothing to merge. Kioku adds the full frontmatter, with the `id`, the next time the note changes in Kioku.
- **Conflict.** A conflict occurs when a note changed in Kioku and you also edited its file before your Obsidian pulled the change. Kioku keeps its own version of the note. In one commit, it saves your file as `<path>.conflict-<UTC yyyymmddThhmmss>.md` (with `-2`, `-3` and so on when two conflicts of one file wait for the same commit in the same second) and writes the current note to `<path>.md`. It records a `conflict` sync issue. Copy your change from the conflict copy into the note, then delete the conflict copy. Kioku ignores conflict copies.
- **Push during a Kioku commit.** If you push while Kioku makes a commit, GitHub refuses Kioku's commit. Kioku then imports your push first and makes its commit again on top of it. Nothing is lost: a change on both sides becomes a conflict copy.

The dashboard shows the sync status of each vault: the last synced commit, the time of the last run, the error of the last failed run, the number of notes that wait for a commit, and the issues. `DELETE /api/v1/vaults/<vault>/sync/issues` clears the issues.

**Failed runs.** A failed run, for example during a GitHub outage, keeps its work and tries again after 10 seconds. Each next failure doubles the wait, up to 30 minutes. A push or **Sync now** runs at once. When GitHub answers 401 or 404, Kioku also gets a new installation token for the next run. A 404 for the branch counts as "no branch" only when the repository answers, so a repository that the App cannot reach is an error, not a successful run.

## Git history keeps everything

Git keeps each version of each file in the history of the repository and in every clone.

- **Forget.** When you forget a note with sync on, Kioku cannot remove the content from the Git history or from the clones on your devices. The forget result names the Git history as a copy that Kioku cannot remove. To remove the content, rewrite the history yourself and then delete the old clones.
- **Secrets.** Kioku refuses a file that contains a secret, but the push already put the secret on GitHub. Rotate the secret at once. Removing the file is not enough.
- Keep the repository private. Anyone who can read it can read the vault.
