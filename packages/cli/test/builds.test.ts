import type { AddressInfo } from 'node:net'
import type { Call } from './fakes.ts'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { json } from 'node:stream/consumers'
import { describe, expect, it, onTestFinished } from 'vitest'
import { connectBuilds } from '../src/builds.ts'
import { createCf } from '../src/cf.ts'
import { findCheckout } from '../src/init.ts'
import { run } from '../src/terminal.ts'
import { ACCOUNT, apiError, fake, ok, REPO_ROOT } from './fakes.ts'

const repo = {
  id: 1466221551,
  name: 'kioku',
  default_branch: 'main',
  owner: { id: 583231, login: 'octocat' },
}
const options = {
  origin: 'https://kioku.example.com',
  root: REPO_ROOT,
  accountId: ACCOUNT.id,
  yes: false,
}
const groupNames = [
  'Account Settings Read',
  'Queues Write',
  'Workers AI Write',
  'Workers KV Storage Write',
  'Workers R2 Storage Write',
  'Workers Scripts Write',
  'Memberships Read',
  'User Details Read',
]
const groups = [
  { id: 'unrelated', name: 'DNS Write' },
  ...groupNames.map(name => ({ id: `id:${name}`, name })),
]
const NEW_TOKEN_VALUE = 'created-token-value'

function captureBuildTokenFile(f: ReturnType<typeof fake>) {
  const seen: { path?: string, content?: unknown } = {}
  f.cf('builds tokens create', (call: Call) => {
    seen.path = call.args[call.args.indexOf('--body:file') + 1]!
    seen.content = JSON.parse(readFileSync(seen.path, 'utf8'))
    return ok({ build_token_uuid: 'new-uuid' })
  })
  return seen
}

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
  f.cf('user tokens permission-groups list', groups)
  f.cf('user get', { id: 'user123', email: 'someone@example.com' })
  f.cf('user tokens create', {
    id: 'new-token-id',
    name: 'kioku build token',
    status: 'active',
    value: NEW_TOKEN_VALUE,
  })
  return {
    f,
    cf: createCf(f.session, { bin: '/bin/cf', cwd: REPO_ROOT, accountId: ACCOUNT.id }),
  }
}

