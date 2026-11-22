# Spike M4: Git sync with Obsidian

> **Decision changed (2026-11-22).** The owner chose one GitHub App for sign-in and for Git sync. This replaces the fixed decision "the sign-in App has no permissions" and the "second GitHub App" recommendation below. The one App has the repository permission `contents: write`, the `push` event and an active webhook at `<origin>/api/sync/github`. It is installed only on the vault repositories, so the write access reaches only those. The Worker still drops the GitHub user token right after `GET /user`. The Worker secret names do not change. `kioku init` uploads the App ID, the private key and the webhook secret, and `kioku sync init` makes no App. [docs/sync.md](../sync.md) describes the current setup. The rest of this page is the research as it was done.

The M4 exit criterion is: edit a note in Obsidian, and an agent sees the change within a minute. The design says that Kioku pushes Markdown to a Git remote (Cloudflare Artifacts or GitHub), a webhook imports the changed files through the same write path with version checks, and Kioku changes go back out. This spike decides how to do that.

Each claim has a source link or a label. **Measured** means that this spike observed it. **Inferred** means that it follows from cited sources but nobody observed it. **Guess** means that no source supports it yet. The research ran on 2026-11-22.

## Result

Use **GitHub** as the first sync remote, with a **second GitHub App** that has `contents: write` on one private repository. One Durable Object for each vault, `GitSync`, does both directions in sequence. The vault DO stays the source of truth.

The reasons, in order of weight:

