# Contributing

Thank you for your interest in Kioku. The project is early, so open an issue before you start a large change.

## Set up

```sh
mise install
pnpm install
pnpm check
```

`pnpm check` runs lint, typecheck and the tests. CI runs the same checks and a production build on every pull request.

## Rules

- Use the terms in [CONTEXT.md](CONTEXT.md) in code, tests and docs.
- Pin each dependency to an exact version. Open an issue before you add a new dependency.
- Tests must not need a Cloudflare account or the network. Put Workers AI and Vectorize behind a small interface and use a fake in tests.
- Never commit secrets. Local secrets go in `packages/worker/.dev.vars`, which Git ignores.
- Write commit messages and pull request titles in the [Conventional Commits](https://www.conventionalcommits.org/) format.
- `packages/worker/cloudflare.config.ts` is the only Worker configuration. `pnpm typecheck` generates the `Env` types from it into `packages/worker/.cloudflare/types/`, which Git ignores.

[AGENTS.md](AGENTS.md) has the full conventions for people and coding agents.

## Security issues

Do not open a public issue for a security problem. See [SECURITY.md](SECURITY.md).
