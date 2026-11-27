import type { Call, Fake } from './fakes.ts'
import { Buffer } from 'node:buffer'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createCf } from '../src/cf.ts'
import { chooseOrigin, findCheckout, init, selectAccount } from '../src/init.ts'
import { ACCOUNT, apiError, convertedApp, existingAccount, fake, freshAccount, REPO_ROOT } from './fakes.ts'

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

  it('waits until health reports trigram true for at least one vault, and fails with the last answer', async () => {
    const f = fake()
    existingAccount(f)
    recordSecretsFile(f)
    f.http('/api/health', () => Response.json({ ok: true, trigram: false, vaults: 1 }))
    await expect(init(f.session, { ...baseOptions, pollLimitMs: 5 })).rejects.toThrow('did not report ok and trigram true within 0 seconds. Last answer: HTTP 200 {"ok":true,"trigram":false,"vaults":1}.')

    const empty = fake()
    existingAccount(empty)
    recordSecretsFile(empty)
    empty.http('/api/health', () => Response.json({ ok: true, trigram: true, vaults: 0 }))
    await expect(init(empty.session, { ...baseOptions, pollLimitMs: 5 })).rejects.toThrow('Last answer: HTTP 200 {"ok":true,"trigram":true,"vaults":0}.')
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
    const changes = f.cfCalls().filter(c => /^(?:deploy|workers secrets)/.test(c) && !c.startsWith('workers secrets list'))
    expect(changes).toHaveLength(1)
    for (const change of changes)
      expect(change).toMatch(/--dry-run$/)
    expect(f.requests).toEqual([])
    expect(seen.content!.COOKIE_SECRET).toBeTruthy()
    const output = f.output.join('\n')
    expect(output).not.toContain(seen.content!.COOKIE_SECRET)
    expect(output).toContain('"callback_urls": [\n    "https://kioku.example.com/oauth/github/callback",\n    "http://localhost:8788/oauth/github/callback"\n  ]')
    expect(output).not.toMatch(/default_permissions|default_events|hook_attributes/)
    expect(output).toContain('Dry run complete. Nothing changed.')
  })

  it('on a fresh account creates the GitHub App and deploys only the sign-in secrets, from a 0600 file', async () => {
    const f = fake()
    freshAccount(f)
    approveManifest(f)
    const seen = recordSecretsFile(f)
    await init(f.session, baseOptions)
    expect(seen.mode).toBe(0o600)
    expect(seen.content).toEqual({
      GITHUB_CLIENT_ID: 'Iv1.client',
      GITHUB_CLIENT_SECRET: 'github-client-secret',
      COOKIE_SECRET: expect.any(String),
      ALLOWED_GITHUB_IDS: '16288797',
    })
    expect(f.cfCalls().filter(c => c.startsWith('workers secrets') && !c.startsWith('workers secrets list'))).toEqual([])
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
