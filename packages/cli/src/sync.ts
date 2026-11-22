import type { SyncApp } from './github-app.ts'
import type { RunResult, Session } from './session.ts'
import { Buffer } from 'node:buffer'
import { randomBytes, sign } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createCf } from './cf.ts'
import { toPkcs8 } from './github-app.ts'
import { APP_SYNC_SECRET_NAMES, chooseOrigin, findCheckout, openBrowser, selectAccount, uploadSecrets, workerSecretNames } from './init.ts'
import { formatCommand } from './session.ts'

export const SYNC_SECRET_NAMES = [...APP_SYNC_SECRET_NAMES, 'GITHUB_SYNC_REPOS'] as const
export type SyncSecretName = typeof SYNC_SECRET_NAMES[number]

const VAULT_NAME = /^[a-z][a-z0-9-]{0,31}$/
const REPO_NAME = /^[\w.-]+\/[\w.-]+$/
const BRANCH_NAME = /^(?!\/|.*(?:\.\.|\/\/|\/$|\.lock$))[\w./-]+$/
export const GITIGNORE = '.obsidian/workspace*.json\n'

export interface SyncInitOptions {
  cwd: string
  vault: string
  repo: string
  branch: string
  yes: boolean
  token?: string
  origin?: string
  account?: string
  privateKeyFile?: string
  pollIntervalMs?: number
  pollLimitMs?: number
  installTimeoutMs?: number
}

export interface SyncStatus {
  app: { id: number, slug: string } | null
  remotes: Record<string, string>
}

interface Poll {
  intervalMs: number
  limitMs: number
}

function checkNames(options: SyncInitOptions): void {
  if (!VAULT_NAME.test(options.vault))
    throw new Error(`--vault must match ${VAULT_NAME.source}. Got ${JSON.stringify(options.vault)}.`)
  if (!REPO_NAME.test(options.repo))
    throw new Error(`--repo must be <owner>/<name>. Got ${JSON.stringify(options.repo)}.`)
  if (!BRANCH_NAME.test(options.branch))
    throw new Error(`--branch is not a valid branch name. Got ${JSON.stringify(options.branch)}.`)
}

async function gh(session: Session, cwd: string, args: string[]): Promise<RunResult> {
  session.say(`$ ${formatCommand('gh', args)}`)
  return session.run('gh', args, { cwd })
}

async function ghChange(session: Session, cwd: string, args: string[]): Promise<void> {
  if (session.dryRun) {
    session.say(`Would run: ${formatCommand('gh', args)}`)
    return
  }
  const result = await gh(session, cwd, args)
  if (result.code !== 0)
    throw new Error(`${formatCommand('gh', args)} failed with exit code ${result.code}.\n${result.stderr.trim()}`)
}

export async function ensureRepository(session: Session, options: { cwd: string, repo: string, branch: string, vault: string }): Promise<void> {
  const { cwd, repo, branch } = options
  const view = await gh(session, cwd, [
    'repo',
    'view',
    repo,
    '--json',
    'isPrivate,isEmpty',
  ])
  let empty: boolean
  if (view.code === 0) {
    const found = JSON.parse(view.stdout) as { isPrivate: boolean, isEmpty: boolean }
    if (!found.isPrivate)
      throw new Error(`${repo} is public. Kioku syncs only to a private repository, because the notes are your memory. Make it private, or pass a new --repo.`)
    session.say(`Repository ${repo} exists and is private.`)
    empty = found.isEmpty
  }
  else if (/Could not resolve to a Repository/i.test(view.stderr)) {
    if (!await session.io.confirm(`The repository ${repo} does not exist. Create it as a private repository?`, true))
      throw new Error(`kioku sync init needs the repository ${repo}. Create it, or pass a new --repo.`)
    await ghChange(session, cwd, [
      'repo',
      'create',
      repo,
      '--private',
      '--description',
      `Kioku vault ${options.vault} (Git sync)`,
    ])
    empty = true
  }
  else {
    throw new Error(`gh repo view ${repo} failed with exit code ${view.code}. Run gh auth login if gh is signed out.\n${view.stderr.trim()}`)
  }
  if (empty) {
    await ghChange(session, cwd, [
      'api',
      '--method',
      'PUT',
      `repos/${repo}/contents/.gitignore`,
      '-f',
      'message=chore: start the Kioku vault',
      '-f',
      `content=${Buffer.from(GITIGNORE).toString('base64')}`,
      '-f',
      `branch=${branch}`,
    ])
    return
  }
  const found = await gh(session, cwd, ['api', `repos/${repo}/branches/${encodeURIComponent(branch)}`, '--silent'])
  if (found.code !== 0) {
    if (/HTTP 404/.test(found.stderr))
      throw new Error(`${repo} has no branch ${branch}. Push that branch first, or pass the branch that you use as --branch.`)
    throw new Error(`gh api repos/${repo}/branches/${branch} failed with exit code ${found.code}.\n${found.stderr.trim()}`)
  }
  session.say(`Branch ${branch} exists.`)
}

