---
name: verify-kioku
description: Drive a real, isolated Kioku Worker the way an MCP client and the owner's browser do (HTTP, OAuth discovery, PAT-authenticated MCP tool calls, the dashboard with a signed session, Queue to R2 mirror) and capture evidence. Use to prove a change to packages/worker/ or packages/dashboard/ works end to end, beyond pnpm check.
---

# Verify Kioku

Kioku's user surface is HTTP: MCP JSON-RPC on `/mcp`, OAuth endpoints, the consent page, `/api/context`, `/api/export`, `/api/health`, the `/api/v1` REST API and the dashboard that the same Worker serves on every other path. One helper starts an isolated `cf dev` instance and drives it. A browser drives the dashboard.

```sh
V=.agents/skills/verify-kioku/scripts/kioku-verify.mjs   # run from the repository root, under `mise exec --` if node is not 26
```

Run `$V` with no arguments for the full command list.

## Launch

1. Run `mise install` and `pnpm install` once.
2. Run `RUN=$($V up)`. Each shell call is new, so keep the printed run id and pass it to every later command.

`up` picks a free port and writes the run to `.verify-runs/<run>/`, which Git ignores. It writes a Vite config for the run to `vite.config.mjs` and starts `cf dev -- --config <run>/vite.config.mjs`. That config loads the same `packages/worker/cloudflare.config.ts` through `@cloudflare/vite-plugin` and the same dashboard plugins as `packages/worker/vite.config.ts` (`dashboard()` from `packages/dashboard/plugins.ts`), so the run serves the dashboard from source. It has these changes:

- `persistState` is the run's `state/` directory. The vault, KV, Queue and R2 start empty, and the migrations run on first use.
- `envDir` is the run directory. Its generated `.dev.vars` holds the secrets, with allowlist ID `1`. Your `packages/worker/.dev.vars` and `packages/worker/.cloudflare/state` are not used.
- The plugin's `config` hook sets `PUBLIC_ORIGIN` to `http://localhost:<port>`.
- The server listens on `127.0.0.1:<port>` with `strictPort`. The Vite cache is in the run's `vite-cache/`, and type generation is off, so the run writes nothing in `packages/worker/`.

It prints the run id only when `/api/health` returns `ok: true`, with `fts` and `trigram` true for every vault. That means the vaults are migrated and usable. Then it records the process groups of the port listener in `run.json`, because Vite runs in a process group of its own. If `cf dev` exits or 120 s pass, it fails, names `dev.log` and gives the `down` command to run.

## Doctor

Run `$V doctor $RUN` first, and again whenever a result looks wrong. It exits non-zero and lists the problems when any of these fail:

- The process is alive.
- Every listener on the port descends from this run's process.
- HEAD still matches the revision at launch.
- `/api/health` answers 200.
- A page navigation to `/vaults/personal/notes` gets the dashboard `index.html` (the assets SPA fallback).
- `cf dev` started the Vite dev server of this checkout (`dev.log` shows `Delegating to '<worker>/node_modules/vite/bin/vite.js' dev`). The Vite dev server runs the source modules. `pnpm build` output in `.cloudflare/output/` is never used.

Never drive a port or instance that `doctor` does not accept. Never drive the owner's `pnpm dev` on port 8788.

## Drive

- **Token:** `$V token $RUN [scopes]` writes a hashed PAT record into the run's local KV with `cf kv keys put --local --persist-to <state>` and prints the token. It reads the local `OAUTH_KV` namespace id from the run's Local Explorer API. The first token minted is the default for `mcp` and `rpc`. For a different token, set `KIOKU_VERIFY_TOKEN=<token>`. The default scopes are `memory:read,memory:write,memory:admin`. The optional third argument lists the vaults of the token, comma-separated (default `personal`). The token store does not check them against the vault registry; create the vaults first with `$V api $RUN POST /vaults '{"name":"work"}'`.
- **Tools:** `$V mcp $RUN <tool> '<json arguments>'` sends `tools/call`. Read the JSON-RPC `result.structuredContent`, and `result.isError` for refusals.
- **Other MCP methods:** `$V rpc $RUN <method> '<json params>'` (for example `tools/list` or `resources/read`).
- **Context endpoint:** `$V context $RUN '[query]'` sends `GET /api/context?<query>` with the run's PAT, or with `KIOKU_VERIFY_TOKEN`. The evidence file does not hold the token.
- **Export:** `$V export $RUN '[query]'` sends `GET /api/export?<query>` with the run's PAT, or with `KIOKU_VERIFY_TOKEN`. On 200 it saves the zip as `evidence/NNN-export_<query>.zip` and prints its path, so `Z=$($V export $RUN)` works. The `.txt` with the same number holds the status and the headers.
- **Dashboard session:** `$V session $RUN` signs a `__Host-kioku_session` cookie for the allowlisted ID with the run's `COOKIE_SECRET`, the same way `sessionCookie` does, and saves it in the run directory. Only the GitHub sign-in that would set it is skipped.
- **Dashboard in a browser:** after `$V session $RUN`, give the browser the cookie from `.verify-runs/$RUN/session` (one line, `__Host-kioku_session=<value>`) as a host-only cookie, then open `<origin>/`. Use the flag form: the cookie-file import (`cookies set --curl`) fails with `Invalid cookie fields` for this cookie. Never print the value:

  ```sh
  agent-browser cookies set __Host-kioku_session "$(cut -d= -f2- .verify-runs/$RUN/session)" --url "$ORIGIN" --path / --secure --httpOnly --sameSite Lax
  ```

  In a harness whose browser tool takes no shell, read the file and pass the value to the tool in one script. Save screenshots as `evidence/bNN-<journey>.png`.
- **REST API:** `$V api $RUN <METHOD> <path> ['<json body>']` calls `/api/v1<path>` with the run's session cookie. For a method other than GET it first reads the CSRF token from `GET /api/v1/session` and sends it in `X-Kioku-CSRF` with a same-origin `Origin`. The evidence file does not hold the cookie or the CSRF token.
- **Raw HTTP:** `$V http $RUN <METHOD> <path> [curl args...]` returns headers and body. Use it for unauthenticated paths.
- **Mirror:** `$V mirror $RUN <note path>` prints the R2 object `notes/personal/<path>.md` with `cf r2 objects get --local --persist-to <state>`, or exits 1 when it does not exist.

Use the feature map in [features/README.md](features/README.md) for each journey.

## Evidence

Every `mcp`, `rpc`, `context`, `export`, `api`, `http` and `mirror` call writes the request and the response to `.verify-runs/<run>/evidence/NNN-<label>.txt`, numbered in order. The server log is `.verify-runs/<run>/dev.log`.

- Prove each claim with the real call a client makes, not with test-only paths. A PAT minted by `token` is a real token on the real `resolveExternalToken` path. Only the GitHub sign-in that would create it is skipped.
- Show the action and the state after it. After a write, also `memory_read` or `memory_search` it. After a change that the Queue processes, also run `mirror`.
- In the report, cite the evidence file numbers for each claim.

## Cleanup

Run `$V down $RUN`. It stops only this run's process groups (the `cf` leader and the recorded listener groups, also when the leader is gone), waits until the port is free, and deletes `state/`, `.dev.vars`, `tokens`, `session` and `vite-cache/`. It keeps `evidence/`, `dev.log`, `run.json` and `vite.config.mjs`. Run it after every failed attempt too. Never kill `cf`, Vite or workerd by name, because the owner may be running their own dev server. Delete old runs with `rm -rf .verify-runs/<run>` only when their evidence is no longer needed.
