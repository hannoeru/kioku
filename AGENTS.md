# Kioku

Kioku is a self-hosted remote MCP memory server on Cloudflare. One Worker serves OAuth, the `/mcp` endpoint, the REST API and the dashboard.

Design (source of truth for the owner's agents): https://app.notion.com/p/41e1307d1cb98137b274f454379aff03. The page is private. Contributors without access follow `README.md`, `CONTEXT.md` and `docs/`.

## Commands

The scripts in each `package.json` are the commands, and "Set up" and "Run locally" in `CONTRIBUTING.md` give the order. `pnpm check` runs lint, typecheck and test; CI runs it and the production build.

- `claude plugin validate integrations/claude`: checks the Claude plugin.

## Layout

- `integrations/claude/skills/kioku-memory/` is the one skill of the Claude plugin, the Pi package and the ChatGPT plugin (`kioku plugin chatgpt` copies it).
- `integrations/pi` is a pnpm workspace package so that `pnpm typecheck` checks the Pi extension against the pinned Pi types.
- "Work on the dashboard" in `CONTRIBUTING.md` tells how the Worker build serves the dashboard.

## Judgment calls

No check enforces these. The first and the last guard actions outside the repository that no eval task can exercise.

- Do not edit the design page. Put proposed design changes in your report.
- Use the terms in `CONTEXT.md` in code, tests and reports.
- Do not add a dependency outside the stack in the design without approval from the owner.
- Do not create Cloudflare resources, set secrets or deploy. The owner does that.

## Checked rules

A check enforces each rule in this table, so an agent that does not read the rule still cannot break it. When a review finds a mistake that happened before, add the check and its row in the same change. Remove a row when its mistake cannot happen.

| Rule | Check |
| --- | --- |
| Docs name only repository paths, links, anchors, routes, MCP tools, environment names and `kioku` commands that exist. | `scripts/check-docs.mjs` (run by `pnpm lint`) reads every Markdown file. Its `ignore` list gives a reason for each entry. |
| No write brings back the content of a hard-deleted note. | `VaultStore` refuses a content hash that has a tombstone in `create`, `insertImported` and `update` (`packages/worker/src/vault/store.ts`). Test: `packages/worker/test/vault-delete.test.ts`. |
| MCP `structuredContent` has only the keys of the tool's output schema. | `registerTool` in `packages/worker/src/mcp/tool.ts` parses the result with the output schema, which drops other keys. ESLint (`no-restricted-syntax`) refuses `server.registerTool` in `packages/worker/src/`. Test: `packages/worker/test/api-v1.test.ts`. |
| No regular expression is built from a string. | ESLint (`no-restricted-syntax`) refuses `new RegExp(x)` and `RegExp(x)` unless `x` is a string literal, in `packages/*/src/`. Regex literals in scripts get `regexp/no-super-linear-backtracking`, which does not check Vue templates, so `vue/no-restricted-syntax` refuses every regular expression in a template. Test: `scripts/eslint-rules.test.mjs`. |
| A worker test never aborts a Durable Object. | ESLint (`no-restricted-syntax`) refuses an `abort()` call in `packages/worker/test/`. `emptyVault` in `packages/worker/test/fixtures/vault.ts` resets the vault. |
| The API contract reuses the enum tuples of the vault and the model. | ESLint (`no-restricted-syntax`) refuses `z.enum([...])` with an array literal in `packages/worker/src/api/v1/`. Pass a tuple such as `listSorts` or `onDuplicateModes` from `packages/worker/src/vault/inputs.ts`. |
| A test asserts the mechanism, not elapsed time. | ESLint (`kioku/no-elapsed-time` from `scripts/eslint-rules.mjs`, set in `eslint.config.js`) refuses `performance.now()` or `Date.now()` minus a variable that holds an earlier `now()`, in test files. Only a `describe.runIf(import.meta.env.MODE === 'bench')` benchmark, with exactly that predicate, measures time. Test: `scripts/eslint-rules.test.mjs`. |
| A JSDoc block is directly before a statement or a declaration. | ESLint (`kioku/no-detached-jsdoc` from `scripts/eslint-rules.mjs`, set in `eslint.config.js`) refuses a `/** */` block in every linted source file, including the script of `.vue` files, unless a statement or a declaration starts right after it. Only comments that are not JSDoc can be between them, and no blank line. A member, a parameter and an import or export specifier count as declarations. An expression, a type, a bare block, a `case` and a closing token such as `}`, `]`, `)` or `</script>` do not. The rule cannot tell whether the text describes that statement or declaration. Test: `scripts/eslint-rules.test.mjs`. |
| Each dependency has an exact version, `@types/node` is only in the Node packages, zod is the one schema library, and no package replaced by the stack comes back (`agents`, `@modelcontextprotocol/sdk`, `@cloudflare/vitest-pool-workers`, `wrangler`). | `scripts/check-repo.mjs` (`checkPackageJson`, run by `pnpm lint`) reads each `package.json` and names the version or the package to use instead. Test: `scripts/check-repo.test.mjs`. |
| `packages/worker/cloudflare.config.ts` is the only Worker configuration, and worker tests need no Cloudflare account and no network. | `scripts/check-repo.mjs` (`checkWorkerConfig`) refuses a `wrangler.toml` or `wrangler.json*` file, a missing `cloudflare.config.ts`, a `packages/worker/vitest.config.ts` without `remoteBindings: false` or the `outbound` fake, and a test that reads `process.env.CLOUDFLARE_*`. Test: `scripts/check-repo.test.mjs`. |
| No secret goes into Git. | gitleaks (`.github/workflows/secrets.yml`) scans each push and pull request. `scripts/check-repo.mjs` (`checkSecrets`) fails when `.gitignore` does not ignore `packages/worker/.dev.vars`, and when `packages/worker/.dev.vars.example` does not list a secret that `cloudflare.config.ts` declares. Test: `scripts/check-repo.test.mjs`. |
| A pull request title, which the squash merge makes the commit message on `main`, is a Conventional Commit. | `.github/workflows/pr-title.yml` checks the title of each pull request when it opens, changes or gets a push. |
| The dashboard never renders note text as HTML. | `scripts/check-repo.mjs` (`checkDashboardHtml`) refuses `v-html`, an `innerHTML` or `outerHTML` assignment, `insertAdjacentHTML` and `document.write` in `packages/dashboard/src/`. Test: `scripts/check-repo.test.mjs`. |
| A workflow job that checks out the repository has `contents: read` in its permissions, so the checkout does not depend on the repository being public. | `scripts/check-repo.mjs` (`checkWorkflowPermissions`, run by `pnpm lint`) parses each file in `.github/workflows/` and refuses a job with an `actions/checkout` step whose effective `permissions` (the job's, else the workflow's) give no `contents`. Test: `scripts/check-repo.test.mjs`. |
| Each secret rule has a row in `docs/secret-scanning.md` and only lowercase keywords. | `scripts/check-repo.mjs` (`checkSecretRulesDocumented`) compares the rule ids in `packages/worker/src/secrets/rules.ts` with the table. Test: `packages/worker/test/secrets.test.ts` (`has only lowercase keywords`). |
| The dashboard opens no browser dialog (`alert`, `confirm` or `prompt`), except the leave question of the note editor. | ESLint (`no-alert`) refuses the calls in `.ts` files and in the script of a `.vue` file. In a Vue template, `vue-tsc` (run by `pnpm typecheck`) refuses only the bare names and `window.*`. `packages/dashboard/src/pages/note/edit.vue` turns off `no-alert` for its one `window.confirm` line. Test: `scripts/eslint-rules.test.mjs`. |
| Code has no narrative comment. | ESLint (`kioku/no-narrative-comment`) allows URLs, directives, license headers, `#__PURE__` and `TODO(#<issue>)` in comments in every linted source file, including the script and the template of `.vue` files. A URL of a file or folder in this repository does not count: `github.com/hannoeru/kioku/` with `blob`, `tree`, `raw`, `blame` or `edit`, also with `www.`, and `raw.githubusercontent.com/hannoeru/kioku/`, in any letter case. `scripts/check-repo.mjs` (`checkSuppressions`, run by `pnpm lint`) refuses any file named `eslint-suppressions.json`, the ESLint flags `--suppressions-location`, `--suppress-all` and `--suppress-rule` in any file that is not Markdown (except this check and its test), an ESLint directive comment that names this rule or an `eslint-comments` rule, and an `eslint-disable` comment in a `.vue` file that names no rule. Test: `scripts/eslint-rules.test.mjs` and `scripts/check-repo.test.mjs`. |
