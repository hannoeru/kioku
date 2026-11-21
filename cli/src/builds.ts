import type { Cf } from './cf.ts'
import type { Session } from './session.ts'
import { isApiError } from './cf.ts'
import { withSecretFile } from './secret-file.ts'
import { CommandError } from './session.ts'

export const BUILD_TOKEN_NAME = 'kioku build token'
export const BUILD_COMMAND = 'pnpm --filter @kioku/worker exec cf build'
export const DEPLOY_COMMAND = 'pnpm --filter @kioku/worker exec cf deploy'
export const BUILD_TOKEN_PERMISSIONS = [
  'Workers Scripts: Edit',
  'Workers KV Storage: Edit',
  'Workers R2 Storage: Edit',
  'Queues: Edit',
  'Vectorize: Edit',
  'Workers AI: Edit',
  'Account Settings: Read',
]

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

async function buildTokenId(session: Session, cf: Cf, yes: boolean): Promise<string> {
  const tokens = await cf.read<{ build_token_uuid: string, build_token_name: string }[]>(['builds', 'tokens', 'list'])
  const existing = tokens.find(t => t.build_token_name === BUILD_TOKEN_NAME)
  if (existing) {
    session.say(`Build token "${BUILD_TOKEN_NAME}" exists.`)
    return existing.build_token_uuid
  }
  session.io.info([
    `Workers Builds needs a Cloudflare API token. cf cannot create one with a cf auth login, so create it in the dashboard:`,
    `  https://dash.cloudflare.com/profile/api-tokens, Create Token, Custom token`,
    `  Permissions (account): ${BUILD_TOKEN_PERMISSIONS.join(', ')}`,
    `  Account resources: include only this account`,
  ].join('\n'))
  if (session.dryRun) {
    session.say(`Would ask for the token, find its ID with cf user tokens verify, then run cf builds tokens create --body @<0600 file>.`)
    await cf.change([
      'builds',
      'tokens',
      'create',
      '--body',
      JSON.stringify({ build_token_name: BUILD_TOKEN_NAME, build_token_secret: '<token>', cloudflare_token_id: '<token id>' }),
    ])
    return '<build token uuid>'
  }
  if (yes)
    throw new Error(`--yes cannot ask for the API token. Run kioku init --builds without --yes, or create the build token "${BUILD_TOKEN_NAME}" first.`)
  const token = session.masker.add((await session.io.secret('Paste the API token (input is hidden)')).trim())
  const env = { CLOUDFLARE_API_TOKEN: token }
  const verified = await cf.read<{ id: string }>(['user', 'tokens', 'verify'], { env })
    .catch(() => cf.read<{ id: string }>(['accounts', 'tokens', 'verify'], { env }))
  const body = JSON.stringify({ build_token_name: BUILD_TOKEN_NAME, build_token_secret: token, cloudflare_token_id: verified.id })
  const created = await withSecretFile('build-token.json', body, async path => cf.change([
    'builds',
    'tokens',
    'create',
    '--body',
    `@${path}`,
  ]))
  return (JSON.parse(created) as { build_token_uuid: string }).build_token_uuid
}

export async function connectBuilds(session: Session, cf: Cf, options: { origin: string, root: string, yes: boolean }): Promise<void> {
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
  const tokenId = await buildTokenId(session, cf, options.yes)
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
