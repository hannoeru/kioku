# Git sync with Obsidian

Git sync connects one vault to one private GitHub repository. You open the repository as an Obsidian vault, edit notes in Obsidian, and the Obsidian Git plugin pushes your edits. GitHub sends each push to Kioku, and Kioku applies the changed notes through the same write path as an agent. An agent can read the edit as soon as Kioku has applied the push.

Sync uses the same GitHub App as sign-in. `kioku init` makes the App with the repository permission `contents: write`, the `push` event and an active webhook at `<origin>/api/sync/github`. You install the App only on the vault repositories, so the write access reaches only those repositories. Sign-in does not use the permission: the Worker drops your GitHub user token right after `GET /user`.

## What sync does in this release

- **Obsidian to Kioku.** Kioku applies each added or changed `.md` file in a push.
- **One seed commit.** `kioku sync init` writes all active notes of the vault to the repository in one commit. Superseded and archived notes are not in the repository. The export zip and the nightly snapshot keep them.
- **Kioku to Obsidian: not yet.** A note that an agent writes or edits after the seed does not go to the repository. If you then edit the same note in Obsidian, Kioku does not apply your file. It keeps the note as it is and records a sync issue of type `conflict`.
- **Renames and deletes: not yet.** Kioku does not archive a note when you delete its file, and it does not handle a renamed file yet. Rename and forget notes in Kioku, not in Obsidian.

## Set up

You need:

- Kioku deployed with `kioku init` ([cli.md](cli.md)), and a Kioku checkout with `pnpm install` done.
- `cf` signed in (`pnpm --dir worker exec cf auth login`) and the GitHub CLI signed in (`gh auth login`).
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

1. **Account.** The same as `kioku init`: `cf auth whoami`, then the public origin.
2. **Repository.** `gh repo view` checks the repository. If it does not exist, the command asks, then runs `gh repo create --private`. A public repository stops the command. A new or empty repository gets one commit with a `.gitignore` that excludes `.obsidian/workspace*.json`. In a repository that has commits, the branch must exist.
3. **GitHub App.** The command reads the secret names with `cf workers secrets list` and the sync setup with `GET <origin>/api/sync`. It does not make a new App.
   - **The Worker has the App secrets** `GITHUB_SYNC_APP_ID`, `GITHUB_SYNC_PRIVATE_KEY` and `GITHUB_SYNC_WEBHOOK_SECRET` (`kioku init` uploads them). The command uses that App. `GET <origin>/api/sync` names the App only when `GITHUB_SYNC_REPOS` is set too, so on the first run the command reads the App name after step 4.
   - **The Worker does not have the App secrets.** The sign-in App was made before it had sync permissions. The command prints these steps and stops. On GitHub, open **Settings**, **Developer settings**, **GitHub Apps**, select the App and select **Edit**:
     1. Page **Permissions & events**, **Repository permissions**: set **Contents** to **Read and write**.
     2. Same page, **Subscribe to events**: select **Push**. Select **Save changes**.
     3. Page **General**, **Webhook**: select **Active** and set the **Webhook URL** to `<origin>/api/sync/github`. Leave the secret empty. Select **Save changes**.
     4. Page **General**, **Private keys**: select **Generate a private key**. GitHub downloads a `.pem` file.
     5. If the App is installed somewhere already, accept the new permissions on the installation.

     Then run the command again with `--private-key-file <path of the .pem file>`. The command gets the client ID of the sign-in App from the redirect of `GET <origin>/login`. It signs an App JWT with that client ID as the issuer and requests `GET /app`. GitHub accepts the JWT only when the key belongs to the App. The answer gives the App ID and the name, and the command checks the `contents: write` permission and the `push` event. Then it makes a new random webhook secret and sets it, with the webhook URL, through `PATCH /app/hook/config`. The command converts the key to PKCS#8 with `node:crypto`, because the Worker can import only PKCS#8. After the upload, delete the `.pem` file.
4. **Secrets.** The command uploads the secrets that change with `cf workers secrets bulk-edit --file <file>`. `GITHUB_SYNC_REPOS` is a JSON object from vault to `<owner>/<name>@<branch>`. The command adds the new vault to the vaults that `GET <origin>/api/sync` reports, so other vaults keep syncing. With `--private-key-file`, it also uploads the three App secrets. The upload is a JSON Merge Patch, so the other secrets on the Worker, such as `GITHUB_CLIENT_ID` and `COOKIE_SECRET`, stay as they are.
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

Kioku skips a file and records a sync issue when the file does not parse (`invalid`), is larger than 64 KB (`too_large`), is refused by the write rules, for example because it contains a secret (`rejected`), or has the content of a note that you deleted for good (`tombstoned`). Kioku does not write over a skipped file. The next push of a valid version of the file is applied.

## Deletes and conflicts

- **Delete or rename a file.** In this release, a deleted file does not archive its note, and a renamed file is not handled. To move, archive or delete a note, use the dashboard or an agent.
- **Conflict.** When a note changed in Kioku after the seed and you also edit it in Obsidian, Kioku keeps its own version and records a `conflict` sync issue. Your file stays in the repository as you wrote it. To apply your edit, copy it into the note in the dashboard.

## Git history keeps everything

Git keeps each version of each file in the history of the repository and in every clone.

- **Forget.** When you forget a note with sync on, Kioku cannot remove the content from the Git history or from the clones on your devices. The forget result names the Git history as a copy that Kioku cannot remove. To remove the content, rewrite the history yourself and then delete the old clones.
- **Secrets.** Kioku refuses a file that contains a secret, but the push already put the secret on GitHub. Rotate the secret at once. Removing the file is not enough.
- Keep the repository private. Anyone who can read it can read the vault.
