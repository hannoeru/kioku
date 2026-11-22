import type { AddressInfo } from 'node:net'
import type { Session } from './session.ts'
import { createPrivateKey, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'

export const LOCAL_CALLBACK = 'http://localhost:8788/oauth/github/callback'
const PROJECT_URL = 'https://github.com/hannoeru/kioku'

export interface GitHubAppManifest {
  name: string
  url: string
  description: string
  hook_attributes: { url: string, active: boolean }
  redirect_url: string
  callback_urls?: string[]
  public: false
  request_oauth_on_install?: false
  default_permissions: Record<string, 'read' | 'write'>
  default_events: string[]
}

export function githubAppManifest(name: string, origin: string, redirectUrl: string): GitHubAppManifest {
  return {
    name,
    url: PROJECT_URL,
    description: 'Sign-in and Git sync for a self-hosted Kioku memory server. Contents write only on the repositories where you install it.',
    hook_attributes: { url: `${origin}/api/sync/github`, active: true },
    redirect_url: redirectUrl,
    callback_urls: [`${origin}/oauth/github/callback`, LOCAL_CALLBACK],
    public: false,
    request_oauth_on_install: false,
    default_permissions: { contents: 'write' },
    default_events: ['push'],
  }
}

type ConvertedApp = Record<string, unknown>

export interface SyncApp {
  id: string
  slug: string
  privateKey: string
}

export interface SyncAppCredentials extends SyncApp {
  webhookSecret: string
}

export interface GitHubAppCredentials extends SyncAppCredentials {
  clientId: string
  clientSecret: string
  htmlUrl?: string
}

export function toPkcs8(pem: string): string {
  return createPrivateKey(pem).export({ type: 'pkcs8', format: 'pem' }) as string
}

export function readApp(app: ConvertedApp): GitHubAppCredentials | undefined {
  if (typeof app.client_id !== 'string' || typeof app.client_secret !== 'string' || typeof app.id !== 'number'
    || typeof app.slug !== 'string' || typeof app.pem !== 'string' || typeof app.webhook_secret !== 'string') {
    return undefined
  }
  return {
    clientId: app.client_id,
    clientSecret: app.client_secret,
    id: String(app.id),
    slug: app.slug,
    privateKey: toPkcs8(app.pem),
    webhookSecret: app.webhook_secret,
    htmlUrl: typeof app.html_url === 'string'
      ? app.html_url
      : undefined,
  }
}

export const GITHUB_NEW_APP_URL = 'https://github.com/settings/apps/new'

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
}

function formPage(manifest: GitHubAppManifest, state: string): string {
  return `<!doctype html><meta charset="utf-8"><title>Create the GitHub App ${escapeHtml(manifest.name)}</title>
<form id="f" method="post" action="${GITHUB_NEW_APP_URL}?state=${state}">
<input type="hidden" name="manifest" value="${escapeHtml(JSON.stringify(manifest))}">
<p>Opening GitHub to create the <b>${escapeHtml(manifest.name)}</b> app. ${escapeHtml(manifest.description)}</p><button>Continue to GitHub</button></form>
<script>document.getElementById('f').submit()</script>`
}

const SECRET_FIELDS = ['client_secret', 'pem', 'webhook_secret'] as const

async function convert(session: Session, code: string): Promise<GitHubAppCredentials> {
  session.masker.add(code)
  const url = `https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`
  session.say(`POST ${url}`)
  const response = await session.fetch(url, {
    method: 'POST',
    headers: { 'accept': 'application/vnd.github+json', 'user-agent': 'kioku-cli', 'x-github-api-version': '2022-11-28' },
  })
  const app = await response.json().catch(() => ({})) as ConvertedApp
  for (const field of SECRET_FIELDS) {
    const value = app[field]
    if (typeof value === 'string')
      session.masker.add(value)
  }
  const credentials = response.ok
    ? readApp(app)
    : undefined
  if (credentials === undefined)
    throw new Error(`GitHub did not return the app credentials (HTTP ${response.status}).`)
  return credentials
}

export interface ManifestFlowOptions {
  manifest: (redirectUrl: string) => GitHubAppManifest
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
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(`The GitHub App ${manifest?.name} is created. You can close this tab and go back to the terminal.`)
      settle?.resolve(credentials)
    }, (error: Error) => {
      response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' }).end('GitHub did not return the app credentials. Look at the terminal.')
      settle?.reject(error)
    })
  })

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const base = `http://127.0.0.1:${port}`
  manifest = options.manifest(`${base}/created`)
  const timer = setTimeout(() => settle?.reject(new Error('The GitHub App was not created in time. Run the command again.')), options.timeoutMs)
  try {
    await options.onReady(`${base}/`)
    return await done
  }
  finally {
    clearTimeout(timer)
    server.close()
  }
}
