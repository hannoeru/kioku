import type { Call, Fake } from './fakes.ts'
import { Buffer } from 'node:buffer'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createCf } from '../src/cf.ts'
import { chooseOrigin, ensureVectorize, findCheckout, init, selectAccount } from '../src/init.ts'
import { ACCOUNT, apiError, convertedApp, existingAccount, fake, freshAccount, ok, REPO_ROOT } from './fakes.ts'

const poll = { intervalMs: 1, limitMs: 1000 }

function cfFor(f: Fake) {
  return createCf(f.session, { bin: '/bin/cf', cwd: REPO_ROOT, accountId: ACCOUNT.id })
}

const baseOptions = {
  cwd: REPO_ROOT,
  yes: true,
  rotateGithub: false,
  builds: false,
  pollIntervalMs: 1,
  pollLimitMs: 1000,
}

function recordSecretsFile(f: Fake, code = 0) {
  const seen: { path?: string, mode?: number, content?: Record<string, string> } = {}
  f.cf('deploy', (call: Call) => {
    const index = call.args.indexOf('--secrets-file')
    if (index >= 0) {
      seen.path = call.args[index + 1]!
      seen.mode = statSync(seen.path).mode & 0o777
      seen.content = JSON.parse(readFileSync(seen.path, 'utf8')) as Record<string, string>
    }
    return {
      code,
      stdout: '',
      stderr: code ? 'deploy failed' : '',
    }
  })
  return seen
}

function approveManifest(f: Fake) {
  f.cf('vectorize metadata-index list', {
    metadataIndexes: [
      { propertyName: 'type' },
      { propertyName: 'status' },
      { propertyName: 'path_prefix' },
    ],
  })
  f.answers['Public origin'] = 'https://kioku.example.com'
  f.http('api.github.com/app-manifests/', () => Response.json(convertedApp(), { status: 201 }))
  f.listen((message) => {
    const url = message.match(/^Open (http:\/\/127\.0\.0\.1:\d+\/) /)?.[1]
    if (!url)
      return
    void (async () => {
      const page = await (await fetch(url)).text()
      const state = page.match(/state=([0-9a-f]+)/)![1]
      await fetch(`${url}created?state=${state}&code=one-time-code`)
    })()
  })
}

describe('findCheckout', () => {
  it('finds the Kioku checkout from a subdirectory', () => {
    expect(findCheckout(`${REPO_ROOT}packages/cli/src`).root).toBe(REPO_ROOT.replace(/\/$/, ''))
  })

  it('says that it must run in a Kioku checkout', () => {
    expect(() => findCheckout('/')).toThrow(/must run inside a Kioku checkout/)
  })
})

describe('selectAccount', () => {
  it('uses the only account without a question', async () => {
    const f = fake()
    f.cf('auth whoami', {
      authenticated: true,
      accounts: [ACCOUNT],
    })
    expect(await selectAccount(f.session, cfFor(f), undefined)).toEqual(ACCOUNT)
  })

  it('asks when cf can reach several accounts', async () => {
    const f = fake()
    f.cf('auth whoami', {
      authenticated: true,
      accounts: [
        ACCOUNT,
        { id: 'acc456', name: 'Work' },
      ],
    })
    f.answers['Which account'] = '2'
    expect((await selectAccount(f.session, cfFor(f), undefined)).id).toBe('acc456')
  })

  it('tells the user to sign in when cf is signed out', async () => {
    const f = fake()
    f.cf('auth whoami', { authenticated: false })
    await expect(selectAccount(f.session, cfFor(f), undefined)).rejects.toThrow(/cf auth login/)
  })
})

describe('chooseOrigin', () => {
  it('defaults to kioku on the account workers.dev subdomain', async () => {
    const f = fake()
    f.cf('workers list', [
      {
        name: 'other',
        subdomain: { url: 'https://other.example-sub.workers.dev' },
      },
    ])
    expect(await chooseOrigin(f.session, cfFor(f), undefined)).toBe('https://kioku.example-sub.workers.dev')
  })

  it('accepts a custom origin and refuses one with a path', async () => {
    const f = fake()
    expect(await chooseOrigin(f.session, cfFor(f), 'https://kioku.example.com/')).toBe('https://kioku.example.com')
    await expect(chooseOrigin(f.session, cfFor(f), 'https://kioku.example.com/mcp')).rejects.toThrow(/no path/)
  })
})

