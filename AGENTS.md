# Kioku

Kioku is a self-hosted remote MCP memory server on Cloudflare. One Worker serves OAuth, the `/mcp` endpoint, the REST API and (from M3) the dashboard.

Design (source of truth for the owner's agents): https://app.notion.com/p/41e1307d1cb98137b274f454379aff03. The page is private. Do not edit it. Put proposed design changes in your report. Contributors without access follow `README.md`, `CONTEXT.md` and `docs/`.

Domain terms are in `CONTEXT.md`. Use them in code, tests and reports.

## Commands

Use Node 26 (`mise.toml`; run `mise install`). CI reads the same file.


Run from the repository root:

- `pnpm install`: install all workspace packages.
- `pnpm lint`: ESLint with `@antfu/eslint-config`. `pnpm lint:fix` fixes what it can.
- `pnpm typecheck`: `wrangler types --check` and `tsc --noEmit` in each package.
- `pnpm test`: Vitest in each package. Worker tests run in workerd through `@cloudflare/vitest-plugin`.
- `pnpm check`: lint, typecheck and test. Run it before you report a task as done.
- To prove a `worker/` change end to end on a real, isolated instance, use the `verify-kioku` skill (`.pi/skills/verify-kioku/SKILL.md`).

In `worker/`:

- `pnpm dev`: Vite dev server with `@cloudflare/vite-plugin` on http://localhost:8788.
- `pnpm cf-typegen`: regenerate `worker-configuration.d.ts` after you change `wrangler.jsonc`. Commit the result.

## Layout

- `worker/`: the Worker, the vault Durable Object and the Queue consumer.
- `dashboard/`: Vue 3, Vite and UnoCSS (M3). Not created yet.
- `cli/`: citty and tsdown (`kioku init`, import, export). Not created yet.

## Conventions

- Pin every dependency to an exact version. Do not add a dependency outside the stack in the design without approval from the owner.
- Check each API against its current documentation (Cloudflare `llms.txt` pages, package READMEs and type definitions) before you use it. Many of these APIs changed recently: `createMcpHandler` replaced `McpAgent`, the MCP SDK is v2 (`@modelcontextprotocol/server`), `@cloudflare/workers-oauth-provider` is 1.x, and `@cloudflare/vitest-pool-workers` is now `@cloudflare/vitest-plugin`.
- `@types/node` goes only in packages that run in Node (`scripts/`, `cli/`). The worker gets its types from `wrangler types`.
- Use zod for all schemas. The MCP SDK requires it, and the stack has no second schema library.
- Tests run locally with `remoteBindings: false`. They must not need a Cloudflare account. Workers AI and Vectorize have no local simulation, so put them behind a small interface and give tests a fake.
- Never commit secrets. Local secrets go in `worker/.dev.vars`, which Git ignores. `worker/.dev.vars.example` lists the names.
- Do not create Cloudflare resources, set secrets or deploy. The owner does that.
