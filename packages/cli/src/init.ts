import type { Cf } from './cf.ts'
import type { GitHubAppCredentials } from './github-app.ts'
import type { Session } from './session.ts'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { connectBuilds } from './builds.ts'
import { createCf, isApiError } from './cf.ts'
import { GITHUB_NEW_APP_URL, githubAppManifest, LOCAL_CALLBACK, readApp, runManifestFlow } from './github-app.ts'
import { parsePublicOrigin } from './origin.ts'
import { withSecretFile } from './secret-file.ts'
import { CommandError } from './session.ts'

export const WORKER_NAME = 'kioku'
export const VECTORIZE_INDEX = 'kioku-notes'
export const METADATA_INDEXES = ['type', 'status', 'path_prefix'] as const
export const SECRET_NAMES = [
  'GITHUB_CLIENT_ID',
  'GITHUB_CLIENT_SECRET',
  'COOKIE_SECRET',
  'ALLOWED_GITHUB_IDS',
] as const
export type SecretName = typeof SECRET_NAMES[number]
export const APP_SYNC_SECRET_NAMES = [
  'GITHUB_SYNC_APP_ID',
  'GITHUB_SYNC_PRIVATE_KEY',
  'GITHUB_SYNC_WEBHOOK_SECRET',
] as const
export type AppSyncSecretName = typeof APP_SYNC_SECRET_NAMES[number]

export interface InitOptions {
  cwd: string
  yes: boolean
  rotateGithub: boolean
  builds: boolean
  account?: string
  origin?: string
  pollIntervalMs?: number
  pollLimitMs?: number
  githubTimeoutMs?: number
}

export interface Checkout {
  root: string
  worker: string
  cfBin: string
}

export function findCheckout(start: string): Checkout {
  for (let directory = start; ; directory = dirname(directory)) {
    const packageFile = join(directory, 'package.json')
    if (existsSync(join(directory, 'packages', 'worker', 'cloudflare.config.ts')) && existsSync(packageFile)
      && (JSON.parse(readFileSync(packageFile, 'utf8')) as { name?: string }).name === 'kioku') {
      const cfBin = join(directory, 'packages', 'worker', 'node_modules', '.bin', 'cf')
      if (!existsSync(cfBin))
        throw new Error(`The cf CLI is not installed in ${join(directory, 'packages', 'worker')}. Run pnpm install in ${directory}, then run kioku init again.`)
      return {
        root: directory,
        worker: join(directory, 'packages', 'worker'),
        cfBin,
      }
    }
    if (dirname(directory) === directory)
      throw new Error(`kioku init must run inside a Kioku checkout, because it deploys worker/. No Kioku checkout contains ${start}. Clone https://github.com/hannoeru/kioku and run pnpm kioku init there.`)
  }
}

interface Whoami {
  authenticated: boolean
  accounts?: { id: string, name: string }[]
}

export async function selectAccount(session: Session, cf: Cf, wanted: string | undefined): Promise<{ id: string, name: string }> {
  const whoami = await cf.read<Whoami>(['auth', 'whoami', '--json'])
  if (!whoami.authenticated)
    throw new Error('cf is not signed in. Run pnpm --dir worker exec cf auth login, then run kioku init again.')
  const accounts = whoami.accounts ?? []
  if (wanted) {
    const account = accounts.find(a => a.id === wanted)
    if (!account)
      throw new Error(`cf cannot reach the account ${wanted}. Choose one of: ${accounts.map(a => `${a.id} (${a.name})`).join(', ')}.`)
    return account
  }
  if (accounts.length === 1)
    return accounts[0]!
  if (accounts.length === 0)
    throw new Error('cf is signed in, but it cannot reach any Cloudflare account.')
  accounts.forEach((a, i) => session.io.info(`  ${i + 1}. ${a.name} (${a.id})`))
  const answer = await session.io.ask('Which account? Type the number')
  const account = accounts[Number(answer) - 1]
  if (!account)
    throw new Error(`${JSON.stringify(answer)} is not an account number.`)
  return account
}