describe('ensureVectorize', () => {
  it('changes nothing when the index and the three metadata indexes exist', async () => {
    const f = fake()
    existingAccount(f)
    await ensureVectorize(f.session, cfFor(f), poll)
    expect(f.cfCalls()).toEqual(['vectorize list', 'vectorize metadata-index list --index-name kioku-notes'])
  })

  it('creates the index and the metadata indexes, then polls until all three are listed', async () => {
    const f = fake()
    freshAccount(f)
    const listings = [
      [],
      [
        { propertyName: 'type' },
      ],
      [
        { propertyName: 'type' },
        { propertyName: 'status' },
        { propertyName: 'path_prefix' },
      ],
    ]
    f.cf('vectorize metadata-index list', () => ok({ metadataIndexes: listings.shift() ?? [] }))
    await ensureVectorize(f.session, cfFor(f), poll)
    expect(f.cfCalls().filter(c => c.includes('create'))).toEqual([
      'vectorize create --name kioku-notes --index-config-dimensions 1024 --index-config-metric cosine --description Kioku note chunks (bge-m3)',
      'vectorize metadata-index create kioku-notes --property-name type --index-type string',
      'vectorize metadata-index create kioku-notes --property-name status --index-type string',
      'vectorize metadata-index create kioku-notes --property-name path_prefix --index-type string',
    ])
    expect(f.cfCalls().filter(c => c.startsWith('vectorize metadata-index list'))).toHaveLength(3)
  })

  it('stops at the safety limit when the metadata indexes never appear', async () => {
    const f = fake()
    freshAccount(f)
    f.cf('vectorize metadata-index list', { metadataIndexes: [] })
    await expect(ensureVectorize(f.session, cfFor(f), { intervalMs: 1, limitMs: 0 })).rejects.toThrow(/did not list the metadata indexes type, status, path_prefix/)
  })

  it('refuses an index with the wrong shape', async () => {
    const f = fake()
    f.cf('vectorize list', [
      {
        name: 'kioku-notes',
        config: { dimensions: 768, metric: 'cosine' },
      },
    ])
    await expect(ensureVectorize(f.session, cfFor(f), poll)).rejects.toThrow(/needs 1024 and cosine/)
  })
})

