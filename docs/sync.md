# Git sync

Git sync connects one vault to one private GitHub repository. The sync goes in one direction: from Git to Kioku. You edit the Markdown files in the repository with any editor and push. GitHub sends each push to Kioku, and Kioku applies the changed files to the vault. An agent can read an edit as soon as Kioku has applied the push.

The repository is the source of truth for the files that it holds. Kioku never writes to the repository.

Sync uses the same GitHub App as sign-in. `kioku init` makes the App with the repository permission `contents: read`, the `push` event and an active webhook at `<origin>/api/sync/github`. You install the App only on the vault repositories, so the read access reaches only those repositories. Sign-in does not use the permission: the Worker drops your GitHub user token right after `GET /user`.

## What sync does

- **Push to Kioku.** Kioku applies each added, changed, renamed or deleted `.md` file in a push. A push gets to an agent a few seconds after it reaches GitHub. Pushes by bots, for example GitHub Actions, are applied too.
- **Git wins.** A changed file writes its note as a new version, also when the note changed in Kioku since the last sync. A deleted file archives its note.
- **Notes from Git are read-only in Kioku.** A note that came from a file in the repository changes only through Git. `memory_edit`, `memory_write` with `supersedes` or `supersede_topic`, `memory_forget` (archive and delete), the dashboard editor and the restore of an old version refuse it with the message `This note comes from Git. Change it in <owner>/<repo>/<path>.`. Read, search, context and the export work as for any note.
- **Notes from agents stay in Kioku.** A note that an agent writes in a synced vault is not written to the repository. Agents can change it as usual.
- **First run.** Before the first run, Kioku has no synced commit. The first run imports every note file of the branch head. `kioku sync init` starts it. An empty repository has nothing to import, and the first push starts the import.
- **Another repository.** When you point a vault that syncs at another repository or branch (`kioku sync init` with a new `--repo`), Kioku clears the sync state of the old repository: the synced commit, the file list and the issues. The notes of the old repository stay in the vault, and agents can change them again. The next run imports the new repository.
- **Catch-up.** Each night, Kioku compares the synced commit with the branch head. If they are different (for example, a webhook delivery was lost), Kioku applies the changes. **Sync now** in the dashboard starts the same run at once (`POST /api/v1/vaults/<vault>/sync/run`).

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
2. **Repository.** `gh repo view` checks the repository. If it does not exist, the command asks, then runs `gh repo create --private`. A public repository stops the command. In a repository that has commits, the branch must exist. The command writes nothing to the repository.
3. **GitHub App.** The command reads the secret names with `cf workers secrets list` and the sync setup with `GET <origin>/api/sync`. It does not make a new App.
   - **The Worker has the App secrets** `GITHUB_SYNC_APP_ID`, `GITHUB_SYNC_PRIVATE_KEY` and `GITHUB_SYNC_WEBHOOK_SECRET` (`kioku init` uploads them). The command uses that App. `GET <origin>/api/sync` names the App only when `GITHUB_SYNC_REPOS` is set too, so on the first run the command reads the App name after step 4.
   - **The Worker has `GITHUB_SYNC_REPOS`, but `GET <origin>/api/sync` reports no App** (an App secret is missing or not valid). The command stops and changes nothing, so the other vaults keep their entries in `GITHUB_SYNC_REPOS`.
   - **The Worker does not have the App secrets.** The sign-in App was made before it had sync permissions. The command prints these steps and stops. On GitHub, open **Settings**, **Developer settings**, **GitHub Apps**, select the App and select **Edit**:
     1. Page **Permissions & events**, **Repository permissions**: set **Contents** to **Read-only**.
     2. Same page, **Subscribe to events**: select **Push**. Select **Save changes**.
     3. Page **General**, **Webhook**: select **Active** and set the **Webhook URL** to `<origin>/api/sync/github`. Leave the secret empty. Select **Save changes**.
     4. Page **General**, **Private keys**: select **Generate a private key**. GitHub downloads a `.pem` file.
     5. If the App is installed somewhere already, accept the new permissions on the installation.

     Then run the command again with `--private-key-file <path of the .pem file>`. The command gets the client ID of the sign-in App from the redirect of `GET <origin>/login`. It signs an App JWT with that client ID as the issuer and requests `GET /app`. GitHub accepts the JWT only when the key belongs to the App. The answer gives the App ID and the name, and the command checks that the App can read contents and has the `push` event. Then it makes a new random webhook secret and sets it, with the webhook URL, through `PATCH /app/hook/config`. The command converts the key to PKCS#8 with `node:crypto`, because the Worker can import only PKCS#8. After the upload, delete the `.pem` file.