interface WorkerSummary {
  name: string
  subdomain?: { url?: string }
}

export async function workersDevSubdomain(cf: Cf): Promise<string | undefined> {
  const workers = await cf.read<WorkerSummary[]>(['workers', 'list', '--per-page', '1'])
  const worker = workers[0]
  const host = worker?.subdomain?.url
    ? URL.parse(worker.subdomain.url)?.hostname
    : undefined
  const prefix = `${worker?.name}.`
  if (!host?.startsWith(prefix) || !host.endsWith('.workers.dev'))
    return undefined
  return host.slice(prefix.length, -'.workers.dev'.length)
}

export async function chooseOrigin(session: Session, cf: Cf, flag: string | undefined): Promise<string> {
  if (flag)
    return parsePublicOrigin(flag)
  const subdomain = await workersDevSubdomain(cf)
  const fallback = subdomain
    ? `https://${WORKER_NAME}.${subdomain}.workers.dev`
    : undefined
  if (!fallback)
    session.io.info('This account has no Worker yet, so kioku init cannot find its workers.dev subdomain.')
  return parsePublicOrigin(await session.io.ask('Public origin of Kioku (your workers.dev URL or a custom domain)', fallback))
}

interface VectorizeIndex {
  name: string
  config?: { dimensions?: number, metric?: string }
}

export async function ensureVectorize(session: Session, cf: Cf, options: { intervalMs: number, limitMs: number }): Promise<void> {
  const indexes = await cf.read<VectorizeIndex[]>(['vectorize', 'list'])
  const index = indexes.find(i => i.name === VECTORIZE_INDEX)
  if (index) {
    if (index.config?.dimensions !== 1024 || index.config.metric !== 'cosine')
      throw new Error(`The Vectorize index ${VECTORIZE_INDEX} exists with ${index.config?.dimensions} dimensions and metric ${index.config?.metric}. Kioku needs 1024 and cosine. Delete or rename that index, then run kioku init again.`)
    session.say(`Vectorize index ${VECTORIZE_INDEX} exists.`)
  }
  else {
    await cf.change([
      'vectorize',
      'create',
      '--name',
      VECTORIZE_INDEX,
      '--index-config-dimensions',
      '1024',
      '--index-config-metric',
      'cosine',
      '--description',
      'Kioku note chunks (bge-m3)',
    ])
  }
  const listed = async () => new Set((await cf.read<{ metadataIndexes?: { propertyName: string }[] }>([
    'vectorize',
    'metadata-index',
    'list',
    '--index-name',
    VECTORIZE_INDEX,
  ])).metadataIndexes?.map(m => m.propertyName))
  const present = index
    ? await listed()
    : new Set<string>()
  const missing = METADATA_INDEXES.filter(p => !present.has(p))
  if (missing.length === 0) {
    session.say('Vectorize metadata indexes exist.')
    return
  }
  for (const property of missing) {
    await cf.change([
      'vectorize',
      'metadata-index',
      'create',
      VECTORIZE_INDEX,
      '--property-name',
      property,
      '--index-type',
      'string',
    ])
  }
  if (session.dryRun)
    return
  const deadline = Date.now() + options.limitMs
  for (;;) {
    const now = await listed()
    if (METADATA_INDEXES.every(p => now.has(p)))
      return
    if (Date.now() >= deadline)
      throw new Error(`Cloudflare did not list the metadata indexes ${METADATA_INDEXES.filter(p => !now.has(p)).join(', ')} within ${Math.round(options.limitMs / 1000)} seconds. Run kioku init again to check them.`)
    await session.sleep(options.intervalMs)
  }
}

export async function workerSecretNames(cf: Cf): Promise<Set<string>> {
  try {
    const secrets = await cf.read<{ name: string }[]>([
      'workers',
      'secrets',
      'list',
      '--worker',
      WORKER_NAME,
    ])
    return new Set(secrets.map(s => s.name))
  }
  catch (error) {
    if (isApiError(error, 10007))
      return new Set()
    throw error
  }
}