async function cloudflareApi(respond: (body: unknown) => { status: number, body: unknown }) {
  const requests: { method?: string, url?: string, body: unknown }[] = []
  const server = createServer(async (request, response) => {
    const body = await json(request)
    requests.push({ method: request.method, url: request.url, body })
    const reply = respond(body)
    response.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => {
    server.close()
  })
  return { requests, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

function installedCf(origin: string) {
  const { cfBin, worker } = findCheckout(REPO_ROOT)
  const home = mkdtempSync(join(tmpdir(), 'kioku-cf-home-'))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  return (call: Call) => run(cfBin, call.args, {
    cwd: worker,
    env: {
      ...call.options.env,
      HOME: home,
      XDG_CONFIG_HOME: home,
      NO_PROXY: '127.0.0.1',
      CF_SEND_TELEMETRY: 'false',
      CLOUDFLARE_API_BASE_URL: origin,
      CLOUDFLARE_API_TOKEN: 'test-credential',
    },
  })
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
      provider_account_id: '583231',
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

  it('creates the API token with account and user policies and registers it without printing its value', async () => {
    const { f, cf } = setup()
    const seen = captureBuildTokenFile(f)
    await connectBuilds(f.session, cf, options)
    const create = f.calls.find(c => c.args.join(' ').startsWith('user tokens create'))!
    expect(create.args.slice(0, 5)).toEqual([
      'user',
      'tokens',
      'create',
      '--name',
      'kioku build token',
    ])
    expect(JSON.parse(create.args[create.args.indexOf('--policies') + 1]!)).toEqual([
      {
        effect: 'allow',
        resources: { 'com.cloudflare.api.account.acc123': '*' },
        permission_groups: groupNames.slice(0, 6).map(name => ({ id: `id:${name}` })),
      },
      {
        effect: 'allow',
        resources: { 'com.cloudflare.api.user.user123': '*' },
        permission_groups: [
          { id: 'id:Memberships Read' },
          { id: 'id:User Details Read' },
        ],
      },
    ])
    expect(seen.content).toEqual({ build_token_name: 'kioku build token', build_token_secret: NEW_TOKEN_VALUE, cloudflare_token_id: 'new-token-id' })
    expect(existsSync(seen.path!)).toBe(false)
    expect(f.calls.flatMap(c => c.args).join(' ')).not.toContain(NEW_TOKEN_VALUE)
    expect(f.output.join('\n')).not.toContain(NEW_TOKEN_VALUE)
    expect(f.cfCalls()).not.toContainEqual(expect.stringMatching(/verify/))
    expect(f.cfCalls().find(c => c.startsWith('builds workers create'))).toContain('"build_token_uuid":"new-uuid"')
  })

  it('names the API token to delete when Workers Builds does not register it', async () => {
    const { f, cf } = setup()
    f.cf('builds tokens create', apiError(12000, 'Bad token'))
    await expect(connectBuilds(f.session, cf, options)).rejects.toThrow(/API token new-token-id exists, but Workers Builds did not register it/)
  })

  it('falls back to the paste prompt when a permission group is missing', async () => {
    const { f, cf } = setup()
    f.cf('user tokens permission-groups list', groups.filter(g => g.name !== 'Queues Write'))
    await expect(connectBuilds(f.session, cf, { ...options, yes: true })).rejects.toThrow(/--yes cannot ask for the API token/)
    expect(f.output.join('\n')).toContain('no group named "Queues Write"')
    expect(f.cfCalls()).not.toContainEqual(expect.stringMatching(/^user tokens create/))
  })

  it('in a dry run passes --dry-run to the token and build commands and asks nothing', async () => {
    const f = fake({ dryRun: true })
    f.cf('workers get kioku', { id: 'worker-tag' })
    f.cf('builds workers get worker-tag', apiError(12040, 'No build configuration'))
    f.cf('builds tokens list', [])
    f.cf('user tokens permission-groups list', groups)
    f.cf('user get', { id: 'user123' })
    f.cf('user tokens create', ok('{"command":"cf user tokens create"}'))
    f.cf('builds tokens create', ok('{}'))
    f.cf('builds repos connections replace', ok('{}'))
    f.cf('builds workers create', ok('{}'))
    f.command('gh', 'api repos/{owner}/{repo}', ok(repo))
    await connectBuilds(f.session, createCf(f.session, { bin: '/bin/cf', cwd: REPO_ROOT, accountId: ACCOUNT.id }), options)
    const changes = f.cfCalls().filter(c => /^(?:user tokens create|builds tokens create|builds repos|builds workers create)/.test(c))
    expect(changes).toHaveLength(4)
    for (const change of changes)
      expect(change).toMatch(/--dry-run$/)
  })

  it('registers a pasted API token without putting it in argv or output when creation fails', async () => {
    const { f, cf } = setup()
    f.cf('user tokens create', apiError(9109, 'Unauthorized to access requested resource'))
    f.answers['Paste the API token'] = 'cf-api-token-value'
    f.cf('user tokens verify', (call: Call) => ok({
      id: call.options.env?.CLOUDFLARE_API_TOKEN === 'cf-api-token-value'
        ? 'token-id'
        : 'wrong',
    }))
    let file: { path: string, content: unknown } | undefined
    f.cf('builds tokens create', (call: Call) => {
      const path = call.args[call.args.indexOf('--body:file') + 1]!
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

  it('refuses to ask for a token with --yes when creation fails', async () => {
    const { f, cf } = setup()
    f.cf('user tokens create', apiError(9109, 'Unauthorized to access requested resource'))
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

describe('build token registration with the installed cf', () => {
  it('sends the token to Workers Builds and keeps it out of argv and output', async () => {
    const { f, cf } = setup()
    const value = `${NEW_TOKEN_VALUE}" 'single' $(id) \`id\` \\ $HOME`
    f.cf('user tokens create', { id: 'new-token-id', value })
    const api = await cloudflareApi(() => ({
      status: 200,
      body: {
        success: true,
        errors: [],
        messages: [],
        result: { build_token_uuid: 'new-uuid' },
      },
    }))
    f.cf('builds tokens create', installedCf(api.origin))
    await connectBuilds(f.session, cf, options)
    expect(api.requests).toEqual([
      {
        method: 'POST',
        url: '/accounts/acc123/builds/tokens',
        body: { build_token_name: 'kioku build token', build_token_secret: value, cloudflare_token_id: 'new-token-id' },
      },
    ])
    expect(f.calls.flatMap(c => c.args).join(' ')).not.toContain(NEW_TOKEN_VALUE)
    expect(f.output.join('\n')).not.toContain(NEW_TOKEN_VALUE)
    expect(f.cfCalls().find(c => c.startsWith('builds workers create'))).toContain('"build_token_uuid":"new-uuid"')
  })

  it('masks the token and deletes its file when the API error repeats the token', async () => {
    const { f, cf } = setup()
    const api = await cloudflareApi(body => ({
      status: 400,
      body: {
        success: false,
        errors: [
          { code: 12000, message: `Bad token ${JSON.stringify(body)}` },
        ],
        messages: [],
        result: null,
      },
    }))
    f.cf('builds tokens create', installedCf(api.origin))
    const error = await connectBuilds(f.session, cf, options).then(() => undefined, (error: Error) => error)
    const printed = f.session.masker.apply(error!.message)
    expect(printed).toContain('Bad token')
    expect(printed).toContain('***')
    expect(printed).toContain('API token new-token-id exists, but Workers Builds did not register it')
    expect(printed).not.toContain(NEW_TOKEN_VALUE)
    expect([
      ...f.output,
      ...f.warnings,
    ].join('\n')).not.toContain(NEW_TOKEN_VALUE)
    const { args } = f.calls.find(c => c.args.join(' ').startsWith('builds tokens create'))!
    expect(args.join(' ')).not.toContain(NEW_TOKEN_VALUE)
    expect(existsSync(args.at(-1)!)).toBe(false)
  })
})
