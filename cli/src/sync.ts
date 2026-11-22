import type { Cf } from './cf.ts'
import type { SyncAppCredentials } from './github-app.ts'
import type { RunResult, Session } from './session.ts'
import { Buffer } from 'node:buffer'
import { sign } from 'node:crypto'
import { createCf } from './cf.ts'
import { GITHUB_NEW_APP_URL, readSyncApp, runManifestFlow, syncAppManifest } from './github-app.ts'
import { chooseOrigin, findCheckout, githubUser, openBrowser, selectAccount, WORKER_NAME, workerSecretNames } from './init.ts'
import { withSecretFile } from './secret-file.ts'
import { formatCommand } from './session.ts'

export const SYNC_SECRET_NAMES = [
  'GITHUB_SYNC_APP_ID',
  'GITHUB_SYNC_PRIVATE_KEY',
  'GITHUB_SYNC_WEBHOOK_SECRET',
  'GITHUB_SYNC_REPOS',
] as const
export type SyncSecretName = typeof SYNC_SECRET_NAMES[number]
const APP_SECRETS = SYNC_SECRET_NAMES.slice(0, 3)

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

export function appJwt(appId: string, privateKey: string, now = Date.now()): string {
  const iat = Math.floor(now / 1000) - 60
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat, exp: iat + 540, iss: appId })}`
  return `${unsigned}.${sign('sha256', Buffer.from(unsigned), privateKey).toString('base64url')}`
}

export async function findInstallation(session: Session, app: SyncAppCredentials, repo: string): Promise<number | undefined> {
  const url = `https://api.github.com/repos/${repo}/installation`
  const response = await session.fetch(url, {
    headers: {
      'accept': 'application/vnd.github+json',
      'authorization': `Bearer ${appJwt(app.id, app.privateKey)}`,
      'user-agent': 'kioku-cli',
      'x-github-api-version': '2022-11-28',
    },
  })
  if (response.ok)
    return ((await response.json()) as { id: number }).id
  if (response.status !== 404)
    throw new Error(`GET ${url} returned HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`)
  return undefined
}

