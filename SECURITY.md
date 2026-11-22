# Security policy

Kioku stores personal memory and issues OAuth tokens, so we take security reports seriously.

## Report a vulnerability

Report it privately with GitHub's "Report a vulnerability" button on the Security tab of this repository. Do not open a public issue.

Include the affected version or commit, the steps to reproduce, and the impact you expect. You get a first answer within 7 days.

## Supported versions

Kioku has no releases yet. Only the latest commit on `main` gets fixes.

## Scope

In scope: the Worker in `packages/worker/`, including OAuth, sign-in, personal access tokens, the MCP tools, secret scanning and the R2 mirror.

Out of scope: problems in your own Cloudflare or GitHub configuration, and problems in dependencies that have their own security process. Report those upstream.
