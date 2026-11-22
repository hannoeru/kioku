import type { ConsentDescription } from '@cloudflare/workers-oauth-provider'
import type { VaultInfo } from '../vault/registry'
import type { GithubIdentity } from './github'
import type { MemoryScope } from './scopes'
import { html } from 'hono/html'

export interface ConsentPage {
  details: ConsentDescription
  handle: string
  scopes: readonly MemoryScope[]
  vaults: readonly VaultInfo[]
  session: GithubIdentity | undefined
}

export function renderConsentPage({ details, handle, scopes, vaults, session }: ConsentPage) {
  const publisher = details.clientDomain
    ? html`<p>Client domain: <strong>${details.clientDomain}</strong> (from its client ID metadata document).</p>`
    : html`<p><strong>Not verified.</strong> This client registered itself. Its name can be anything.</p>`
  const loopback = details.redirectIsLoopback
    ? html`<p class="warning"><strong>Warning:</strong> access goes to an app on this computer (${details.redirectHost}). Any local program can listen there. Continue only if you started this sign-in yourself.</p>`
    : ''
  const signedIn = session
    ? html`<p>Signed in as <strong>${session.login}</strong>.</p>`
    : html`<p>After you allow, you sign in with GitHub.</p>`
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Allow ${details.clientName} to use Kioku?</title>
<style>
body { font-family: system-ui, sans-serif; max-width: 36rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5; }
.warning { background: #fff3cd; border: 1px solid #e0c060; padding: 0.75rem; }
fieldset { border: 1px solid #ccc; margin-bottom: 1rem; }
.hint { color: #555; font-size: 0.9rem; margin: 0.5rem 0 0; }
button { font-size: 1rem; padding: 0.5rem 1.25rem; margin-right: 0.5rem; }
</style>
</head>
<body>
<h1>Allow <span class="client-name">${details.clientName}</span> to use Kioku?</h1>
${publisher}
<p>Client ID: <code>${details.clientId}</code></p>
<p>Access goes to: <strong class="redirect-host">${details.redirectHost}</strong></p>
${loopback}
${signedIn}
<form method="post" action="/authorize">
<input type="hidden" name="handle" value="${handle}">
<fieldset>
<legend>Scopes</legend>
${scopes.map(scope => html`<label><input type="checkbox" name="scope" value="${scope}" checked> ${scope}</label><br>`)}
</fieldset>
<fieldset>
<legend>Vaults</legend>
${vaults.map(vault => html`<label><input type="checkbox" name="vault" value="${vault.name}"${vault.default
  ? ' checked'
  : ''}> ${vault.name}${vault.default
  ? ' (default)'
  : ''}</label><br>`)}
<p class="hint">The client can use only the vaults you tick. The first ticked vault in this list is its default.</p>
</fieldset>
<p><button type="submit" name="decision" value="approve">Allow</button><button type="submit" name="decision" value="deny">Deny</button></p>
</form>
</body>
</html>`
}