async function optional(session: Session, command: string, args: string[], cwd: string): Promise<string | undefined> {
  try {
    const result = await session.run(command, args, { cwd })
    return result.code === 0
      ? result.stdout.trim()
      : undefined
  }
  catch {
    return undefined
  }
}

export async function githubUser(session: Session, cwd: string): Promise<{ id?: string, login?: string }> {
  const out = await optional(session, 'gh', [
    'api',
    'user',
    '--jq',
    '[.id, .login] | @tsv',
  ], cwd)
  const [id, login] = out?.split('\t') ?? []
  return {
    id: id && /^\d+$/.test(id)
      ? id
      : undefined,
    login: login || undefined,
  }
}

export async function openBrowser(session: Session, url: string): Promise<void> {
  const [command, args] = process.platform === 'darwin'
    ? [
        'open',
        [url],
      ]
    : process.platform === 'win32'
      ? [
          'cmd',
          ['/c', 'start', '', url],
        ]
      : [
          'xdg-open',
          [url],
        ]
  await session.run(command, args)
}

export async function createGitHubApp(session: Session, options: { origin: string, login?: string, yes: boolean, timeoutMs: number }): Promise<GitHubAppCredentials> {
  const appName = await session.io.ask('Name of the new GitHub App (it must be unique on GitHub)', `kioku-${options.login ?? 'self-hosted'}`.slice(0, 34))
  if (session.dryRun) {
    session.say(`Would serve a loopback page that posts this manifest to ${GITHUB_NEW_APP_URL}?state=<random>:`)
    session.say(JSON.stringify(githubAppManifest(appName, options.origin, 'http://127.0.0.1:<port>/created'), null, 2))
    session.say('Would then POST https://api.github.com/app-manifests/<code>/conversions and keep the client ID, the client secret, the App ID, the private key (converted to PKCS#8) and the webhook secret.')
    return {
      clientId: '<GitHub App client ID>',
      clientSecret: '<GitHub App client secret>',
      id: '<GitHub App ID>',
      slug: appName,
      privateKey: '<GitHub App private key>',
      webhookSecret: '<GitHub App webhook secret>',
    }
  }
  const app = await runManifestFlow(session, {
    manifest: redirectUrl => githubAppManifest(appName, options.origin, redirectUrl),
    read: readApp,
    timeoutMs: options.timeoutMs,
    onReady: async (url) => {
      session.io.info(`Open ${url} to create the GitHub App ${appName}. GitHub asks you to confirm once.`)
      if (!options.yes && await session.io.confirm('Open it in your browser now?', true))
        await openBrowser(session, url)
      session.io.info('Waiting for GitHub...')
    },
  })
  session.masker.add(app.privateKey)
  session.say(`Created the GitHub App ${app.slug} (ID ${app.id}${app.htmlUrl
    ? `, ${app.htmlUrl}`
    : ''}). Kioku keeps its client ID, client secret, private key in PKCS#8 and webhook secret.`)
  return app
}

export async function collectSecrets(session: Session, options: { existing: Set<string>, github?: GitHubAppCredentials, githubId?: string }): Promise<Partial<Record<SecretName, string>>> {
  const secrets: Partial<Record<SecretName, string>> = {}
  if (options.github) {
    secrets.GITHUB_CLIENT_ID = options.github.clientId
    secrets.GITHUB_CLIENT_SECRET = session.masker.add(options.github.clientSecret)
  }
  if (!options.existing.has('COOKIE_SECRET'))
    secrets.COOKIE_SECRET = session.masker.add(randomBytes(48).toString('base64url'))
  if (!options.existing.has('ALLOWED_GITHUB_IDS')) {
    const ids = (options.githubId ?? await session.io.ask('Your numeric GitHub user ID (gh api user --jq .id); separate more IDs with commas')).replaceAll(' ', '')
    if (!/^\d+(?:,\d+)*$/.test(ids))
      throw new Error(`ALLOWED_GITHUB_IDS must be numeric GitHub user IDs separated by commas. Got ${JSON.stringify(ids)}.`)
    secrets.ALLOWED_GITHUB_IDS = ids
  }
  for (const name of SECRET_NAMES) {
    if (options.existing.has(name) && !(name in secrets))
      session.say(`Secret ${name} exists on the Worker. kioku init keeps it.`)
  }
  return secrets
}