describe('init', () => {
  it('skips every step that exists and deploys with no secrets file', async () => {
    const f = fake()
    existingAccount(f)
    const seen = recordSecretsFile(f)
    await init(f.session, baseOptions)
    expect(seen.path).toBeUndefined()
    expect(f.cfCalls()).not.toContainEqual(expect.stringMatching(/create/))
    expect(f.cfCalls()).toContain('deploy')
    const deployCall = f.calls.find(c => c.args[0] === 'deploy')!
    expect(deployCall.options.env).toEqual({ CLOUDFLARE_ACCOUNT_ID: ACCOUNT.id, KIOKU_PUBLIC_ORIGIN: 'https://kioku.example-sub.workers.dev' })
    expect(f.requests.map(r => `${r.init?.method ?? 'GET'} ${r.url}`)).toEqual([
      'GET https://kioku.example-sub.workers.dev/api/health',
      'POST https://kioku.example-sub.workers.dev/mcp',
    ])
    expect(f.output.join('\n')).toContain('/settings/tokens')
  })

  it('uploads only the missing secrets in a 0600 file and deletes the file after the deploy', async () => {
    const f = fake()
    existingAccount(f)
    f.cf('workers secrets list', [
      { name: 'GITHUB_CLIENT_ID' },
      { name: 'GITHUB_CLIENT_SECRET' },
    ])
    const seen = recordSecretsFile(f)
    await init(f.session, baseOptions)
    expect(seen.mode).toBe(0o600)
    expect(Object.keys(seen.content!)).toEqual(['COOKIE_SECRET', 'ALLOWED_GITHUB_IDS'])
    expect(seen.content!.ALLOWED_GITHUB_IDS).toBe('16288797')
    expect(Buffer.from(seen.content!.COOKIE_SECRET!, 'base64url')).toHaveLength(48)
    expect(existsSync(dirname(seen.path!))).toBe(false)
    expect(f.output.join('\n')).not.toContain(seen.content!.COOKIE_SECRET)
  })

  it('deletes the secrets file when the deploy fails', async () => {
    const f = fake()
    existingAccount(f)
    f.cf('workers secrets list', [
      { name: 'GITHUB_CLIENT_ID' },
      { name: 'GITHUB_CLIENT_SECRET' },
    ])
    const seen = recordSecretsFile(f, 1)
    await expect(init(f.session, baseOptions)).rejects.toThrow(/cf deploy --secrets-file .* failed with exit code 1/)
    expect(seen.path).toBeDefined()
    expect(existsSync(dirname(seen.path!))).toBe(false)
  })

  it('asks for the numeric GitHub user ID when gh is missing and refuses a login', async () => {
    const f = fake()
    existingAccount(f)
    f.cf('workers secrets list', [
      { name: 'GITHUB_CLIENT_ID' },
      { name: 'GITHUB_CLIENT_SECRET' },
      { name: 'COOKIE_SECRET' },
    ])
    f.command('gh', 'api user', () => Promise.reject(new Error('spawn gh ENOENT')))
    f.answers['numeric GitHub user ID'] = 'octocat'
    await expect(init(f.session, baseOptions)).rejects.toThrow(/must be numeric GitHub user IDs/)
    expect(f.cfCalls()).not.toContain('deploy')
  })

  it('in a dry run passes --dry-run to every cf change, masks secrets and sends no request', async () => {
    const f = fake({ dryRun: true })
    freshAccount(f)
    const seen = recordSecretsFile(f)
    await init(f.session, { ...baseOptions, origin: 'https://kioku.example.com' })
    const changes = f.cfCalls().filter(c => /^(?:deploy|vectorize create|vectorize metadata-index create|workers secrets bulk-edit)/.test(c))
    expect(changes).toHaveLength(6)
    for (const change of changes)
      expect(change).toMatch(/--dry-run$/)
    expect(f.requests).toEqual([])
    expect(seen.content!.COOKIE_SECRET).toBeTruthy()
    const output = f.output.join('\n')
    expect(output).not.toContain(seen.content!.COOKIE_SECRET)
    expect(output).toContain('"callback_urls": [\n    "https://kioku.example.com/oauth/github/callback",\n    "http://localhost:8788/oauth/github/callback"\n  ]')
    expect(output).toContain('"default_permissions": {\n    "contents": "write"\n  }')
    expect(output).toContain('"url": "https://kioku.example.com/api/sync/github",\n    "active": true')
    expect(output).toContain('Dry run complete. Nothing changed.')
  })

  it('on a fresh account creates the GitHub App, deploys the sign-in secrets, then uploads the sync App secrets from a 0600 file, without GITHUB_SYNC_REPOS', async () => {
    const f = fake()
    freshAccount(f)
    approveManifest(f)
    const upload: { path?: string, mode?: number, body?: { secrets: Record<string, { name: string, text: string }> } } = {}
    f.cf('workers secrets bulk-edit', (call: Call) => {
      upload.path = call.args[call.args.indexOf('--file') + 1]!
      upload.mode = statSync(upload.path).mode & 0o777
      upload.body = JSON.parse(readFileSync(upload.path, 'utf8'))
      return ok('{}')
    })
    const seen = recordSecretsFile(f)
    await init(f.session, baseOptions)
    expect(seen.content).toEqual({
      GITHUB_CLIENT_ID: 'Iv1.client',
      GITHUB_CLIENT_SECRET: 'github-client-secret',
      COOKIE_SECRET: expect.any(String),
      ALLOWED_GITHUB_IDS: '16288797',
    })
    expect(f.cfCalls().filter(c => /^(?:deploy|workers secrets bulk-edit)/.test(c)).map(c => c.split(' --')[0])).toEqual(['deploy', 'workers secrets bulk-edit'])
    expect(upload.mode).toBe(0o600)
    expect(existsSync(upload.path!)).toBe(false)
    const sync = upload.body!.secrets
    expect(Object.keys(sync).sort()).toEqual(['GITHUB_SYNC_APP_ID', 'GITHUB_SYNC_PRIVATE_KEY', 'GITHUB_SYNC_WEBHOOK_SECRET'])
    expect(sync.GITHUB_SYNC_APP_ID!.text).toBe('4242')
    expect(sync.GITHUB_SYNC_PRIVATE_KEY!.text).toMatch(/^-----BEGIN PRIVATE KEY-----\n/)
    expect(sync.GITHUB_SYNC_WEBHOOK_SECRET!.text).toBe('github-made-webhook-secret')
    const output = f.output.join('\n')
    expect(output).not.toContain('github-client-secret')
    expect(output).not.toContain('one-time-code')
    expect(output).not.toContain('PRIVATE KEY')
    expect(output).not.toContain('github-made-webhook-secret')
    expect(existsSync(dirname(seen.path!))).toBe(false)
  })

  it('names the new GitHub App and tells the user to delete it when the deploy fails after the App exists', async () => {
    const f = fake()
    freshAccount(f)
    approveManifest(f)
    recordSecretsFile(f, 1)
    const failure = init(f.session, baseOptions)
    await expect(failure).rejects.toThrow(/deploy failed/)
    await expect(failure).rejects.toThrow('The GitHub App kioku-octocat (https://github.com/settings/apps/kioku-octocat) exists, but Kioku did not store its credentials. Delete the App on its settings page')
    await expect(failure).rejects.not.toThrow('github-client-secret')
  })

  it('names the missing GITHUB_SYNC_* secrets and the --private-key-file step when their upload fails after the deploy', async () => {
    const f = fake()
    freshAccount(f)
    approveManifest(f)
    f.cf('workers secrets bulk-edit', { code: 1, stdout: '', stderr: 'upload failed' })
    const failure = init(f.session, baseOptions)
    await expect(failure).rejects.toThrow(/upload failed/)
    await expect(failure).rejects.toThrow('The Worker has the sign-in secrets of the GitHub App kioku-octocat. The Worker does not have GITHUB_SYNC_APP_ID, GITHUB_SYNC_PRIVATE_KEY, GITHUB_SYNC_WEBHOOK_SECRET')
    await expect(failure).rejects.toThrow('at https://github.com/settings/apps/kioku-octocat, then run: KIOKU_TOKEN=<token> pnpm kioku sync init --vault <vault> --repo <you>/<repository> --private-key-file <key.pem>')
  })

  it('on an interactive retry after a failed sync secret upload uploads again without a second deploy', async () => {
    const f = fake()
    freshAccount(f)
    approveManifest(f)
    let uploads = 0
    f.cf('workers secrets bulk-edit', () => ++uploads === 1
      ? { code: 1, stdout: '', stderr: 'upload failed' }
      : ok('{}'))
    await init(f.session, { ...baseOptions, yes: false })
    expect(f.cfCalls().filter(c => /^(?:deploy|workers secrets bulk-edit)/.test(c)).map(c => c.split(' --')[0])).toEqual(['deploy', 'workers secrets bulk-edit', 'workers secrets bulk-edit'])
  })

  it('in step 4 warns that Git sync needs the GITHUB_SYNC_* secrets when only the sign-in secrets exist', async () => {
    const f = fake()
    existingAccount(f)
    f.cf('workers secrets list', [
      'GITHUB_CLIENT_ID',
      'GITHUB_CLIENT_SECRET',
      'COOKIE_SECRET',
      'ALLOWED_GITHUB_IDS',
      'GITHUB_SYNC_APP_ID',
    ].map(name => ({ name })))
    await init(f.session, baseOptions)
    expect(f.output.join('\n')).toContain('The Worker does not have GITHUB_SYNC_PRIVATE_KEY, GITHUB_SYNC_WEBHOOK_SECRET, so Git sync cannot use the sign-in GitHub App.')
  })

  it('in step 4 says nothing about Git sync when the GITHUB_SYNC_* secrets exist', async () => {
    const f = fake()
    existingAccount(f)
    f.cf('workers secrets list', [
      'GITHUB_CLIENT_ID',
      'GITHUB_CLIENT_SECRET',
      'COOKIE_SECRET',
      'ALLOWED_GITHUB_IDS',
      'GITHUB_SYNC_APP_ID',
      'GITHUB_SYNC_PRIVATE_KEY',
      'GITHUB_SYNC_WEBHOOK_SECRET',
    ].map(name => ({ name })))
    await init(f.session, baseOptions)
    expect(f.output.join('\n')).not.toContain('Git sync cannot use')
  })

  it('creates a new GitHub App with --rotate-github even when the secrets exist', async () => {
    const f = fake({ dryRun: true })
    existingAccount(f)
    await init(f.session, { ...baseOptions, rotateGithub: true })
    expect(f.output.join('\n')).toContain('Would serve a loopback page')
  })

  it('treats a missing Worker as having no secrets but fails on other errors', async () => {
    const f = fake()
    existingAccount(f)
    f.cf('workers secrets list', apiError(10000, 'Authentication error'))
    await expect(init(f.session, baseOptions)).rejects.toThrow(/\[10000\]/)
  })
})
