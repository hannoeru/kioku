import type { Cf } from './cf.ts'
import type { Session } from './session.ts'
import { isApiError } from './cf.ts'
import { withSecretFile } from './secret-file.ts'
import { CommandError } from './session.ts'

export const BUILD_TOKEN_NAME = 'kioku build token'
export const BUILD_COMMAND = 'pnpm --filter @kioku/worker exec cf build'
export const DEPLOY_COMMAND = 'pnpm --filter @kioku/worker exec cf deploy'
export const ACCOUNT_PERMISSIONS = [
  'Account Settings Read',
  'Queues Write',
  'Vectorize Write',
  'Workers AI Write',
  'Workers KV Storage Write',
  'Workers R2 Storage Write',
  'Workers Scripts Write',
]
export const USER_PERMISSIONS = ['Memberships Read', 'User Details Read']

interface ApiToken {
  id: string
  value: string
}

interface Repository {
  id: number
  name: string
  default_branch: string
  owner: { id: number, login: string }
}

async function repository(session: Session, root: string): Promise<Repository> {
  const args = ['api', 'repos/{owner}/{repo}']
  session.say(`$ gh ${args.join(' ')}`)
  const result = await session.run('gh', args, { cwd: root }).catch((error: Error) => {
    throw new Error(`--builds needs the GitHub CLI (gh) to find the repository and owner IDs: ${error.message}`)
  })
  if (result.code !== 0)
    throw new CommandError('gh api repos/{owner}/{repo}', result)
  return JSON.parse(result.stdout) as Repository
}

async function workerTag(session: Session, cf: Cf): Promise<string> {
  try {
    return (await cf.read<{ id: string }>(['workers', 'get', 'kioku'])).id
  }
  catch (error) {
    if (session.dryRun && isApiError(error, 10007))
      return '<worker id after the first deploy>'
    throw error
  }
}

async function createApiToken(session: Session, cf: Cf, accountId: string): Promise<ApiToken> {
  const groups = await cf.read<{ id: string, name: string }[]>([
    'user',
    'tokens',
    'permission-groups',
    'list',
  ])
  const permissionGroups = (names: string[]) => names.map((name) => {
    const group = groups.find(g => g.name === name)
    if (!group)
      throw new Error(`cf user tokens permission-groups list has no group named "${name}".`)
    return { id: group.id }
  })
  const user = await cf.read<{ id: string }>(['user', 'get'])
  const policies = [
    {
      effect: 'allow',
      resources: { [`com.cloudflare.api.account.${accountId}`]: '*' },
      permission_groups: permissionGroups(ACCOUNT_PERMISSIONS),
    },
    {
      effect: 'allow',
      resources: { [`com.cloudflare.api.user.${user.id}`]: '*' },
      permission_groups: permissionGroups(USER_PERMISSIONS),
    },
  ]
  const created = await cf.change([
    'user',
    'tokens',
    'create',
    '--name',
    BUILD_TOKEN_NAME,
    '--policies',
    JSON.stringify(policies),
  ])
  if (session.dryRun)
    return { id: '<token id>', value: '<token value>' }
  const token = JSON.parse(created) as { id?: unknown, value?: unknown }
  if (typeof token.id !== 'string' || typeof token.value !== 'string')
    throw new TypeError('cf user tokens create did not return a token ID and value.')
  session.masker.add(token.value)
  session.say(`Created the API token "${BUILD_TOKEN_NAME}" (${token.id}) in your Cloudflare profile.`)
  return { id: token.id, value: token.value }
}

async function pastedApiToken(session: Session, cf: Cf, yes: boolean): Promise<ApiToken> {
  session.io.info([
    `Create the API token in the dashboard instead:`,
    `  https://dash.cloudflare.com/profile/api-tokens, Create Token, Custom token`,
    `  Account permissions (this account only): ${ACCOUNT_PERMISSIONS.join(', ')}`,
    `  User permissions: ${USER_PERMISSIONS.join(', ')}`,
  ].join('\n'))
  if (session.dryRun)
    return { id: '<token id>', value: '<token value>' }
  if (yes)
    throw new Error(`--yes cannot ask for the API token. Run kioku init --builds without --yes, or create the build token "${BUILD_TOKEN_NAME}" first.`)
  const value = session.masker.add((await session.io.secret('Paste the API token (input is hidden)')).trim())
  const env = { CLOUDFLARE_API_TOKEN: value }
  const verified = await cf.read<{ id: string }>(['user', 'tokens', 'verify'], { env })
    .catch(() => cf.read<{ id: string }>(['accounts', 'tokens', 'verify'], { env }))
  return { id: verified.id, value }
}