4. **Secrets.** The command uploads the secrets that change with `cf workers secrets bulk-edit --file <file>`. `GITHUB_SYNC_REPOS` is a JSON object from vault to `<owner>/<name>@<branch>`. The command adds the new vault to the vaults that `GET <origin>/api/sync` reports, so other vaults keep syncing. One repository syncs with one vault only: the command refuses a repository that another vault uses (on any branch), and the Worker turns sync off and logs an error when `GITHUB_SYNC_REPOS` has a repository twice. With `--private-key-file`, it also uploads the three App secrets. The upload is a JSON Merge Patch, so the other secrets on the Worker, such as `GITHUB_CLIENT_ID` and `COOKIE_SECRET`, stay as they are.
5. **Install.** The command prints `https://github.com/apps/<app>/installations/new`. Choose **Only select repositories** and select the vault repository. With `--private-key-file`, the command signs an App JWT and requests `GET /repos/<owner>/<name>/installation` every 3 seconds until GitHub answers. It stops after 15 minutes. Without it, the import step waits for the installation.
6. **Import.** `POST <origin>/api/sync/run?vault=<vault>` starts the first run. While the Worker answers `503`, or `409` with the status `disabled` or `not_installed` (the new secrets are not live yet, or the installation is not visible yet), the command tries again every 3 seconds. The Worker answers `202` when the run starts. The run imports the notes in the background. The dashboard shows the result.

You can run the command again after an error. Each step checks what exists and skips it. A new run applies only the files that changed.

To sync a second vault, run the command with the other vault and a second repository. It uses the same App. Add the second repository to the installation on the install page.

### Where secrets go

No secret goes in a command argument. The command writes the secrets to a JSON file with mode `0600` in a new temporary directory. `cf workers secrets bulk-edit --file` sends the file as the request body. The command deletes the directory after the upload, also when the upload fails. The secrets of one upload go into one new Worker version. The command replaces each secret in its output with `***`. `KIOKU_TOKEN` goes only into the `Authorization` header.

When one of the four secrets is missing on the Worker, sync is off, and agents can change every note. To stop sync, delete `GITHUB_SYNC_REPOS` with `cf workers secrets delete GITHUB_SYNC_REPOS --worker kioku`, and uninstall the App from the vault repositories on GitHub. Do not delete the App, because sign-in uses it too.

## Which files Kioku reads

- Kioku reads only `*.md` files. It ignores dot folders (`.obsidian/`, `.trash/`, `.git*`) and the root `README.md`.
- The file location is the note path. A `path` in the frontmatter has no effect. A path can have spaces, for example `Meeting notes.md`. A path cannot have the characters `\ : * ? " < > |`.
- A file can be a plain Markdown file or a file in the mirror format ([mirror-format.md](mirror-format.md)), such as a file from a vault export. Kioku applies the title, type, tags, topic key, pinned, other frontmatter properties and the body. Kioku owns `id`, `status`, `version`, `supersedes`, `superseded_by`, `source` and the timestamps, and it ignores your changes to them.
- Windows line ends (CRLF) are accepted.

Kioku skips a file and records a sync issue when the file does not parse or names a path that another note holds (`invalid`), is larger than 64 KB (`too_large`), is refused by the write rules, for example because it contains a secret (`rejected`), or has the content of a note that you deleted for good (`tombstoned`). The note stays as it is. The next push of a valid version of the file is applied.

## How a file finds its note

The sync state links each file path to its note. For a file that the sync state does not know, Kioku uses the first of these that exists:

1. The note with the `id` in the frontmatter of the file. While another file of the same note stays in the repository, the file is a copy, and it becomes a new note.
2. The note at the path of the file. This also takes over a note that an agent wrote at that path: Git wins.
3. A new note, with the source `{ "sync": "git", "file": "<path>.md" }`.

## Renames, deletes and files that come back

- **Rename or move a file.** Kioku changes the note path to the new file location. If you also changed the content, Kioku applies it in the same step. When GitHub does not see a rename (the content changed too much), a file with the `id` of the note still moves the note. A plain file without an `id` becomes a new note, and the old note is archived.
- **Delete a file.** Kioku archives the note as `Git sync`, with the commit in the reason. The archived note stays readable in Kioku and in the export, with all its versions. Kioku does not delete a note for good because of a Git change. The note no longer comes from Git, so agents can un-archive and change it.
- **Bring a file back.** A file that comes back in Git un-archives its note as a new version with the file's content: revert the delete in Git, or add a file again at the same path. A file of a superseded note is an `invalid` issue, and the content of a note that you deleted for good is refused (`tombstoned`).

The dashboard shows the sync status of each vault: the last synced commit, the time of the last run, the error of the last failed run, and the issues. `DELETE /api/v1/vaults/<vault>/sync/issues` clears the issues.

**Failed runs.** A failed run, for example during a GitHub outage, tries again after 10 seconds. Each next failure doubles the wait, up to 30 minutes. A push or **Sync now** runs at once. When GitHub answers 401 or 404, Kioku also gets a new installation token for the next run. A 404 for the branch counts as "no branch" only when the repository answers, so a repository that the App cannot reach is an error, not a successful run. One run uses at most 50 subrequests (the limit of the Workers Free plan). A large push continues in the next run, which starts at once.

## Git history keeps everything

Git keeps each version of each file in the history of the repository and in every clone.

- **Forget.** To forget a note from Git, delete its file in Git first: Kioku archives the note. Then you can delete the note for good in Kioku. Kioku cannot remove the content from the Git history or from the clones. The forget result names the Git history as a copy that Kioku cannot remove. To remove the content, rewrite the history yourself and then delete the old clones.
- **Secrets.** Kioku refuses a file that contains a secret, but the push already put the secret on GitHub. Rotate the secret at once. Removing the file is not enough.
- Keep the repository private. Anyone who can read it can read the vault.