function isStatus(value: unknown): value is SyncStatus {
  const status = value as SyncStatus | null
  return typeof status === 'object' && status !== null
    && (status.app === null || (typeof status.app === 'object' && typeof status.app.id === 'number' && typeof status.app.slug === 'string'))
    && typeof status.remotes === 'object' && status.remotes !== null
    && Object.values(status.remotes).every(v => typeof v === 'string')
}

function refusedToken(origin: string, status: number): Error {
  return new Error(`${origin} refused KIOKU_TOKEN (${status}). Use a personal access token with the memory:admin scope and the vault. Create one at ${origin}/settings/tokens.`)
}

export async function readSyncStatus(session: Session, origin: string, token: string): Promise<SyncStatus> {
  const url = `${origin}/api/sync`
  session.say(`GET ${url}`)
  const response = await session.fetch(url, {
    headers: { authorization: `Bearer ${token}` },
  })
  if (response.status === 401 || response.status === 403)
    throw refusedToken(origin, response.status)
  const body = await response.json().catch(() => undefined)
  if (!response.ok || !isStatus(body))
    throw new Error(`GET ${url} returned HTTP ${response.status} without a sync status. Deploy a Kioku version with Git sync, then run the command again.`)
  return body
}

export function appJwt(issuer: string, privateKey: string, now = Date.now()): string {
  const iat = Math.floor(now / 1000) - 60
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat, exp: iat + 540, iss: issuer })}`
  return `${unsigned}.${sign('sha256', Buffer.from(unsigned), privateKey).toString('base64url')}`
}

function appHeaders(jwt: string): Record<string, string> {
  return {
    'accept': 'application/vnd.github+json',
    'authorization': `Bearer ${jwt}`,
    'user-agent': 'kioku-cli',
    'x-github-api-version': '2022-11-28',
  }
}

export async function findInstallation(session: Session, app: SyncApp, repo: string): Promise<number | undefined> {
  const url = `https://api.github.com/repos/${repo}/installation`
  const response = await session.fetch(url, {
    headers: appHeaders(appJwt(app.id, app.privateKey)),
  })
  if (response.ok)
    return ((await response.json()) as { id: number }).id
  if (response.status !== 404)
    throw new Error(`GET ${url} returned HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`)
  return undefined
}

export async function waitForInstallation(session: Session, app: SyncApp, repo: string, poll: Poll): Promise<number> {
  const deadline = Date.now() + poll.limitMs
  for (;;) {
    const id = await findInstallation(session, app, repo)
    if (id !== undefined)
      return id
    if (Date.now() >= deadline)
      throw new Error(`The App ${app.slug} is not installed on ${repo} after ${Math.round(poll.limitMs / 1000)} seconds. Install it at https://github.com/apps/${app.slug}/installations/new, then run the command again.`)
    await session.sleep(poll.intervalMs)
  }
}

export function appSettingsSteps(origin: string): string {
  return `The sign-in GitHub App of this Kioku was made before Kioku used it for Git sync. Change it once on GitHub: open https://github.com/settings/apps, select the App, then select Edit.
  1. Page Permissions & events, Repository permissions: set Contents to "Read and write".
  2. Same page, Subscribe to events: select Push. Select Save changes.
  3. Page General, Webhook: select Active and set the Webhook URL to ${origin}/api/sync/github. Leave the secret empty; kioku sync init sets it. Select Save changes.
  4. Page General, Private keys: select Generate a private key. GitHub downloads a .pem file.
  5. If the App is installed somewhere already, accept the new permissions on the installation.`
}

export async function signInClientId(session: Session, origin: string): Promise<string> {
  const url = `${origin}/login`
  session.say(`GET ${url} (the redirect names the client ID of the sign-in App)`)
  const response = await session.fetch(url, { redirect: 'manual' })
  const location = URL.parse(response.headers.get('location') ?? '')
  const clientId = location?.origin === 'https://github.com' && location.pathname === '/login/oauth/authorize'
    ? location.searchParams.get('client_id')
    : null
  if (!clientId)
    throw new Error(`GET ${url} did not redirect to GitHub sign-in (HTTP ${response.status}). Check that ${origin} is your Kioku.`)
  return clientId
}

