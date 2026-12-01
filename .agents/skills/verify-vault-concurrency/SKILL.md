---
name: verify-vault-concurrency
description: Model-check the vault Durable Object's request interleavings (write, edit, restore, collection sync, collection create, hard delete, archive) with TLA+ and TLC. Use when a change touches an await, a transaction, a version check, a tombstone check or a collection check in packages/worker/src/vault.ts, vault/commit.ts, vault/store.ts or vault/collections.ts, or when you review such a change.
---

# Verify vault concurrency

The vault is one Durable Object. It runs one request at a time, but a request gives the object to other requests at each `await` on work that is not storage: `crypto.subtle.digest` (all of `contentHash` and `sha256Hex`) and the Queue send. Storage calls and `transactionSync` do not let other requests in. So a check that runs before an `await` and a commit that runs after it can see different vaults. Tests call one request at a time and almost never reach these cases.

The model in `model/VaultConcurrency.tla` splits each request at its awaits. TLC then tries every order of those steps and checks four rules.

## The rules

| Rule | In plain words | Harm when it breaks |
| --- | --- | --- |
| `CollectionFolderHoldsOnlyCollectionNotes` | When a collection exists, every note in its folder comes from the collection. | An agent note becomes read-only to agents, and a file at its path takes it over and keeps the agent's `source` (the harm of issue #14). |
| `TombstoneStopsContent` | No commit writes content that has a tombstone at that time, unless the note already has that content. | Content that the owner deleted comes back. |
| `DeleteTombstonesEveryVersion` | A hard delete writes a tombstone for every version of the note. | A version that the owner deleted can be written again. |
| `NoLostUpdate` | An edit or restore commits only on the version that it read (`if_version`). | One agent's edit silently replaces another agent's edit. |

## Run

From the repository root:

```sh
node .agents/skills/verify-vault-concurrency/scripts/check.mjs
```

The script pins Java (Temurin 25) and TLC (`tla2tools.jar` 1.7.4, with its checksum) through mise. The first run installs them and needs the network. Later runs are offline. A run takes about 10 seconds. TLC stops a rule at its first break, and it explores all 229,540 distinct states for a rule that holds. Add `--trace` to print the full TLC trace of each rule that breaks. The script prints the folder that keeps the TLC output.

Exit 0 means that each rule has its expected result: the rules in [Known findings](#known-findings) break, and the other rules hold. Exit 1 means that a result changed. Exit 2 means that TLC did not finish (a parse error or a deadlock).

Read each result with the pstack `/statechart` skill. Give it the model, a config that lists the four rules as invariants, and the view module `model/view.mjs`. It tells each shortest bug path in the words of the vault. The model has more than 500 states, so `/statechart` draws only the bug paths, and after the first break it stops each TLC run at a bound. `NoLostUpdate` is then "not checked" in its report. Use the result of `check.mjs` for that rule.

## Known findings

At the sync commit, three rules break on the current code. The replays in `replays/vault-races.test.ts` show each one on the real Durable Object. Do not weaken a rule or the model to make it pass.

1. `CollectionFolderHoldsOnlyCollectionNotes`. Path: an agent `write` to `plans/x` calls `refuseCollectionPath`, then awaits `contentHash`. The owner calls `putCollection` for `plans`; the folder is empty, so the collection is made. The write continues and commits an agent note at `plans/x`. A later sync of `x.md` updates that agent note. An `edit` that changes the body and the path into the folder has the same window (`commitEdit` checks the path before two awaits, and its `recheck` does not check it again). `importKiokuNote` has the same shape as `write`, but the model does not include it.
2. `TombstoneStopsContent`. Path: a collection sync of `x.md` passes the tombstone check in `applyNote`, then `commitChange` awaits `contentHash`. A hard delete of an agent note with the same text commits and writes its tombstone. The sync commits the tombstoned text, because its `recheck` checks only that the collection exists and that the version did not change.
3. `DeleteTombstonesEveryVersion`. Path: `forget` with mode `delete` hashes the versions that it read, then commits. During its hash, an edit commits version 2 and a restore commits version 3 with the text of version 1. The transaction writes tombstones for the hashed versions and the current text, so the text of version 2 has none.

When a fix lands, the rule holds. Change its entry in `expected` in `scripts/check.mjs` to `holds`, remove it from this list, and turn its replay into a regression test in the fix.

## Tell a real bug from a modeling error

A rule that breaks shows a path of model actions. Replay it on the real code before you report it:

1. Copy `replays/vault-races.test.ts` into `packages/worker/test/` and add a test for the new path.
2. In `runInDurableObject`, start a request without `await`. It runs until its first `await`. Then call the request that must come in between. To hold a request at a later `await`, mock `crypto.subtle.digest` with `vi.spyOn` and keep one call waiting on a promise, as the tests in the file do.
3. Assert the bad end state, and run the file:

```sh
cd packages/worker && pnpm exec vitest run test/vault-races.test.ts
```

4. Delete the copy. Do not commit it.

If the real code does not reach the bad state, the model is wrong. Fix the model action against the code in the table below.

## What the model covers

Each model action is the code from one `await` (or the start of the call) to the next. One `transactionSync` is part of one step.

| Model action | Code |
| --- | --- |
| `WriteChecksPath`, `WriteCommits` | `write` in `packages/worker/src/vault.ts`: `refuseCollectionPath` before `await contentHash`; tombstone check and `store.create` after it |
| `EditStarts`, `EditCommits` (edit and restore) | `edit`, `restore` and `commitEdit` in `packages/worker/src/vault.ts`; `commitChange` and its `recheck` in `packages/worker/src/vault/commit.ts`. A change of path only has no await and commits in `EditStarts` |
| `UploadStarts`, `UploadReadsRow`, `UploadApplies`, `UploadCommits` | `upload`, `applyFile` and `applyNote` in `packages/worker/src/vault/collections.ts`, through `commitChange` |
| `PutCollection` | `put` in `packages/worker/src/vault/collections.ts` |
| `DeleteStarts`, `DeleteCommits` | `forget` with mode `delete` in `packages/worker/src/vault.ts`; `hardDelete` in `packages/worker/src/vault/store.ts` |
| `Archive` | `forget` with mode `archive` in `packages/worker/src/vault.ts` |
| `ReadOnly`, `Folder` | `collectionOf` and `refuseCollectionPath` |
| `FreePath` | `freePath` in `packages/worker/src/vault/store.ts` |

Bounds: one collection (`plans`), one file (`x.md`), three texts, at most four notes, and one run of each request (two edits: an edit and a restore). The model starts with or without the collection and one synced note. A pass covers only these bounds.

Left out: secret scanning and duplicates (they can only stop a write), supersession, un-archive, collection remove and delete, `importNote`, the Queue send after a commit, and the Queue consumer. `applyDerived` and `applyChunks` each check the version in one synchronous call, so no other vault request can come between the check and the write. The vault start runs migrations and `indexStaleNotes` in `blockConcurrencyWhile`, which holds every request until it ends.

## When the code changes

Compare the covered files with the sync commit:

```sh
git diff 40e52d2 -- packages/worker/src/vault.ts packages/worker/src/vault/commit.ts packages/worker/src/vault/store.ts packages/worker/src/vault/collections.ts
```

For each change, find the model action in the table. When a change adds, moves or removes an `await`, or adds or removes a check before or inside a transaction, change the action the same way, so that each step still runs from one `await` to the next. Then run `check.mjs`. When a rule changes its result, replay the path on the real code before you trust it.

Sync commit: `40e52d2`. Move it forward only after you confirm that the model describes the covered code at the new commit.
