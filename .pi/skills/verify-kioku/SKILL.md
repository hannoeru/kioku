---
name: verify-kioku
description: Drive a real, isolated Kioku Worker the way an MCP client does (HTTP, OAuth discovery, PAT-authenticated MCP tool calls, Queue to R2 mirror) and capture evidence. Use to prove a change to worker/ works end to end, beyond pnpm check.
---

# Verify Kioku

Kioku's user surface is HTTP: MCP JSON-RPC on `/mcp`, OAuth endpoints, the consent page, `/api/context` and `/api/health`. One helper starts an isolated `wrangler dev` instance and drives it.

```sh
V=.pi/skills/verify-kioku/scripts/kioku-verify.mjs   # run from the repository root, under `mise exec --` if node is not 26
```

Run `$V` with no arguments for the full command list.

## Launch

1. Run `mise install` and `pnpm install` once.
2. Run `RUN=$($V up)`. Each shell call is new, so keep the printed run id and pass it to every later command.

`up` picks a free port and writes the run to `.verify-runs/<run>/`, which Git ignores. It starts `wrangler dev --local` with these settings:

- A private `--persist-to` state directory. The vault, KV, Queue and R2 start empty, and the migrations run on first use.
- A generated env file with allowlist ID `1`. Your `worker/.dev.vars` and `.wrangler/state` are not used.
- `PUBLIC_ORIGIN` set to `http://localhost:<port>`.

It prints the run id only when `/api/health` returns `ok: true`, with `fts` and `trigram` true. That means the vault is migrated and usable. If wrangler exits or 120 s pass, it fails and names `dev.log`.

## Doctor

Run `$V doctor $RUN` first, and again whenever a result looks wrong. It exits non-zero and lists the problems when any of these fail:

- The process is alive.
- Every listener on the port descends from this run's process.
- HEAD still matches the revision at launch.
- `/api/health` answers 200.
- wrangler runs the source, not a redirected config. `pnpm build` writes `worker/.wrangler/deploy/config.json`, which points wrangler at the stale bundle in `dist/`. The helper always passes `--config wrangler.jsonc`, and `doctor` fails if the log shows a redirect.

Never drive a port or instance that `doctor` does not accept. Never drive the owner's `pnpm dev` on port 8788.

## Drive

- **Token:** `$V token $RUN [scopes]` writes a hashed PAT record into the run's local KV and prints the token. The first token minted is the default for `mcp` and `rpc`. For a different token, set `KIOKU_VERIFY_TOKEN=<token>`. The default scopes are `memory:read,memory:write,memory:admin`.
- **Tools:** `$V mcp $RUN <tool> '<json arguments>'` sends `tools/call`. Read the JSON-RPC `result.structuredContent`, and `result.isError` for refusals.
- **Other MCP methods:** `$V rpc $RUN <method> '<json params>'` (for example `tools/list` or `resources/read`).
- **Context endpoint:** `$V context $RUN '[query]'` sends `GET /api/context?<query>` with the run's PAT, or with `KIOKU_VERIFY_TOKEN`. The evidence file does not hold the token.
- **Raw HTTP:** `$V http $RUN <METHOD> <path> [curl args...]` returns headers and body. Use it for unauthenticated paths.
- **Mirror:** `$V mirror $RUN <note path>` prints the R2 object `notes/personal/<path>.md`, or exits 1 when it does not exist.

Use the feature map in [features/README.md](features/README.md) for each journey.

## Evidence

Every `mcp`, `rpc`, `context`, `http` and `mirror` call writes the request and the response to `.verify-runs/<run>/evidence/NNN-<label>.txt`, numbered in order. The server log is `.verify-runs/<run>/dev.log`.

- Prove each claim with the real call a client makes, not with test-only paths. A PAT minted by `token` is a real token on the real `resolveExternalToken` path. Only the GitHub sign-in that would create it is skipped.
- Show the action and the state after it. After a write, also `memory_read` or `memory_search` it. After a change that the Queue processes, also run `mirror`.
- In the report, cite the evidence file numbers for each claim.

## Cleanup

Run `$V down $RUN`. It stops only this run's process group, waits until the port is free, and deletes `state/`, `vars.env` and `tokens`. It keeps `evidence/`, `dev.log` and `run.json`. Run it after every failed attempt too. Never kill wrangler or workerd by name, because the owner may be running their own dev server. Delete old runs with `rm -rf .verify-runs/<run>` only when their evidence is no longer needed.