interface GitHubAppInfo {
  id: number
  slug: string
  client_id: string
  permissions?: Record<string, string>
  events?: string[]
}

export interface ConnectedApp {
  app: SyncApp
  webhookSecret: string
}

async function connectSignInApp(session: Session, options: { origin: string, privateKeyFile?: string }): Promise<ConnectedApp> {
  const { origin } = options
  session.io.info(appSettingsSteps(origin))
  const hook = `${origin}/api/sync/github`
  if (!options.privateKeyFile) {
    if (!session.dryRun)
      throw new Error('Do the steps above, then run the command again with --private-key-file <path of the .pem file>.')
    session.say('Would read the private key from --private-key-file, sign an App JWT with the client ID from the /login redirect and GET https://api.github.com/app to check the key, the permission and the event.')
    session.say(`Would PATCH https://api.github.com/app/hook/config with the URL ${hook} and a new random webhook secret.`)
    return {
      app: { id: '<app id>', slug: '<app slug>', privateKey: '<private key>' },
      webhookSecret: '<webhook secret>',
    }
  }
  const privateKey = session.masker.add(toPkcs8(await readFile(options.privateKeyFile, 'utf8')))
  const clientId = await signInClientId(session, origin)
  const jwt = appJwt(clientId, privateKey)
  session.say('GET https://api.github.com/app (as the App)')
  const response = await session.fetch('https://api.github.com/app', {
    headers: appHeaders(jwt),
  })
  if (response.status === 401)
    throw new Error(`GitHub refused the key in ${options.privateKeyFile} for the sign-in App ${clientId}. Generate a private key on the page of that App.`)
  if (!response.ok)
    throw new Error(`GET https://api.github.com/app returned HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`)
  const found = await response.json() as GitHubAppInfo
  if (found.client_id !== clientId)
    throw new Error(`The key in ${options.privateKeyFile} belongs to the App ${found.slug}, not to the sign-in App ${clientId}.`)
  const missing = [
    found.permissions?.contents === 'write'
      ? undefined
      : 'step 1 (Contents: Read and write)',
    found.events?.includes('push')
      ? undefined
      : 'step 2 (the Push event)',
  ].filter(step => step !== undefined)
  if (missing.length > 0)
    throw new Error(`The App ${found.slug} does not have ${missing.join(' and ')}. Do the steps above, then run the command again.`)
  session.say(`The key belongs to the sign-in App ${found.slug} (ID ${found.id}), which has Contents write and the Push event.`)

  const webhookSecret = session.masker.add(randomBytes(32).toString('hex'))
  if (session.dryRun) {
    session.say(`Would PATCH https://api.github.com/app/hook/config with the URL ${hook} and a new random webhook secret.`)
  }
  else {
    session.say(`PATCH https://api.github.com/app/hook/config (URL ${hook}, a new webhook secret)`)
    const patched = await session.fetch('https://api.github.com/app/hook/config', {
      method: 'PATCH',
      headers: {
        ...appHeaders(jwt),
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        url: hook,
        content_type: 'json',
        secret: webhookSecret,
        insecure_ssl: '0',
      }),
    })
    if (!patched.ok)
      throw new Error(`PATCH https://api.github.com/app/hook/config returned HTTP ${patched.status}: ${(await patched.text()).slice(0, 200)}`)
  }
  return {
    app: {
      id: String(found.id),
      slug: found.slug,
      privateKey,
    },
    webhookSecret,
  }
}

async function askToInstall(session: Session, slug: string, repo: string, yes: boolean): Promise<void> {
  const url = `https://github.com/apps/${slug}/installations/new`
  session.io.info(`Install the App ${slug} on ${repo} only: open ${url}, choose "Only select repositories" and select ${repo}.`)
  if (!session.dryRun && !yes && await session.io.confirm('Open it in your browser now?', true))
    await openBrowser(session, url)
}

