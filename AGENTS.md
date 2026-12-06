# Kioku

Kioku is a self-hosted remote MCP memory server on Cloudflare. One Worker serves OAuth, the `/mcp` endpoint, the REST API and the dashboard.

Design (source of truth for the owner's agents): https://app.notion.com/p/41e1307d1cb98137b274f454379aff03. The page is private. Do not edit it. Put proposed design changes in your report. Contributors without access follow `README.md`, `CONTEXT.md` and `docs/`.

Domain terms are in `CONTEXT.md`. Use them in code, tests and reports.

## Commands

Use Node 26 (`mise.toml`; run `mise install`). CI reads the same file.


Run from the repository root:

- `pnpm install`: install all workspace packages.
- `pnpm lint`: `scripts/check-docs.mjs`, then ESLint with `@antfu/eslint-config`. `pnpm lint:fix` fixes what ESLint can. The docs check reads every Markdown file and fails on: a repository path or a relative link that does not exist, an `#anchor` that is not a heading, a `/api`, `/oauth` or `/.well-known` route that no Worker route registers, an MCP tool that the server does not register, an environment, secret or constant name (such as `KIOKU_ORIGIN`) that the config, `.dev.vars.example`, the workflows and the package sources do not use, and a `kioku` command or flag that `packages/cli/` does not define. Its `ignore` list gives a reason for each entry.
- `pnpm typecheck`: in `packages/worker/`, `cf workers types` (it writes `.cloudflare/types/index.d.ts` from `cloudflare.config.ts`) and then `tsc --noEmit` in each package.
- `pnpm test`: Vitest in each package, then `node --test` on `scripts/*.test.mjs` (the ESLint rules in `scripts/eslint-rules.mjs`). Worker tests run in workerd through `@cloudflare/vitest-plugin`. Dashboard tests run in happy-dom.
- `pnpm check`: lint, typecheck and test. Run it before you report a task as done.
- To prove a `packages/worker/` change end to end on a real, isolated instance, use the `verify-kioku` skill (`.agents/skills/verify-kioku/SKILL.md`).

In `packages/worker/`:

- `pnpm dev`: `cf dev`, which starts the Vite dev server with `@cloudflare/vite-plugin` on http://localhost:8788.
- `pnpm build`: `cf build`, which writes the Build Output to `.cloudflare/output/v1/`. It is a production build, so it needs `KIOKU_PUBLIC_ORIGIN` (an `https` origin). Any valid origin works for a local check, for example `KIOKU_PUBLIC_ORIGIN=https://kioku.example.com pnpm build`.
- `pnpm cf-typegen`: `cf workers types`. Run it after you change `cloudflare.config.ts` so that your editor sees the new `Env`. Git ignores the generated file.

To find a `cf` command, use `cf cli search "<task>"` and `--help`.

## Layout

- `packages/worker/`: the Worker, the vault Durable Object and the Queue consumer.
- `packages/dashboard/`: the Vue 3 dashboard (Vite, Nuxt UI 4 on Tailwind CSS 4, TanStack Query). The Worker build serves it as static assets; see "Work on the dashboard" in `CONTRIBUTING.md`.
- `packages/cli/`: citty and tsdown (`kioku init`, `kioku collection`, `kioku plugin chatgpt`, import, export).
- `integrations/`: the Claude Code plugin (`claude/`, listed in `.claude-plugin/marketplace.json`) and the Pi package (`pi/`). Both use the skill in `claude/skills/kioku-memory/`. `kioku plugin chatgpt` copies it into the ChatGPT plugin. `claude plugin validate integrations/claude` checks the Claude plugin.
- `packages/eval/`: the retrieval eval and its embedding cache script (`pnpm eval`).

Every pnpm workspace package is a folder in `packages/`, except `integrations/pi`, which is a workspace package so that `pnpm typecheck` checks the Pi extension against the pinned Pi types.

## Conventions

- Do not add a dependency outside the stack in the design without approval from the owner.
- Check each API against its current documentation (Cloudflare `llms.txt` pages, package READMEs and type definitions) before you use it.
- Do not create Cloudflare resources, set secrets or deploy. The owner does that.

## Checked rules

A check enforces each rule in this table, so an agent that does not read the rule still cannot break it. When a review finds a mistake that happened before, add the check and its row in the same change. Remove a row when its mistake cannot happen.

| Rule | Check |
| --- | --- |
| No write brings back the content of a hard-deleted note. | `VaultStore` refuses a content hash that has a tombstone in `create`, `insertImported` and `update` (`packages/worker/src/vault/store.ts`). Test: `packages/worker/test/vault-delete.test.ts`. |
| MCP `structuredContent` has only the keys of the tool's output schema. | `registerTool` in `packages/worker/src/mcp/tool.ts` parses the result with the output schema, which drops other keys. ESLint (`no-restricted-syntax`) refuses `server.registerTool` in `packages/worker/src/`. Test: `packages/worker/test/api-v1.test.ts`. |
| No regular expression is built from a string. | ESLint (`no-restricted-syntax`) refuses `new RegExp(x)` and `RegExp(x)` unless `x` is a string literal, in `packages/*/src/`. Regex literals get `regexp/no-super-linear-backtracking`. |
| A worker test never aborts a Durable Object. | ESLint (`no-restricted-syntax`) refuses an `abort()` call in `packages/worker/test/`. `emptyVault` in `packages/worker/test/fixtures/vault.ts` resets the vault. |
| The API contract reuses the enum tuples of the vault and the model. | ESLint (`no-restricted-syntax`) refuses `z.enum([...])` with an array literal in `packages/worker/src/api/v1/`. Pass a tuple such as `listSorts` or `onDuplicateModes` from `packages/worker/src/vault/inputs.ts`. |
| A test asserts the mechanism, not elapsed time. | ESLint (`kioku/no-elapsed-time` from `scripts/eslint-rules.mjs`, set in `eslint.config.js`) refuses `performance.now()` or `Date.now()` minus a variable that holds an earlier `now()`, in test files. Only a `describe.runIf(import.meta.env.MODE === 'bench')` benchmark, with exactly that predicate, measures time. Test: `scripts/eslint-rules.test.mjs`. |
| Each dependency has an exact version, `@types/node` is only in the Node packages, zod is the one schema library, and no package replaced by the stack comes back (`agents`, `@modelcontextprotocol/sdk`, `@cloudflare/vitest-pool-workers`, `wrangler`). | `scripts/check-repo.mjs` (`checkPackageJson`, run by `pnpm lint`) reads each `package.json` and names the version or the package to use instead. Test: `scripts/check-repo.test.mjs`. |
| `packages/worker/cloudflare.config.ts` is the only Worker configuration, and worker tests need no Cloudflare account and no network. | `scripts/check-repo.mjs` (`checkWorkerConfig`) refuses a `wrangler.toml` or `wrangler.json*` file, a missing `cloudflare.config.ts`, a `packages/worker/vitest.config.ts` without `remoteBindings: false` or the `outbound` fake, and a test that reads `process.env.CLOUDFLARE_*`. Test: `scripts/check-repo.test.mjs`. |
| No secret goes into Git. | gitleaks (`.github/workflows/secrets.yml`) scans each push and pull request. `scripts/check-repo.mjs` (`checkSecrets`) fails when `.gitignore` does not ignore `packages/worker/.dev.vars`, and when `packages/worker/.dev.vars.example` does not list a secret that `cloudflare.config.ts` declares. Test: `scripts/check-repo.test.mjs`. |
| A pull request title, which the squash merge makes the commit message on `main`, is a Conventional Commit. | `.github/workflows/pr-title.yml` checks the title of each pull request when it opens, changes or gets a push. |
| Code has no narrative comment. | ESLint (`kioku/no-narrative-comment`) refuses a comment in `packages/*/src/` and `packages/*/test/` unless it holds a URL, an `eslint-disable`, a `@ts-` directive, a `/// <reference`, `#__PURE__` or `TODO(#<issue>)`. `eslint-suppressions.json` holds the comments that were there before the rule; ESLint fails when a file gets more, and when a suppressed comment is gone until `eslint --prune-suppressions` runs. Test: `scripts/eslint-rules.test.mjs`. |
