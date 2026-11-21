import type { AddressInfo } from 'node:net'
import type { Session } from './session.ts'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'

export const LOCAL_CALLBACK = 'http://localhost:8788/oauth/github/callback'
const PROJECT_URL = 'https://github.com/hannoeru/kioku'

export interface GitHubAppCredentials {
  clientId: string
  clientSecret: string
  slug?: string
  htmlUrl?: string
}

export interface GitHubAppManifest {
  name: string
  url: string
  description: string
  hook_attributes: { url: string, active: false }
  redirect_url: string
  callback_urls: string[]
  public: false
  request_oauth_on_install: false
  default_permissions: Record<string, never>
  default_events: never[]
}

export function githubAppManifest(name: string, origin: string, redirectUrl: string): GitHubAppManifest {
  return {
    name,
    url: PROJECT_URL,
    description: 'Sign-in for a self-hosted Kioku memory server. No permissions.',
    hook_attributes: { url: origin, active: false },
    redirect_url: redirectUrl,
    callback_urls: [`${origin}/oauth/github/callback`, LOCAL_CALLBACK],
    public: false,
    request_oauth_on_install: false,
    default_permissions: {},
    default_events: [],
  }
}

export const GITHUB_NEW_APP_URL = 'https://github.com/settings/apps/new'

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
}

function formPage(manifest: GitHubAppManifest, state: string): string {
  return `<!doctype html><meta charset="utf-8"><title>Create the Kioku GitHub App</title>
<form id="f" method="post" action="${GITHUB_NEW_APP_URL}?state=${state}">
<input type="hidden" name="manifest" value="${escapeHtml(JSON.stringify(manifest))}">
<p>Opening GitHub to create the <b>${escapeHtml(manifest.name)}</b> app (no permissions)...</p><button>Continue to GitHub</button></form>
<script>document.getElementById('f').submit()</script>`
}

async function convert(session: Session, code: string): Promise<GitHubAppCredentials> {
  session.masker.add(code)
  const url = `https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`
  session.say(`POST ${url}`)
  const response = await session.fetch(url, {
    method: 'POST',
    headers: { 'accept': 'application/vnd.github+json', 'user-agent': 'kioku-cli', 'x-github-api-version': '2022-11-28' },
  })
  const app = await response.json().catch(() => ({})) as { client_id?: unknown, client_secret?: unknown, slug?: unknown, html_url?: unknown }
  if (!response.ok || typeof app.client_id !== 'string' || typeof app.client_secret !== 'string')
    throw new Error(`GitHub did not return the app credentials (HTTP ${response.status}).`)
  session.masker.add(app.client_secret)
  return {
    clientId: app.client_id,
    clientSecret: app.client_secret,
    slug: typeof app.slug === 'string'
      ? app.slug
      : undefined,
    htmlUrl: typeof app.html_url === 'string'
      ? app.html_url
      : undefined,
  }
}

export interface ManifestFlowOptions {
  appName: string
  origin: string
  onReady: (url: string) => Promise<void>
  timeoutMs: number
}

export async function runManifestFlow(session: Session, options: ManifestFlowOptions): Promise<GitHubAppCredentials> {
  const state = randomBytes(16).toString('hex')
  let manifest: GitHubAppManifest | undefined
  let settle: { resolve: (value: GitHubAppCredentials) => void, reject: (error: Error) => void } | undefined
  const done = new Promise<GitHubAppCredentials>((resolve, reject) => {
    settle = { resolve, reject }
  })

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/' && request.method === 'GET' && manifest) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(formPage(manifest, state))
      return
    }
    const code = url.searchParams.get('code')
    if (url.pathname !== '/created' || url.searchParams.get('state') !== state || !code) {
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('Unexpected request.')
      return
    }
    convert(session, code).then((credentials) => {
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end('The Kioku GitHub App is created. You can close this tab and go back to the terminal.')
      settle?.resolve(credentials)
    }, (error: Error) => {
      response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' }).end('GitHub did not return the app credentials. Look at the terminal.')
      settle?.reject(error)
    })
  })

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const base = `http://127.0.0.1:${port}`
  manifest = githubAppManifest(options.appName, options.origin, `${base}/created`)
  const timer = setTimeout(() => settle?.reject(new Error('The GitHub App was not created in time. Run kioku init again.')), options.timeoutMs)
  try {
    await options.onReady(`${base}/`)
    return await done
  }
  finally {
    clearTimeout(timer)
    server.close()
  }
}
