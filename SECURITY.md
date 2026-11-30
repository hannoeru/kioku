# Security policy

Kioku stores personal memory and issues OAuth tokens, so we take security reports seriously.

## Report a vulnerability

Report it privately with GitHub private vulnerability reporting: open the Security tab of this repository and select "Report a vulnerability", or go to https://github.com/hannoeru/kioku/security/advisories/new. Do not open a public issue, discussion or pull request.

Include the affected commit, the steps to reproduce, and the impact you expect. You get a first answer within 7 days. We tell you when the fix is on `main` and credit you in the advisory, unless you ask us not to.

Use the same channel to report a problem with the [Code of Conduct](CODE_OF_CONDUCT.md). Write "Code of Conduct" in the title.

## Supported versions

Kioku has no releases yet. Only the latest commit on `main` gets fixes. To get a fix, deploy the latest `main` again.

## Scope

In scope: the Worker in `packages/worker/`, including OAuth, sign-in, personal access tokens, the MCP tools, secret scanning and the R2 mirror. Also the dashboard in `packages/dashboard/`, the `kioku` CLI in `packages/cli/`, and the plugins in `integrations/`.

Out of scope: problems in your own Cloudflare or GitHub configuration, and problems in dependencies that have their own security process. Report those upstream.