async function waitForAppSlug(session: Session, origin: string, token: string, poll: Poll): Promise<string> {
  const deadline = Date.now() + poll.limitMs
  for (;;) {
    const { app } = await readSyncStatus(session, origin, token)
    if (app)
      return app.slug
    if (Date.now() >= deadline)
      throw new Error(`The Worker has the GitHub App secrets, but ${origin}/api/sync reports no App. Check GITHUB_SYNC_APP_ID, GITHUB_SYNC_PRIVATE_KEY and GITHUB_SYNC_WEBHOOK_SECRET in the Worker logs, or delete them with cf workers secrets delete and run the command again.`)
    await session.sleep(poll.intervalMs)
  }
}

export interface SeedResult { status: 'seeded', commit: string, files: number }

export async function seed(session: Session, options: { origin: string, token: string, vault: string, poll: Poll }): Promise<SeedResult> {
  const url = `${options.origin}/api/sync/seed?vault=${encodeURIComponent(options.vault)}`
  session.say(`POST ${url}`)
  const deadline = Date.now() + options.poll.limitMs
  for (;;) {
    const response = await session.fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${options.token}` },
    })
    if (response.status === 401 || response.status === 403)
      throw refusedToken(options.origin, response.status)
    const body = await response.json().catch(() => ({})) as { status?: string, commit?: string, files?: number, message?: string }
    if (response.ok && body.status === 'seeded' && typeof body.commit === 'string' && typeof body.files === 'number')
      return { status: 'seeded', commit: body.commit, files: body.files }
    const retry = response.status === 503 || (response.status === 409 && (body.status === 'disabled' || body.status === 'not_installed'))
    if (!retry || Date.now() >= deadline) {
      throw new Error(`POST ${url} returned HTTP ${response.status}${body.status
        ? ` (${body.status})`
        : ''}: ${body.message ?? JSON.stringify(body).slice(0, 300)}`)
    }
    await session.sleep(options.poll.intervalMs)
  }
}

async function checkVault(session: Session, origin: string, vault: string): Promise<void> {
  const url = `${origin}/api/health`
  if (session.dryRun) {
    session.say(`Would GET ${url} and refuse a vault that the Worker does not have.`)
    return
  }
  session.say(`GET ${url}`)
  const response = await session.fetch(url)
  const body = await response.json().catch(() => undefined) as { vaults?: { name?: unknown }[] } | undefined
  const names = Array.isArray(body?.vaults)
    ? body.vaults.map(v => v.name).filter(name => typeof name === 'string')
    : undefined
  if (!names)
    throw new Error(`GET ${url} returned HTTP ${response.status} without a vault list. Deploy Kioku with kioku init, then run the command again.`)
  if (!names.includes(vault))
    throw new Error(`The Worker has no vault ${vault}. Its vaults are ${names.join(', ')}. Nothing changed.`)
}

function repoOf(remote: string): string {
  return remote.slice(0, remote.indexOf('@')).toLowerCase()
}

export async function syncInit(session: Session, options: SyncInitOptions): Promise<void> {
  const poll = { intervalMs: options.pollIntervalMs ?? 3000, limitMs: options.pollLimitMs ?? 180_000 }
  const install = { intervalMs: poll.intervalMs, limitMs: options.installTimeoutMs ?? 900_000 }
  checkNames(options)
  if (session.dryRun)
    session.io.info('Dry run: kioku sync init runs read-only commands, passes --dry-run to cf for each change, and changes nothing.')
  else if (!options.token)
    throw new Error('Set KIOKU_TOKEN to a personal access token with the memory:admin scope and the vault. Create one at <origin>/settings/tokens.')
  if (options.token)
    session.masker.add(options.token)

  const checkout = findCheckout(options.cwd)
  session.say(`1. Account (Kioku checkout ${checkout.root})`)
  const account = await selectAccount(session, createCf(session, { bin: checkout.cfBin, cwd: checkout.worker }), options.account)
  const cf = createCf(session, { bin: checkout.cfBin, cwd: checkout.worker, accountId: account.id })
  const origin = await chooseOrigin(session, cf, options.origin)
  session.say(`Cloudflare account: ${account.name} (${account.id}). Public origin: ${origin}`)
  await checkVault(session, origin, options.vault)

  session.say(`2. Repository ${options.repo}`)
  await ensureRepository(session, {
    cwd: checkout.root,
    repo: options.repo,
    branch: options.branch,
    vault: options.vault,
  })

  session.say('3. GitHub App')
  const existing = await workerSecretNames(cf)
  const hasApp = APP_SYNC_SECRET_NAMES.every(name => existing.has(name))
  let status: SyncStatus = { app: null, remotes: {} }
  if (SYNC_SECRET_NAMES.some(name => existing.has(name))) {
    if (options.token)
      status = await readSyncStatus(session, origin, options.token)
    else
      session.say(`Would GET ${origin}/api/sync to read the App and the other vaults. Without KIOKU_TOKEN, the dry run assumes there are none.`)
  }
  if (existing.has('GITHUB_SYNC_REPOS') && !status.app && options.token)
    throw new Error(`The Worker has the sync secrets, but ${origin}/api/sync reports no App. Check GITHUB_SYNC_APP_ID, GITHUB_SYNC_PRIVATE_KEY and GITHUB_SYNC_WEBHOOK_SECRET in the Worker logs, or delete them with cf workers secrets delete and run the command again.`)
  const target = `${options.repo}@${options.branch}`
  const previous = status.remotes[options.vault]
  const owner = Object.entries(status.remotes).find(([vault, remote]) => vault !== options.vault && repoOf(remote) === options.repo.toLowerCase())
  if (owner)
    throw new Error(`The vault ${owner[0]} syncs with ${owner[1]}. One repository can sync with one vault only, so choose another repository for ${options.vault}. Nothing changed on the Worker.`)
  if (previous && previous !== target && !await session.io.confirm(`The vault ${options.vault} syncs with ${previous}. Replace it with ${target}?`, false))
    throw new Error(`The vault ${options.vault} keeps syncing with ${previous}. Nothing changed on the Worker.`)
  let connected: ConnectedApp | undefined
  if (hasApp) {
    session.say(`The Worker has the secrets of the GitHub App${status.app
      ? ` ${status.app.slug}`
      : ''}. kioku sync init uses that App.`)
  }
  else {
    connected = await connectSignInApp(session, { origin, privateKeyFile: options.privateKeyFile })
  }

  session.say('4. Secrets')
  const secrets: Partial<Record<SyncSecretName, string>> = {}
  if (connected) {
    secrets.GITHUB_SYNC_APP_ID = connected.app.id
    secrets.GITHUB_SYNC_PRIVATE_KEY = connected.app.privateKey
    secrets.GITHUB_SYNC_WEBHOOK_SECRET = connected.webhookSecret
  }
  if (previous !== target || !existing.has('GITHUB_SYNC_REPOS')) {
    const remotes = { ...status.remotes, [options.vault]: target }
    secrets.GITHUB_SYNC_REPOS = JSON.stringify(Object.fromEntries(Object.entries(remotes).sort(([a], [b]) => a.localeCompare(b))))
  }
  await uploadSecrets(session, cf, secrets)

  session.say(`5. Install on ${options.repo}`)
  let seedPoll = poll
  if (session.dryRun) {
    await askToInstall(session, connected?.app.slug ?? status.app?.slug ?? '<app slug>', options.repo, options.yes)
    session.say(`Would wait until the App is installed on ${options.repo}.`)
  }
  else if (connected) {
    session.say(`GET https://api.github.com/repos/${options.repo}/installation (as the App)`)
    if (await findInstallation(session, connected.app, options.repo) === undefined) {
      await askToInstall(session, connected.app.slug, options.repo, options.yes)
      session.io.info('Waiting for the installation...')
      await waitForInstallation(session, connected.app, options.repo, install)
    }
    session.say(`The App ${connected.app.slug} is installed on ${options.repo}.`)
  }
  else if (previous === target) {
    session.say(`The vault ${options.vault} syncs with ${target} already.`)
  }
  else {
    const slug = status.app?.slug ?? await waitForAppSlug(session, origin, options.token!, poll)
    await askToInstall(session, slug, options.repo, options.yes)
    session.io.info('The seed step waits until the installation is done.')
    seedPoll = install
  }

  session.say(`6. Seed ${options.repo}`)
  if (session.dryRun) {
    session.say(`Would POST ${origin}/api/sync/seed?vault=${options.vault} with KIOKU_TOKEN, and retry while it answers 409 disabled or not_installed, or 503.`)
    session.io.info('\nDry run complete. Nothing changed.')
    return
  }
  const seeded = await seed(session, {
    origin,
    token: options.token!,
    vault: options.vault,
    poll: seedPoll,
  })
  session.io.info(`
The vault ${options.vault} syncs with ${target} (seed commit ${seeded.commit}, ${seeded.files} notes).

Next steps:
  - Clone https://github.com/${options.repo} and open the folder as an Obsidian vault.
  - Set up the Obsidian Git plugin as docs/sync.md says.`)
}