export function appSyncSecrets(app: GitHubAppCredentials): Record<AppSyncSecretName, string> {
  return {
    GITHUB_SYNC_APP_ID: app.id,
    GITHUB_SYNC_PRIVATE_KEY: app.privateKey,
    GITHUB_SYNC_WEBHOOK_SECRET: app.webhookSecret,
  }
}

export async function uploadSecrets(session: Session, cf: Cf, secrets: Record<string, string>): Promise<void> {
  const names = Object.keys(secrets)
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

export async function deploy(session: Session, cf: Cf, origin: string, secrets: Partial<Record<SecretName, string>>): Promise<void> {
  const env = { KIOKU_PUBLIC_ORIGIN: origin }
  const names = Object.keys(secrets)
  if (names.length === 0) {
    await cf.change(['deploy'], { env, interactive: true })
    return
  }
  await withSecretFile('secrets.json', JSON.stringify(secrets), async (path) => {
    session.say(`Wrote ${names.join(', ')} to ${path} (mode 0600). It is deleted after the deploy.`)
    await cf.change(['deploy', '--secrets-file', path], { env, interactive: true })
  })
}

interface Health {
  ok?: boolean
  vaults?: { trigram?: boolean }[]
}

export async function checkDeploy(session: Session, origin: string, options: { intervalMs: number, limitMs: number }): Promise<void> {
  const healthUrl = `${origin}/api/health`
  if (session.dryRun) {
    session.say(`Would GET ${healthUrl} until it returns ok and trigram true, then POST ${origin}/mcp and expect 401.`)
    return
  }
  session.say(`GET ${healthUrl}`)
  const deadline = Date.now() + options.limitMs
  let last = 'no answer'
  for (;;) {
    try {
      const response = await session.fetch(healthUrl)
      const health = await response.json() as Health
      if (response.ok && health.ok === true && health.vaults?.length && health.vaults.every(vault => vault.trigram === true))
        break
      last = `HTTP ${response.status} ${JSON.stringify(health)}`
    }
    catch (error) {
      last = (error as Error).message
    }
    if (Date.now() >= deadline)
      throw new Error(`${healthUrl} did not report ok and trigram true within ${Math.round(options.limitMs / 1000)} seconds. Last answer: ${last}.`)
    await session.sleep(options.intervalMs)
  }
  session.say(`${healthUrl}: ok, trigram true.`)
  session.say(`POST ${origin}/mcp`)
  const mcp = await session.fetch(`${origin}/mcp`, { method: 'POST' })
  if (mcp.status !== 401)
    throw new Error(`POST ${origin}/mcp without a token returned ${mcp.status}, not 401.`)
  session.say(`POST ${origin}/mcp without a token: 401.`)
}

function syncSecretsHint(missing: readonly string[], settingsUrl: string): string {
  return `The Worker does not have ${missing.join(', ')}, so Git sync cannot use the sign-in GitHub App. To turn on sync, generate a private key for the App at ${settingsUrl}, then run: KIOKU_TOKEN=<token> pnpm kioku sync init --vault <vault> --repo <you>/<repository> --private-key-file <key.pem> (docs/sync.md).`
}

function lostAppHint(app: GitHubAppCredentials, deployed: boolean): string {
  const settingsUrl = `https://github.com/settings/apps/${app.slug}`
  if (deployed)
    return `The Worker has the sign-in secrets of the GitHub App ${app.slug}. ${syncSecretsHint(APP_SYNC_SECRET_NAMES, settingsUrl)}`
  return `The GitHub App ${app.slug} (${settingsUrl}) exists, but Kioku did not store its credentials. Delete the App on its settings page (Advanced, Delete GitHub App), then run kioku init again.`
}

function nextSteps(origin: string): string {
  return `
Kioku is ready at ${origin}.

Next steps:
  - claude.ai: Settings, Connectors, Add custom connector, URL ${origin}/mcp
  - Claude Code and scripts: create a personal access token at ${origin}/settings/tokens, then follow docs/tokens.md
  - Local development can use the same GitHub App (callback ${LOCAL_CALLBACK}). Put its client ID and a new client secret from the app page in worker/.dev.vars.
  - Edit notes in Obsidian with Git sync: KIOKU_TOKEN=<token> pnpm kioku sync init --vault personal --repo <you>/<repository> (docs/sync.md)
  - Export your memory at any time: KIOKU_TOKEN=<token> pnpm kioku export --origin ${origin}`
}

export async function init(session: Session, options: InitOptions): Promise<void> {
  const poll = { intervalMs: options.pollIntervalMs ?? 2000, limitMs: options.pollLimitMs ?? 180_000 }
  if (session.dryRun)
    session.io.info('Dry run: kioku init runs read-only commands, passes --dry-run to cf for each change, and changes nothing.')

  const checkout = findCheckout(options.cwd)
  session.say(`1. Account (Kioku checkout ${checkout.root})`)
  const account = await selectAccount(session, createCf(session, { bin: checkout.cfBin, cwd: checkout.worker }), options.account)
  session.say(`Cloudflare account: ${account.name} (${account.id})`)
  const cf = createCf(session, { bin: checkout.cfBin, cwd: checkout.worker, accountId: account.id })

  session.say('2. Public origin')
  const origin = await chooseOrigin(session, cf, options.origin)
  session.say(`Public origin: ${origin}`)

  session.say('3. Vectorize')
  await ensureVectorize(session, cf, poll)

  session.say('4. GitHub App')
  const existing = await workerSecretNames(cf)
  const user = await githubUser(session, checkout.root)
  let github: GitHubAppCredentials | undefined
  if (existing.has('GITHUB_CLIENT_ID') && existing.has('GITHUB_CLIENT_SECRET') && !options.rotateGithub) {
    session.say('The Worker has GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET. Skipped (pass --rotate-github to create a new app).')
    const missing = APP_SYNC_SECRET_NAMES.filter(name => !existing.has(name))
    if (missing.length > 0)
      session.io.info(syncSecretsHint(missing, 'https://github.com/settings/apps'))
  }
  else {
    github = await createGitHubApp(session, {
      origin,
      login: user.login,
      yes: options.yes,
      timeoutMs: options.githubTimeoutMs ?? 900_000,
    })
  }

  session.say('5. Secrets and deploy')
  const secrets = await collectSecrets(session, { existing, github, githubId: user.id })
  let deployed = false
  for (;;) {
    try {
      if (!deployed) {
        await deploy(session, cf, origin, secrets)
        deployed = true
      }
      // cf deploy --secrets-file uploads only declared keys, and the production config does not declare the optional GITHUB_SYNC_* secrets.
      if (github)
        await uploadSecrets(session, cf, appSyncSecrets(github))
      break
    }
    catch (error) {
      const retry = error instanceof CommandError && !options.yes
        && await session.io.confirm('cf failed. Retry with the same secrets?', true).catch(() => false)
      if (retry)
        continue
      if (!github)
        throw error
      throw new Error(`${(error as Error).message}\n\n${lostAppHint(github, deployed)}`, { cause: error })
    }
  }

  if (github && existing.has('GITHUB_SYNC_REPOS'))
    session.io.info(`The new GitHub App is not installed on the vault repositories yet. Install it at https://github.com/apps/${github.slug}/installations/new and select each repository in GITHUB_SYNC_REPOS.`)

  session.say('6. Check')
  await checkDeploy(session, origin, poll)

  if (options.builds) {
    session.say('7. Workers Builds')
    await connectBuilds(session, cf, {
      origin,
      root: checkout.root,
      accountId: account.id,
      yes: options.yes,
    })
  }
  session.io.info(session.dryRun
    ? '\nDry run complete. Nothing changed.'
    : nextSteps(origin))
}
