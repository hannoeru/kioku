# Markdown mirror

After each committed change, the Queue consumer writes the note to R2 as `notes/<vault>/<path>.md` with YAML frontmatter, updates it on edit, and removes it on delete. The owner can export or rebuild the vault from these files.

## Sub-features

- `mirror-create` writes the file with `id`, `version: 1`, `tags` and `source`.
- `mirror-update` rewrites the file at the new version after an edit.
- `mirror-delete` removes the file after a hard delete.

## How to get to it (user POV)

- The owner downloads the `kioku-mirror` bucket, or opens it in a sync tool. The local equivalent is `$V mirror`.

## Driving it with kioku-verify

Preconditions:

- Baseline from the README. Notes from write-and-recall.md and edit-and-forget.md exist.

- **Create.** After the `Create` write, poll `$V mirror $RUN decision/kioku-primary-store` until it exits 0. The output starts with `---`, then `id: <$ID>` and `version: 1`, and has `source: {client: pat:<uuid>, client_name: verify}`.
- **Update.** After the `Edit` step, poll the same command until the output shows `version: 2` and contains `- [tradeoff] Vault size is bounded`.
- **Delete.** After the `Delete` step, poll `$V mirror $RUN <deleted path>` until it exits 1 with `no mirror object`.

## Gotchas

- `cf dev` serves source modules through the Vite dev server. Production uses the bundle from `cf build`. A bundling difference shows up only in a deployed Worker or in `pnpm build`.
- The local Queue delivers batches by itself. Never run the consumer by hand here. That path belongs to `packages/worker/test/e2e.test.ts`.