export async function waitForInstallation(session: Session, app: SyncAppCredentials, repo: string, poll: Poll): Promise<number> {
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

async function createSyncApp(session: Session, options: { origin: string, login?: string, yes: boolean, timeoutMs: number }): Promise<SyncAppCredentials> {
  const appName = await session.io.ask('Name of the new sync GitHub App (it must be unique on GitHub)', `kioku-sync-${options.login ?? 'self-hosted'}`.slice(0, 34))
  if (session.dryRun) {
    session.say(`Would serve a loopback page that posts this manifest to ${GITHUB_NEW_APP_URL}?state=<random>:`)
    session.say(JSON.stringify(syncAppManifest(appName, options.origin, 'http://127.0.0.1:<port>/created'), null, 2))
    session.say('Would then POST https://api.github.com/app-manifests/<code>/conversions and keep the App ID, the private key (converted to PKCS#8) and the webhook secret.')
    return {
      id: '<app id>',
      slug: appName,
      privateKey: '<private key>',
      webhookSecret: '<webhook secret>',
    }
  }
  const app = await runManifestFlow(session, {
    manifest: redirectUrl => syncAppManifest(appName, options.origin, redirectUrl),
    read: readSyncApp,
    timeoutMs: options.timeoutMs,
    onReady: async (url) => {
      session.io.info(`Open ${url} to create the GitHub App ${appName}. GitHub asks you to confirm once.`)
      if (!options.yes && await session.io.confirm('Open it in your browser now?', true))
        await openBrowser(session, url)
      session.io.info('Waiting for GitHub...')
    },
  })
  session.masker.add(app.privateKey)
  session.say(`Created the GitHub App ${app.slug} (ID ${app.id}). Kioku keeps its ID, its private key in PKCS#8 and its webhook secret.`)
  return app
}

async function askToInstall(session: Session, slug: string, repo: string, yes: boolean): Promise<void> {
  const url = `https://github.com/apps/${slug}/installations/new`
  session.io.info(`Install the App ${slug} on ${repo} only: open ${url}, choose "Only select repositories" and select ${repo}.`)
  if (!session.dryRun && !yes && await session.io.confirm('Open it in your browser now?', true))
    await openBrowser(session, url)
}

export async function uploadSecrets(session: Session, cf: Cf, secrets: Partial<Record<SyncSecretName, string>>): Promise<void> {
  const names = Object.keys(secrets) as SyncSecretName[]
  if (names.length === 0) {
    session.say('The Worker has every sync secret with the right value. Nothing to upload.')
    return
  }
  const body = {
    secrets: Object.fromEntries(names.map(name => [
      name,
      { type: 'secret_text', name, text: secrets[name] },
    ])),
  }
  await withSecretFile('sync-secrets.json', JSON.stringify(body), async (path) => {
    session.say(`Wrote ${names.join(', ')} to ${path} (mode 0600). It is deleted after the upload.`)
    await cf.change([
      'workers',
      'secrets',
      'bulk-edit',
      '--worker',
      WORKER_NAME,
      '--file',
      path,
    ])
  })
}

export type SeedResult
  = | { status: 'seeded', commit: string, files: number }
    | { status: 'already_seeded' }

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
    if (response.status === 409 && body.status === 'already_seeded')
      return { status: 'already_seeded' }
    const retry = response.status === 503 || (response.status === 409 && body.status === 'disabled')
    if (!retry || Date.now() >= deadline) {
      throw new Error(`POST ${url} returned HTTP ${response.status}${body.status
        ? ` (${body.status})`
        : ''}: ${body.message ?? JSON.stringify(body).slice(0, 300)}`)
    }
    await session.sleep(options.poll.intervalMs)
  }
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

  session.say(`2. Repository ${options.repo}`)
  await ensureRepository(session, {
    cwd: checkout.root,
    repo: options.repo,
    branch: options.branch,
    vault: options.vault,
  })

  session.say('3. Sync GitHub App')
  const existing = await workerSecretNames(cf)
  let status: SyncStatus = { app: null, remotes: {} }
  if (SYNC_SECRET_NAMES.some(name => existing.has(name))) {
    if (options.token)
      status = await readSyncStatus(session, origin, options.token)
    else
      session.say(`Would GET ${origin}/api/sync to read the App and the other vaults. Without KIOKU_TOKEN, the dry run assumes there are none.`)
  }
  const target = `${options.repo}@${options.branch}`
  const previous = status.remotes[options.vault]
  let created: SyncAppCredentials | undefined
  let slug: string
  if (APP_SECRETS.every(name => existing.has(name))) {
    if (!status.app && !session.dryRun)
      throw new Error(`The Worker has the sync App secrets, but ${origin}/api/sync reports no App. Check GITHUB_SYNC_APP_ID and GITHUB_SYNC_PRIVATE_KEY, or delete them with cf workers secrets delete to create a new App.`)
    slug = status.app?.slug ?? '<app slug>'
    session.say(`The Worker has the sync App ${slug}. kioku sync init keeps it.`)
  }
  else {
    created = await createSyncApp(session, {
      origin,
      login: (await githubUser(session, checkout.root)).login,
      yes: options.yes,
      timeoutMs: install.limitMs,
    })
    slug = created.slug
  }

  session.say(`4. Install on ${options.repo}`)
  let seedPoll = poll
  if (session.dryRun) {
    await askToInstall(session, slug, options.repo, options.yes)
    session.say(`Would wait until GET https://api.github.com/repos/${options.repo}/installation answers for the App.`)
  }
  else if (created) {
    session.say(`GET https://api.github.com/repos/${options.repo}/installation (as the App)`)
    if (await findInstallation(session, created, options.repo) === undefined) {
      await askToInstall(session, slug, options.repo, options.yes)
      session.io.info('Waiting for the installation...')
      await waitForInstallation(session, created, options.repo, install)
    }
    session.say(`The App ${slug} is installed on ${options.repo}.`)
  }
  else if (previous === target) {
    session.say(`The vault ${options.vault} syncs with ${target} already.`)
  }
  else {
    await askToInstall(session, slug, options.repo, options.yes)
    session.io.info('The seed step waits until the installation is done.')
    seedPoll = install
  }

  session.say('5. Secrets')
  if (previous && previous !== target && !await session.io.confirm(`The vault ${options.vault} syncs with ${previous}. Replace it with ${target}?`, false))
    throw new Error(`The vault ${options.vault} keeps syncing with ${previous}. Nothing changed on the Worker.`)
  const secrets: Partial<Record<SyncSecretName, string>> = {}
  if (created) {
    secrets.GITHUB_SYNC_APP_ID = created.id
    secrets.GITHUB_SYNC_PRIVATE_KEY = created.privateKey
    secrets.GITHUB_SYNC_WEBHOOK_SECRET = session.masker.add(created.webhookSecret)
  }
  if (previous !== target || !existing.has('GITHUB_SYNC_REPOS')) {
    const remotes = { ...status.remotes, [options.vault]: target }
    secrets.GITHUB_SYNC_REPOS = JSON.stringify(Object.fromEntries(Object.entries(remotes).sort(([a], [b]) => a.localeCompare(b))))
  }
  await uploadSecrets(session, cf, secrets)

  session.say(`6. Seed ${options.repo}`)
  if (session.dryRun) {
    session.say(`Would POST ${origin}/api/sync/seed?vault=${options.vault} with KIOKU_TOKEN, and retry while it answers 409 disabled or 503.`)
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
The vault ${options.vault} syncs with ${target}${seeded.status === 'seeded'
  ? ` (seed commit ${seeded.commit}, ${seeded.files} notes)`
  : ' (the repository was seeded before)'}.

Next steps:
  - Clone https://github.com/${options.repo} and open the folder as an Obsidian vault.
  - Set up the Obsidian Git plugin as docs/sync.md says.`)
}