async function registerBuildToken(session: Session, cf: Cf, token: ApiToken): Promise<string> {
  const body = JSON.stringify({ build_token_name: BUILD_TOKEN_NAME, build_token_secret: token.value, cloudflare_token_id: token.id })
  try {
    const created = await withSecretFile('build-token.json', body, async path => cf.change([
      'builds',
      'tokens',
      'create',
      '--body',
      `@${path}`,
    ]))
    return session.dryRun
      ? '<build token uuid>'
      : (JSON.parse(created) as { build_token_uuid: string }).build_token_uuid
  }
  catch (error) {
    if (error instanceof CommandError)
      error.message += `\nThe API token ${token.id} exists, but Workers Builds did not register it. Delete it at https://dash.cloudflare.com/profile/api-tokens before you run kioku init --builds again.`
    throw error
  }
}

async function buildTokenId(session: Session, cf: Cf, options: { accountId: string, yes: boolean }): Promise<string> {
  const tokens = await cf.read<{ build_token_uuid: string, build_token_name: string }[]>(['builds', 'tokens', 'list'])
  const existing = tokens.find(t => t.build_token_name === BUILD_TOKEN_NAME)
  if (existing) {
    session.say(`Build token "${BUILD_TOKEN_NAME}" exists.`)
    return existing.build_token_uuid
  }
  let token: ApiToken
  try {
    token = await createApiToken(session, cf, options.accountId)
  }
  catch (error) {
    session.io.info(`kioku init could not create the API token: ${session.masker.apply((error as Error).message)}`)
    token = await pastedApiToken(session, cf, options.yes)
  }
  return registerBuildToken(session, cf, token)
}

export async function connectBuilds(session: Session, cf: Cf, options: { origin: string, root: string, accountId: string, yes: boolean }): Promise<void> {
  const tag = await workerTag(session, cf)
  try {
    const current = await cf.read<{ git_repository?: { repo_name?: string, branch?: string } }>(['builds', 'workers', 'get', tag])
    session.say(`Workers Builds is connected (${current.git_repository?.repo_name}, branch ${current.git_repository?.branch}). Skipped.`)
    return
  }
  catch (error) {
    if (!isApiError(error, 12040) && !(session.dryRun && tag.startsWith('<')))
      throw error
  }
  const repo = await repository(session, options.root)
  const tokenId = await buildTokenId(session, cf, options)
  const git = {
    provider_type: 'github',
    provider_account_id: String(repo.owner.id),
    provider_account_name: repo.owner.login,
    repo_id: String(repo.id),
    repo_name: repo.name,
  }
  try {
    await cf.change([
      'builds',
      'repos',
      'connections',
      'replace',
      '--body',
      JSON.stringify(git),
    ])
  }
  catch (error) {
    if (error instanceof CommandError)
      error.message += `\nInstall the Cloudflare Workers and Pages GitHub App on ${repo.owner.login} (dashboard: Workers & Pages, Create, Import a repository), then run kioku init --builds again.`
    throw error
  }
  const settings = {
    build_command: BUILD_COMMAND,
    deploy_command: DEPLOY_COMMAND,
    root_directory: '/',
    build_caching_enabled: true,
    build_token_uuid: tokenId,
    environment_variables: {
      KIOKU_PUBLIC_ORIGIN: { value: options.origin, is_secret: false },
      NODE_VERSION: { value: '26', is_secret: false },
    },
  }
  await cf.change([
    'builds',
    'workers',
    'create',
    tag,
    '--body',
    JSON.stringify({
      git_repository: { ...git, branch: repo.default_branch },
      production_settings: settings,
      previews_base_config: settings,
      previews_enabled: false,
    }),
  ])
  session.say(`Workers Builds deploys each push to ${repo.owner.login}/${repo.name} ${repo.default_branch}. Previews are off.`)
}
