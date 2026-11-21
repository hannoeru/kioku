import type { GithubIdentity } from '../auth/github'
import type { TokenRecord } from './store'
import { html } from 'hono/html'
import { memoryScopes } from '../auth/scopes'
import { defaultExpiryDays, expiryDays } from './store'

export interface TokensPage {
  session: GithubIdentity
  csrf: string
  tokens: readonly TokenRecord[]
  vaults: readonly string[]
  created?: { token: string, record: TokenRecord }
  error?: string
}

export function renderTokensPage({ session, csrf, tokens, vaults, created, error }: TokensPage) {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Kioku access tokens</title>
<style>
body { font-family: system-ui, sans-serif; max-width: 48rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: 0.4rem; border-bottom: 1px solid #ddd; vertical-align: top; }
fieldset { border: 1px solid #ccc; margin-bottom: 1rem; }
.created { background: #e8f5e9; border: 1px solid #7cb342; padding: 0.75rem; }
.created input { width: 100%; font-family: ui-monospace, monospace; font-size: 0.95rem; }
.error { background: #fdecea; border: 1px solid #e57373; padding: 0.75rem; }
</style>
</head>
<body>
<h1>Personal access tokens</h1>
<p>Signed in as <strong>${session.login}</strong>.</p>
${error
  ? html`<p class="error" role="alert">${error}</p>`
  : ''}
${created
  ? html`<div class="created" role="status">
<p>Token <strong>${created.record.name}</strong> was created. Copy it now. Kioku stores only its hash and cannot show it again.</p>
<p><input class="new-token" type="text" readonly value="${created.token}" aria-label="New token"></p>
</div>`
  : ''}
<h2>Tokens</h2>
${tokens.length === 0
  ? html`<p>No tokens.</p>`
  : html`<table>
<thead><tr><th>Name</th><th>Scopes</th><th>Vaults</th><th>Created</th><th>Expires</th><th></th></tr></thead>
<tbody>
${tokens.map(token => html`<tr>
<td>${token.name}</td>
<td>${token.scopes.join(' ')}</td>
<td>${token.vaults.join(', ')}</td>
<td>${day(token.createdAt)}</td>
<td>${day(token.expiresAt)}</td>
<td><form method="post" action="/tokens/revoke">
<input type="hidden" name="csrf" value="${csrf}">
<input type="hidden" name="id" value="${token.id}">
<button type="submit">Revoke</button>
</form></td>
</tr>`)}
</tbody>
</table>`}
<h2>Create a token</h2>
<form method="post" action="/tokens">
<input type="hidden" name="csrf" value="${csrf}">
<p><label>Name <input type="text" name="name" required maxlength="100"></label></p>
<fieldset>
<legend>Scopes</legend>
${memoryScopes.map(scope => html`<label><input type="checkbox" name="scope" value="${scope}"${scope === 'memory:read'
  ? ' checked'
  : ''}> ${scope}</label><br>`)}
</fieldset>
<fieldset>
<legend>Vaults</legend>
${vaults.map(vault => html`<label><input type="checkbox" name="vault" value="${vault}" checked> ${vault}</label><br>`)}
</fieldset>
<p><label>Expires in <select name="expires_in_days">
${expiryDays.map(days => html`<option value="${days}"${days === defaultExpiryDays
  ? ' selected'
  : ''}>${days} days</option>`)}
</select></label></p>
<p><button type="submit">Create token</button></p>
</form>
</body>
</html>`
}

function day(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(0, 10)
}
