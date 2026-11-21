import type { Call } from './fakes.ts'
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { connectBuilds } from '../src/builds.ts'
import { createCf } from '../src/cf.ts'
import { ACCOUNT, apiError, fake, ok, REPO_ROOT } from './fakes.ts'

const repo = {
  id: 1466221551,
  name: 'kioku',
  default_branch: 'main',
  owner: { id: 16288797, login: 'octocat' },
}
const options = { origin: 'https://kioku.example.com', root: REPO_ROOT, yes: false }

function setup() {
  const f = fake()
  f.cf('workers get kioku', { id: 'worker-tag' })
  f.cf('builds workers get worker-tag', apiError(12040, 'No build configuration'))
  f.cf('builds tokens list', [
    { build_token_uuid: 'other-uuid', build_token_name: 'other build token' },
  ])
  f.cf('builds repos connections replace', ok('{}'))
  f.cf('builds workers create', ok('{}'))
  f.command('gh', 'api repos/{owner}/{repo}', ok(repo))
  return {
    f,
    cf: createCf(f.session, { bin: '/bin/cf', cwd: REPO_ROOT, accountId: ACCOUNT.id }),
  }
}

function body(call: string): unknown {
  return JSON.parse(call.slice(call.indexOf('--body ') + '--body '.length))
}

describe('connectBuilds', () => {
  it('skips when the Worker has a build configuration', async () => {
    const { f, cf } = setup()
    f.cf('builds workers get worker-tag', {
      git_repository: { repo_name: 'kioku', branch: 'main' },
    })
    await connectBuilds(f.session, cf, options)
    expect(f.cfCalls()).toEqual(['workers get kioku', 'builds workers get worker-tag'])
  })

  it('reuses the kioku build token and creates the build configuration with previews off', async () => {
    const { f, cf } = setup()
    f.cf('builds tokens list', [
      { build_token_uuid: 'token-uuid', build_token_name: 'kioku build token' },
    ])
    await connectBuilds(f.session, cf, options)
    const calls = f.cfCalls()
    expect(body(calls.find(c => c.startsWith('builds repos connections replace'))!)).toEqual({
      provider_type: 'github',
      provider_account_id: '16288797',
      provider_account_name: 'octocat',
      repo_id: '1466221551',
      repo_name: 'kioku',
    })
    const create = calls.find(c => c.startsWith('builds workers create worker-tag --body'))!
    expect(body(create)).toMatchObject({
      git_repository: { repo_id: '1466221551', branch: 'main' },
      previews_enabled: false,
      production_settings: {
        build_command: 'pnpm --filter @kioku/worker exec cf build',
        deploy_command: 'pnpm --filter @kioku/worker exec cf deploy',
        root_directory: '/',
        build_token_uuid: 'token-uuid',
        environment_variables: {
          KIOKU_PUBLIC_ORIGIN: { value: 'https://kioku.example.com', is_secret: false },
          NODE_VERSION: { value: '26', is_secret: false },
        },
      },
    })
  })

  it('registers a pasted API token without putting it in argv or output', async () => {
    const { f, cf } = setup()
    f.answers['Paste the API token'] = 'cf-api-token-value'
    f.cf('user tokens verify', (call: Call) => ok({
      id: call.options.env?.CLOUDFLARE_API_TOKEN === 'cf-api-token-value'
        ? 'token-id'
        : 'wrong',
    }))
    let file: { path: string, content: unknown } | undefined
    f.cf('builds tokens create', (call: Call) => {
      const path = call.args.at(-1)!.slice(1)
      file = {
        path,
        content: JSON.parse(readFileSync(path, 'utf8')),
      }
      return ok({ build_token_uuid: 'new-uuid' })
    })
    await connectBuilds(f.session, cf, options)
    expect(file!.content).toEqual({ build_token_name: 'kioku build token', build_token_secret: 'cf-api-token-value', cloudflare_token_id: 'token-id' })
    expect(existsSync(file!.path)).toBe(false)
    expect(f.calls.flatMap(c => c.args).join(' ')).not.toContain('cf-api-token-value')
    expect(f.output.join('\n')).not.toContain('cf-api-token-value')
    expect(f.cfCalls().find(c => c.startsWith('builds workers create'))).toContain('"build_token_uuid":"new-uuid"')
  })

  it('refuses to ask for a token with --yes', async () => {
    const { f, cf } = setup()
    await expect(connectBuilds(f.session, cf, { ...options, yes: true })).rejects.toThrow(/--yes cannot ask for the API token/)
  })

  it('explains how to install the Cloudflare GitHub App when the repository connection fails', async () => {
    const { f, cf } = setup()
    f.cf('builds tokens list', [
      { build_token_uuid: 'token-uuid', build_token_name: 'kioku build token' },
    ])
    f.cf('builds repos connections replace', apiError(12000, 'No installation'))
    await expect(connectBuilds(f.session, cf, options)).rejects.toThrow(/Install the Cloudflare Workers and Pages GitHub App on octocat/)
  })
})