1. A Worker reads and writes GitHub with plain `fetch` calls to the REST API. Kioku needs no new dependency. Artifacts can write only through Git itself, so Kioku would need `isomorphic-git`, which is not in the stack ([Artifacts isomorphic-git guide](https://developers.cloudflare.com/artifacts/examples/isomorphic-git/)).
2. You can test the GitHub path fully on a local machine. The local Artifacts simulator does not send the `pushed` event, so the Artifacts import trigger cannot run in tests (measured, see [Prototype](#prototype)).
3. Artifacts is in open beta, works only on the Workers Paid plan, and bills each fetch. An Obsidian client that pulls every minute makes about 43,200 fetches in 30 days. That is more than the 10,000 free operations (inferred, see [Artifacts](#cloudflare-artifacts)). Kioku still supports the Workers Free plan (README, Deploy).
4. The Obsidian Git plugin, the owner's Git setup and most open-source users already authenticate to GitHub.

The loop can meet one minute only when you start the clock at the push. The Obsidian Git plugin waits at least 1 minute before an automatic commit-and-sync. Thus an automatic sync gives about 65 seconds in the worst case. A manual "Commit-and-sync" (one hotkey) gives a few seconds. See [Latency](#latency).

## Cloudflare Artifacts

**Status.** Open beta since 2026-10-01, only on Workers Paid ([changelog](https://developers.cloudflare.com/artifacts/platform/changelog/)). Billing started on 2026-11-19 ([pricing](https://developers.cloudflare.com/artifacts/platform/pricing/)). `cf artifacts namespaces list` on the owner's account returned `[]` without an error (measured). The account can reach the API but has no namespace.

**Limits** ([limits](https://developers.cloudflare.com/artifacts/platform/limits/)):

| Item | Limit |
| --- | --- |
| Storage per repository | 1 GB for repositories made on or after 2026-09-29 |
| Push size | 64 MiB, 50,000 objects |
| File size | 32 MiB |
| Git requests | 2,000 per 10 seconds per repository |

A Kioku vault is small (64 KB body cap per note), so these limits do not apply in practice.

**Pricing** ([pricing](https://developers.cloudflare.com/artifacts/platform/pricing/)). The first 10,000 operations each month are free, then $0.15 per 1,000. The first 1 GB-month of storage is free, then $0.50 per GB-month. "Pulls (including Git clones and fetches), pushes, creates, forks, and deletes each count as 1 operation." Reads of files, trees and commits count at 100:1. A per-repository charge is announced but not started.

- One Obsidian client that pulls every minute: 30 × 24 × 60 = 43,200 fetches. (43,200 − 10,000) / 1,000 × $0.15 ≈ **$5 a month for each device**. Inferred. The page does not say whether a fetch that finds no change is billed. That part is a guess.
- GitHub private repositories, webhooks and API calls cost nothing for this use.

**How a Worker reads a repository.** The binding (`env.ARTIFACTS`) gives `get(name)`, then `log`, `readCommit`, `readTree`, `readBlob` and `readFile({ ref, path })` on the repository handle ([Workers binding](https://developers.cloudflare.com/artifacts/api/workers-binding/)). There is no diff call, so Kioku would walk trees and compare blob SHAs itself. In the prototype, `readFile` returned a file at once after a native `git push` (measured).

**How a Worker writes a repository.** The binding has no write call. The Worker mints a repository token (`repo.createToken('write', ttl)`) and pushes with `isomorphic-git` and an in-memory file system ([isomorphic-git guide](https://developers.cloudflare.com/artifacts/examples/isomorphic-git/)). In the prototype, a shallow clone, one commit and a push from `wrangler dev` took 286 to 310 ms (3 runs, measured on loopback, so it says nothing about production latency).

**Push events.** Artifacts sends `cf.artifacts.repo.pushed` with `ref`, `before`, `after` and up to a limit of commit summaries ([event subscriptions](https://developers.cloudflare.com/artifacts/guides/event-subscriptions/)). In configuration, only a Workflow can be the target. The `cf` config type says "Only Artifacts events are currently supported" for `exports.workflow({ events })`, and `bindings.artifacts({ namespace })` exists (`@cloudflare/config` 1.0.0-rc.1 types in `node_modules`). The Wrangler schema allows `triggers.events[].targets[].type` = `"workflow"` only (`wrangler` 4.166.0 `config-schema.json`). Kioku has no Workflow today. The documentation gives no delivery latency for these events, and this spike did not measure one.

**Local simulator.** The simulator does not send `pushed` events. A native `git push` to the local repository started no Workflow instance (measured: the local Workflows explorer showed 0 instances after 20 seconds). The miniflare 4.166.0 source sends only the `created`, `imported`, `deleted`, `token.created` and `token.revoked` events (`miniflare/dist/src/workers/artifacts/binding.worker.js`). The changelog for 2026-11-16 lists the same set.

**Desktop Git client authentication.** Git uses a repository-scoped token. Use it as a Bearer header or as the password in HTTP Basic auth with any username. Tokens have a `read` or `write` scope ([Git protocol](https://developers.cloudflare.com/artifacts/api/git-protocol/)). The time to live is 60 seconds to 1 year, and the default is 24 hours ([REST API](https://developers.cloudflare.com/artifacts/api/rest-api/)). The Obsidian Git plugin uses native Git and the system credential helper on desktop ([plugin Authentication docs](https://github.com/Vinzent03/obsidian-git/blob/master/docs/Authentication.md)), so the token goes in as the password. A native `git clone` and `git push` with `http://x:<token secret>@…` worked against the simulator (measured). The owner must replace the token at least once a year. Kioku could mint it from the dashboard, because the binding can call `createToken`.

## GitHub

### Receive push webhooks

- GitHub signs each delivery with HMAC-SHA256 of the raw body in `X-Hub-Signature-256: sha256=<hex>` ([validating deliveries](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)). In Workers, `crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' })` and then `crypto.subtle.verify` checks it in constant time. A Node WebCrypto prototype accepted a valid signature and refused a changed body (measured).
- The Worker must answer with 2xx within 10 seconds ([best practices](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks)). So the route verifies the signature, gives the `after` SHA to the `GitSync` DO, and returns `202`. The DO does the work in an alarm.
- GitHub does not redeliver a failed delivery by itself. A person can redeliver deliveries from the last 3 days ([redelivering](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks)). Thus Kioku must not depend on each delivery. The DO compares the last synced commit with the new head, so the next push or the nightly job covers a lost delivery.
- The `push` payload has up to 2048 commits ([push event](https://docs.github.com/en/webhooks/webhook-events-and-payloads#push)). Kioku does not use the commit list. It calls `GET /repos/{owner}/{repo}/compare/{base}...{head}`. That call gives up to 300 changed files with `added`, `modified`, `removed` or `renamed` and `previous_filename` ([compare](https://docs.github.com/en/rest/commits/commits#compare-two-commits)). When there are more files, Kioku walks the full tree.
- A GitHub App gets `push` events when it has at least read access to Contents ([push event](https://docs.github.com/en/webhooks/webhook-events-and-payloads#push)).

### Write Kioku changes back

Use the Git Data API, not the Contents API. The Contents API makes one commit for each file. The Git Data API makes one commit for a batch:

1. `GET /repos/{o}/{r}/git/ref/heads/main` gives the head commit.
2. `POST /repos/{o}/{r}/git/trees` with `base_tree` = the head tree. Each entry has `content` (GitHub writes the blob), or `sha: null` to delete the file ([trees](https://docs.github.com/en/rest/git/trees#create-a-tree)). Files that Kioku does not touch, such as `.obsidian/`, stay as they are.
3. `POST /repos/{o}/{r}/git/commits` with the new tree and the head as the parent.
4. `PATCH /repos/{o}/{r}/git/refs/heads/main` without `force`. GitHub refuses an update that is not a fast-forward ([refs](https://docs.github.com/en/rest/git/refs#update-a-reference)). Then the DO first imports the new head and after that tries again.

That is 4 requests for each batch. The secondary rate limit allows about 80 content-creating requests each minute and 500 each hour ([rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)). Thus the DO must batch changes. One commit every few seconds at most is safe.

The Workers Free plan allows 50 subrequests for each invocation, and Paid allows 10,000 ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/)). On Free, the DO must do a large import (one blob fetch for each file) in pages across several alarms.

### The sync credential: second GitHub App or fine-grained PAT

The sign-in GitHub App keeps no permissions (fixed decision). The sync credential is separate.

| | Second GitHub App (`contents: write`, one repository) | Fine-grained PAT (one repository, `contents: write`) |
| --- | --- | --- |
| What the Worker stores | App ID, private key, webhook secret | The PAT, a webhook secret |
| Token lifetime | Installation tokens expire after 1 hour ([installation token](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app)). The Worker mints them from a JWT that lasts at most 10 minutes and is signed with RS256 ([JWT](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app)). The private key does not expire. | 1 to 366 days, or no expiry. GitHub removes a token that nobody used for a year ([managing PATs](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)). |
| Rotation | Make a new private key, update the secret, delete the old key ([private keys](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps)). Not forced. | Forced at expiry. Sync stops without a warning when the token expires. |
| Scope | Permissions of the App, limited to the repositories where it is installed | The permissions and the repositories that the owner selects |
| Webhook | Part of the App (`hook_attributes`, `default_events: ["push"]`). The manifest flow gives the webhook secret ([manifest](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest)). | A separate repository webhook. `kioku init` must make it, for example with `gh api`, and generate the secret. |
| Commit author | `<app>[bot]`. Echo detection can use the `sender`. | The owner. Kioku commits look the same as Obsidian commits. |
| Setup in `kioku init` | The same manifest flow as the sign-in App (`packages/cli/src/github-app.ts`), with permissions and an active hook. Then the owner installs the App on one repository in the browser. The manifest steps must finish within 1 hour. | The owner opens a pre-filled URL (`/settings/personal-access-tokens/new?contents=write&expires_in=…`), selects the repository, and pastes the token. The repository cannot be pre-filled. |
| Worker code | JWT signing and a token cache (about 60 lines, WebCrypto only) | None |

Recommendation: **the second GitHub App**. The credential does not expire, the webhook comes with it, the bot author makes echo commits easy to see, and `kioku init` already has the manifest flow.

GitHub gives the private key in PKCS#1 format ([private keys](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps)). WebCrypto imports only PKCS#8 for RSA private keys. In the prototype, `importKey('pkcs8', <PKCS#1 DER>)` failed with "Invalid keyData". After `crypto.createPrivateKey(pem).export({ type: 'pkcs8' })` in Node, `crypto.subtle.sign('RSASSA-PKCS1-v1_5')` made a JWT that the original public key verified (measured). So `kioku init` converts the key once before it uploads the secret, and the Worker imports only PKCS#8.

## Data model

### Repository layout

- **One repository for each vault.** The files are `<path>.md` at the repository root, in the mirror file format (`renderNote`, [mirror-format.md](../mirror-format.md)). The repository root is the Obsidian vault folder. GitHub App installations and Artifacts tokens are scoped to a repository, so one repository for each vault also gives the vault boundary for free. The R2 key prefix `notes/<vault>/` is not used in the repository. With the prefix, every Obsidian vault would start with two empty folder levels.
- **Only active notes are in the repository.** Superseded and archived notes are history. The export zip and the nightly snapshot keep them, so the repository does not have to. This rule also makes deletes simple (see [Rules](#rules)).
- **Ignored paths.** Kioku reads only `*.md` files. It ignores dot folders (`.obsidian/`, `.trash/`, `.git*`) and conflict copies (`*.conflict-*.md`). It never changes an ignored file.

`parseNoteFile` reads what Obsidian writes. A file with Obsidian's block-style lists (`tags:\n  - a`), an unquoted date in `source`, and an added `aliases` property parsed. The new property went to `extra_frontmatter` (measured, `node` with the real `packages/worker/src/markdown/note.ts`). The parser refuses CRLF line ends. A Windows client with `core.autocrlf=false` can commit CRLF, so sync converts `\r\n` to `\n` before it parses.

`notePathSchema` refuses whitespace in a path, but Obsidian file names often have spaces ("Meeting notes.md"). If Kioku changed the name to a slug, the file would move under the user, and Obsidian `[[Meeting notes]]` links that use the file name would break. Proposal: allow spaces in paths, and keep the other rules. The owner must decide (see [Owner decisions](#owner-decisions)).

### Sync state

The `GitSync` DO (one for each vault, SQLite) keeps:

- `synced_commit`: the commit SHA that both sides agree on.
- `files`: one row for each note in the repository, with `note_id`, `path`, `version` and `blob_sha`. The row says "the blob at this path is this note at this version."

Kioku can calculate a blob SHA itself: SHA-1 of `blob <byte length>\0<content>`. WebCrypto supports SHA-1. So Kioku records the blob SHA of each file that it writes, and it never reads its own files back.

### Rules

Inbound: for each changed `.md` file between `synced_commit` and the new head, after the ignore rules.

| Change | Condition | Action |
| --- | --- | --- |
| Added or modified | `blob_sha` is the same as in `files` | Nothing. This is Kioku's own commit coming back (echo). |
| Modified | The note's current version is the `files.version` for this path | Apply the file: title, type, tags, topic key, pinned, extra frontmatter, body. `path` comes from the file location, not from the frontmatter. Fields that Kioku owns (`id`, `status`, `version`, `supersedes`, `superseded_by`, `source`, timestamps) are ignored. Record the new version and blob. |
| Modified | The note changed in Kioku after `files.version` (an agent wrote between syncs) | Conflict. Do not change the note. Write the user's file as `<path>.conflict-<UTC yyyymmddThhmmss>.md` (`-2`, `-3` when the name waits already) and write the current note to `<path>.md` in the same commit. Record a sync issue. |
| Added, with `id` | The note exists and is not archived | Treat it as modified. When `files` has a row of the note at a path that the same change set removes, the note moved: the base version is that row's version. When the row's path stays, the file is a copy: create a new note. Without a row, the base version is the frontmatter `version`. |
| Modified | The note is archived in Kioku, and the outbound commit has not removed the file yet | Treat it as modified: the row version is the base, so the stale edit is a conflict copy and the note stays archived. |
| Added, with `id`, or without `id` at the note's path | The note is archived and has no `superseded_by` | Un-archive the note and apply the file as one new version (status `active`); every earlier version stays in the history. If Git sync made the latest archive (the file was removed), the base version is the version that archive made, so a plain revert applies, and a Kioku change after the archive makes a conflict copy. If the note was archived in Kioku, the file is the user's explicit intent: no version check and no conflict copy. The audit summary says which case applied. Kioku does not write the file back. |
| Added, with `id` or at its path | The note is superseded, or was deleted (tombstone) | No change to these rules: a superseded note gives a conflict copy, and the content of a deleted note is refused as `tombstoned`. |
| Added, without `id` | No note has this path | Create the note, as an import in `obsidian` format with `on_duplicate: 'create'`. The user's intent is explicit, so the meaning dedup does not skip it. Do not write the file back: the `files` row links the path to the note. A write-back right after the import would conflict with the user's next edit of the new file in Obsidian. |
| Renamed | `previous_filename` is in `files` | Change the note's path. If the content also changed, apply the modified rules. |
| Removed | The path is in `files` and no added file has the same `id` | Archive the note if it is active. A revert of the removal in Git, or **Unarchive** in the dashboard, reverses it. If the note changed in Kioku after `files.version`, archive it too and record a `conflict` sync issue. |
| Any | The file does not parse, is larger than 64 KB, or contains a secret | Skip the file. Record a sync issue with the reason. The next valid push of the file is applied. An outbound write of the note to that path keeps the skipped blob as a conflict copy, except for a secret (`rejected`). |

Outbound: after each committed change, the indexer tells the `GitSync` DO the note ID. The DO waits for 2 seconds, then makes one commit for all waiting notes.

| Note state | Action |
| --- | --- |
| Active | Write `<path>.md` with `renderNote`. Delete the old path after a rename. A path that inbound does not read (`README.md`, a dot segment, a conflict copy) is not written: record an `invalid` sync issue. |
| Superseded, archived or deleted | Delete the file. When a removed file causes an archive, the file is already gone, so the archive adds no new commit. |

**Why there is no echo loop.** Kioku's commit has blob SHAs that the DO recorded, so the inbound rules do nothing for them. An inbound edit makes a new version, but Kioku does not write that file back: the `files` row records the user's blob as the new version. Thus one Obsidian edit makes no Kioku commit, and Obsidian's next pull has nothing to merge. The file's frontmatter `version` and `updated_at` can then be older than the vault DO. The `files` row is the version check, not the frontmatter. The frontmatter is the fallback for a file whose path is not in `files`. The `sender` of the push (the login `<app slug>[bot]`) is a quick filter only. Correctness does not depend on it. Before the ref update, the DO stores the commit and the `files` rows it makes, so when the answer to the update is lost, the next run finds the head at or after that commit and records the rows instead of importing the commit.

**Why one DO for both directions.** The branch ref is shared state between Obsidian and Kioku. The DO runs inbound work and outbound work one after the other, so Kioku never writes over a commit that it has not imported. When a ref update is not a fast-forward, the DO imports the new head first. Thus a conflict becomes a conflict copy, not a lost edit.

**Conflicts.** `diff` 9.0.0, the version in the stack, removed its `merge` function (`release-notes.md`, PR #596). So the first version uses conflict copies, not a three-way merge. The vault keeps every version (`note_versions`), so a three-way merge can come later, with the base taken from `files.version`.

**Forget and Git history.** A hard delete removes the file from the current tree, but the content stays in the Git history and in every clone. Kioku cannot remove it. The forget result already names the copies that cannot be removed (DO point-in-time history and snapshots). It must also name the Git history while sync is on. Secrets have the same problem: if a file with a secret reaches GitHub, Kioku refuses it, but the secret is already in the repository.

## Latency

| Step | Delay | Evidence |
| --- | --- | --- |
| Obsidian Git automatic commit-and-sync | 1 minute or more. The intervals are whole minutes (`validateInteger`, `min: 0`), and "after stopping file edits" waits the interval after the last change. A manual "Commit-and-sync" has no wait. | Plugin source, `src/setting/settings.ts` and `src/automaticsManager.ts`. [Features docs](https://github.com/Vinzent03/obsidian-git/blob/master/docs/Features.md) |
| `git push` to GitHub | about 1 to 2 seconds | Guess |
| GitHub push to webhook delivery | about 1 to 3 seconds | Proxy, measured: on `hannoeru/kioku`, Actions runs were made 1 to 3 seconds after each push (median 2 seconds, 15 pushes, `/activity` against `gh run list`). Webhook delivery uses the same push event, but this is not a direct measurement. |
| Worker: verify, DO alarm, compare, blob fetches, vault write | under 1 second for a few files | Guess (about 4 GitHub API calls) |
| Agent sees the change | at once for `read` and keyword search. Vectors come seconds later. | FTS5 triggers update `notes_fts` in the same transaction (`packages/worker/drizzle/0001_fts.sql`). Queue batch timeout default is 5 seconds ([batching](https://developers.cloudflare.com/queues/configuration/batching-retries/)), and Vectorize makes writes visible through an asynchronous batch job ([insert vectors](https://developers.cloudflare.com/vectorize/best-practices/insert-vectors/)). |

Total from push to agent: about 3 to 6 seconds (guess, from the rows above). Total from the last keystroke with automatic sync at 1 minute: about 65 seconds in the worst case. With the fixed-interval mode it is about 35 seconds on average. The reverse direction is about the same: a 2-second batch, about 4 API calls, then Obsidian's automatic pull, which is also at least 1 minute.

On Artifacts, the event to Workflow delay is not documented and was not measured.

## First slice

The smallest slice that meets the exit criterion is one direction only: Obsidian to Kioku, on GitHub.

1. `kioku sync init --repo <owner>/<name>`: run the manifest flow for the sync App, convert the key to PKCS#8, open the install page for one repository, find the installation ID with `GET /repos/{o}/{r}/installation`, upload the secrets with `cf`, and seed the repository: write all active notes in one commit and record them in `files`.
2. `POST /api/sync/github`: verify the signature, check the repository and the branch, pass `after` to `GitSync`, and return `202`.
3. `GitSync` inbound rules for added and modified files, with the echo check and the skip-with-issue rule. This slice writes nothing to Git after the seed. So a conflict is a sync issue only, without a conflict copy. A new file without `id` is linked to its note through its `files` row, and the `id` write-back comes in the second slice.
4. A vault RPC that applies a whole file with a base version and returns `updated`, `unchanged`, `conflict`, `rejected` or `tombstoned`. Today `edit` has no whole-body operation, and `NoteChange` has no `extra_frontmatter`.

After this slice, an Obsidian edit is in Kioku a few seconds after the push. An agent change does not reach Obsidian yet, and the next Obsidian edit of that note becomes a conflict. The second slice closes that gap.

The second slice adds the outbound direction (batched commits), conflict copies, renames, removed files that archive, the nightly catch-up (compare `synced_commit` with the head), and a sync status in the dashboard (last synced commit and open issues).

## Worker briefs

The split follows the M4 ownership pattern. Each brief can work in parallel after the contract in brief 1 is on main.

1. **sync-contract** (small, first): `packages/worker/src/sync/model.ts` with the shapes `SyncFile { note_id, path, version, blob_sha }`, `SyncIssue { path, reason: 'invalid' | 'too_large' | 'rejected' | 'conflict' | 'tombstoned', message, commit, at }` and `SyncAction` (the result of one inbound rule). Add the domain terms **Sync remote**, **Sync state** and **Conflict copy** to `CONTEXT.md`. Add the secret names to `packages/worker/.dev.vars.example` and `cloudflare.config.ts` (`GITHUB_SYNC_APP_ID`, `GITHUB_SYNC_PRIVATE_KEY`, `GITHUB_SYNC_WEBHOOK_SECRET`, `GITHUB_SYNC_REPO`) and the `GitSync` DO export.
2. **sync-github**: new `packages/worker/src/sync/github.ts`: the App JWT, the installation token cached in the DO for 55 minutes, compare, blob read, tree, commit and ref update, and webhook signature check. Tests run against a fake GitHub Worker through miniflare `outboundService` (the `cloudflareTest` options accept it), in the same way as `test/fakes/semantic.mjs`.
3. **sync-engine**: new `packages/worker/src/sync/engine.ts` (the inbound and outbound rules as pure functions over `SyncFile` rows and changed files), `packages/worker/src/sync/durable-object.ts` (`GitSync`: SQLite state, alarm loop, ordering), the webhook route, and the indexer hook that tells `GitSync` about committed notes. Tests state each rule in the table above.
4. **sync-vault**: the vault RPC `applySyncedFile(actor, { id, base_version, fields, extra_frontmatter, body })` in `packages/worker/src/vault.ts` and `packages/worker/src/vault/store.ts`, `extra_frontmatter` in `NoteChange`, the actor `{ clientId: 'git-sync', clientName: 'Git sync', githubId: <owner> }`, the Git history line in the forget result, and the path schema change if the owner approves it.
5. **sync-cli**: `kioku sync init` in `packages/cli/` (manifest with `default_permissions: { contents: 'write' }`, `default_events: ['push']`, active `hook_attributes` at `<origin>/api/sync/github`, PKCS#8 conversion, install, secrets, seed). Use `--dry-run` and fakes; never create the App or the repository in tests.
6. **sync-docs**: `docs/sync.md` for users: the Obsidian Git settings (automatic commit-and-sync and pull at 1 minute, pull on startup, exclude `.obsidian/workspace*.json`), conflict copies, what deletes do, and the Git history warning.

Slice 1 is briefs 1 to 5 with only the inbound rules. Slice 2 adds the outbound rules to briefs 3 and 4 and adds the dashboard sync panel.

## Owner decisions

1. **GitHub or Artifacts.** Recommendation: GitHub now. Keep Artifacts for later. If the owner wants Artifacts, the owner must approve `isomorphic-git` (a dependency outside the stack) and a Workflow export, and accept that the import trigger cannot run in local tests.
2. **Second GitHub App or fine-grained PAT.** Recommendation: the second App.
3. **Allow spaces in note paths.** Recommendation: yes, so that Obsidian file names keep their names and links. Keep the other path rules, and also refuse the Windows-reserved characters `\ : * ? " < > |`.
4. **A removed file archives the note.** Recommendation: archive, not hard delete. A hard delete from Git would be easy to do by mistake and cannot be reversed.
5. **Only active notes in the repository.** Recommendation: yes.
6. **The one-minute clock.** Accept about 65 seconds with automatic sync, or use the "Commit-and-sync" hotkey for the exit test. Recommendation: measure the exit criterion from the push, and record both numbers.
7. **Forget with sync on.** Accept that Git history keeps forgotten content, and say so in the forget result. The other choice is to rewrite history with a force push, which this design does not do.

The owner must create:

- A private GitHub repository for the `personal` vault, for example `<owner>/kioku-vault-personal`.
- The sync GitHub App (through `kioku sync init`), installed on that repository only.
- The four secrets above (through `kioku sync init` and `cf`).
- The Obsidian Git plugin setup on each device, with the owner's own GitHub credential. That credential is separate from the Kioku sync credential.

## Proposed design changes

- "Editing Markdown outside Kioku (v2)": name GitHub as the first remote and Artifacts as a later choice, for the reasons in [Result](#result).
- The version check is the sync state (`files.version` for the blob at a path), with frontmatter `version` as a fallback. A frontmatter-only check would make Kioku write each imported file back to bump `version`, and every Obsidian edit would then need a pull and a merge.
- The repository holds active notes only, at `<path>.md` from the root, not `notes/<vault>/<path>.md`.
- The forget flow names Git history as a copy that Kioku cannot remove.
- `notePathSchema` allows spaces (if the owner agrees).

## Prototype

The throwaway prototype was in `/tmp/kioku-sync-proto/`, outside the repository. It made nothing in the owner's Cloudflare or GitHub account.

- `af/`: a Worker on `wrangler` 4.166.0 with an Artifacts binding (local simulator), a Workflow with a `cf.artifacts.repo.pushed` trigger, and `isomorphic-git` 1.44.18. Run `npx wrangler dev`, `POST /create`, clone with native Git and push, then `GET /read?path=…` and `POST /push`.
- `frontmatter.mts`: `renderNote` and `parseNoteFile` from `packages/worker/src/markdown/note.ts` against an Obsidian-edited file, run with `node`.
- `crypto.mts`: the webhook HMAC check and the RS256 JWT from a converted GitHub App key, with WebCrypto in Node.
