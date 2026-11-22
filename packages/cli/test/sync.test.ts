import type { SyncInitOptions } from '../src/sync.ts'
import type { Call, Fake } from './fakes.ts'
import { Buffer } from 'node:buffer'
import { createPublicKey, verify } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { toPkcs8 } from '../src/github-app.ts'
import { appJwt, ensureRepository, GITIGNORE, seed, syncInit } from '../src/sync.ts'
import { ACCOUNT, fake, ok, PKCS1_PEM, PUBLIC_PEM, REPO_ROOT } from './fakes.ts'

const ORIGIN = 'https://kioku.example.com'
const APP_SECRETS = ['GITHUB_SYNC_APP_ID', 'GITHUB_SYNC_PRIVATE_KEY', 'GITHUB_SYNC_WEBHOOK_SECRET']
const ALL_SECRETS = [...APP_SECRETS, 'GITHUB_SYNC_REPOS']
const TOKEN = 'kioku_pat_secret-token'

const baseOptions: SyncInitOptions = {
  cwd: REPO_ROOT,
  vault: 'personal',
  repo: 'octocat/kioku-vault',
  branch: 'main',
  yes: true,
  token: TOKEN,
  origin: ORIGIN,
  pollIntervalMs: 1,
  pollLimitMs: 1000,
  installTimeoutMs: 1000,
}

const MISSING_REPO = { code: 1, stdout: '', stderr: 'GraphQL: Could not resolve to a Repository with the name \'octocat/kioku-vault\'. (repository)' }

function account(f: Fake, secrets: string[]) {
  f.cf('auth whoami', {
    authenticated: true,
    accounts: [ACCOUNT],
  })
  f.cf('workers secrets list', secrets.map(name => ({ name, type: 'secret_text' })))
  f.http('/api/health', () => Response.json({
    ok: true,
    vaults: [
      { name: 'personal' },
      { name: 'work' },
    ],
  }))
}

function existingRepo(f: Fake) {
  f.command('gh', 'repo view', { isPrivate: true, isEmpty: false })
  f.command('gh', 'api repos/octocat/kioku-vault/branches/main', ok(''))
}

function recordUpload(f: Fake) {
  const seen: { path?: string, mode?: number, body?: { secrets: Record<string, { type: string, name: string, text: string }> } } = {}
  f.cf('workers secrets bulk-edit', (call: Call) => {
    seen.path = call.args[call.args.indexOf('--file') + 1]!
    seen.mode = statSync(seen.path).mode & 0o777
    seen.body = JSON.parse(readFileSync(seen.path, 'utf8'))
    return ok('{}')
  })
  return seen
}

type SeedReply = 'seeded' | 'disabled' | 'not_installed' | 'not_empty'

function seedReplies(f: Fake, replies: SeedReply[]) {
  const queue = [...replies]
  f.http('/api/sync/seed', () => {
    const status = queue.shift() ?? 'seeded'
    return status === 'seeded'
      ? Response.json({ status, commit: 'abc123', files: 12 })
      : Response.json({ status, message: `sync seed: ${status}` }, { status: 409 })
  })
}

const seedCalls = (f: Fake) => f.requests.filter(r => r.url.includes('/api/sync/seed?'))

function jwtClaims(init?: RequestInit): { iss: string } {
  const jwt = new Headers(init?.headers).get('authorization')!.replace(/^Bearer /, '')
  const [header, payload, signature] = jwt.split('.') as [string, string, string]
  expect(verify('sha256', Buffer.from(`${header}.${payload}`), createPublicKey(PUBLIC_PEM), Buffer.from(signature, 'base64url'))).toBe(true)
  return JSON.parse(Buffer.from(payload, 'base64url').toString()) as { iss: string }
}

function keyFile(): string {
  const path = join(mkdtempSync(join(tmpdir(), 'kioku-test-')), 'app.pem')
  writeFileSync(path, PKCS1_PEM)
  return path
}

interface SignInApp {
  hooks: { url: string, content_type: string, secret: string }[]
}

function signInAppOnGitHub(f: Fake, app: Record<string, unknown> = {}): SignInApp {
  const seen: SignInApp = { hooks: [] }
  f.http(`${ORIGIN}/login`, () => new Response(null, {
    status: 302,
    headers: { location: 'https://github.com/login/oauth/authorize?client_id=Iv1.signin&redirect_uri=x&state=s' },
  }))
  f.http('https://api.github.com/app', (_url, init) => {
    expect(jwtClaims(init).iss).toBe('Iv1.signin')
    return Response.json({
      id: 4242,
      slug: 'kioku-octocat',
      client_id: 'Iv1.signin',
      permissions: { contents: 'write', metadata: 'read' },
      events: ['push'],
      ...app,
    })
  })
  f.http('https://api.github.com/app/hook/config', (_url, init) => {
    expect(init?.method).toBe('PATCH')
    expect(jwtClaims(init).iss).toBe('Iv1.signin')
    seen.hooks.push(JSON.parse(String(init?.body)))
    return Response.json({})
  })
  return seen
}

describe('the App JWT', () => {
  it('signs an RS256 App JWT that the App public key verifies, valid for less than 10 minutes', () => {
    const now = Date.UTC(2026, 10, 22)
    const jwt = appJwt('4242', toPkcs8(PKCS1_PEM), now)
    const [header, payload, signature] = jwt.split('.') as [string, string, string]
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' })
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { iat: number, exp: number, iss: string }
    expect(claims.iss).toBe('4242')
    expect(claims.iat).toBeLessThan(now / 1000)
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(600)
    expect(verify('sha256', Buffer.from(`${header}.${payload}`), createPublicKey(PUBLIC_PEM), Buffer.from(signature, 'base64url'))).toBe(true)
  })
})

describe('ensureRepository', () => {
  const options = {
    cwd: REPO_ROOT,
    repo: 'octocat/kioku-vault',
    branch: 'main',
    vault: 'personal',
  }
  const ghLines = (f: Fake) => f.calls.filter(c => c.command === 'gh').map(c => c.args.join(' '))

  it('asks, then creates a missing repository as private and starts the branch with a .gitignore for Obsidian workspace files', async () => {
    const f = fake()
    f.command('gh', 'repo view', MISSING_REPO)
    f.command('gh', 'repo create', ok(''))
    f.command('gh', 'api --method PUT', ok('{}'))
    f.answers['does not exist'] = true
    await ensureRepository(f.session, options)
    const lines = ghLines(f)
    expect(lines[1]).toMatch(/^repo create octocat\/kioku-vault --private /)
    expect(lines[2]).toContain('repos/octocat/kioku-vault/contents/.gitignore')
    expect(lines[2]).toContain('branch=main')
    expect(lines[2]).toContain(`content=${Buffer.from(GITIGNORE).toString('base64')}`)
    expect(GITIGNORE).toBe('.obsidian/workspace*.json\n')
  })

  it('stops without creating the repository when the user says no', async () => {
    const f = fake()
    f.command('gh', 'repo view', MISSING_REPO)
    f.answers['does not exist'] = false
    await expect(ensureRepository(f.session, options)).rejects.toThrow(/needs the repository/)
    expect(ghLines(f)).toHaveLength(1)
  })

  it('refuses a public repository', async () => {
    const f = fake()
    f.command('gh', 'repo view', { isPrivate: false, isEmpty: false })
    await expect(ensureRepository(f.session, options)).rejects.toThrow(/is public/)
  })

  it('changes nothing in an existing private repository that has the branch', async () => {
    const f = fake()
    existingRepo(f)
    await ensureRepository(f.session, options)
    expect(ghLines(f)).toEqual(['repo view octocat/kioku-vault --json isPrivate,isEmpty', 'api repos/octocat/kioku-vault/branches/main --silent'])
  })

  it('stops when a repository with commits does not have the branch', async () => {
    const f = fake()
    f.command('gh', 'repo view', { isPrivate: true, isEmpty: false })
    f.command('gh', 'api repos/', { code: 1, stdout: '', stderr: 'gh: Branch not found (HTTP 404)' })
    await expect(ensureRepository(f.session, options)).rejects.toThrow(/has no branch main/)
  })
})

describe('syncInit', () => {
  it('after kioku init, uploads only GITHUB_SYNC_REPOS, reads the App slug when the Worker reports it, prints the install URL and seeds', async () => {
    const f = fake()
    account(f, APP_SECRETS)
    existingRepo(f)
    const reports = [
      null,
      null,
      { id: 4242, slug: 'kioku-octocat' },
    ]
    f.http('/api/sync', () => {
      const app = reports.shift()!
      return Response.json({
        app,
        remotes: app
          ? { personal: 'octocat/kioku-vault@main' }
          : {},
      })
    })
    const upload = recordUpload(f)
    seedReplies(f, ['not_installed', 'seeded'])

    await syncInit(f.session, baseOptions)

    expect(upload.mode).toBe(0o600)
    expect(existsSync(upload.path!)).toBe(false)
    expect(Object.keys(upload.body!.secrets)).toEqual(['GITHUB_SYNC_REPOS'])
    expect(JSON.parse(upload.body!.secrets.GITHUB_SYNC_REPOS!.text)).toEqual({ personal: 'octocat/kioku-vault@main' })
    expect(f.requests.some(r => r.url.includes('api.github.com'))).toBe(false)
    const output = f.output.join('\n')
    expect(output).toContain('https://github.com/apps/kioku-octocat/installations/new')
    expect(output).toContain('seed commit abc123, 12 notes')
    expect(output).not.toContain(TOKEN)
    expect(seedCalls(f)).toHaveLength(2)
    expect(new Headers(seedCalls(f)[0]!.init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`)
  })

  it('for a Kioku set up before the one App, prints the App settings steps and stops without --private-key-file, changing nothing', async () => {
    const f = fake()
    account(f, [])
    existingRepo(f)
    const upload = recordUpload(f)

    await expect(syncInit(f.session, baseOptions)).rejects.toThrow(/--private-key-file/)

    expect(upload.path).toBeUndefined()
    expect(f.requests.map(r => r.url)).toEqual([`${ORIGIN}/api/health`])
    const output = f.output.join('\n')
    expect(output).toContain('set Contents to "Read and write"')
    expect(output).toContain('Subscribe to events: select Push')
    expect(output).toContain(`select Active and set the Webhook URL to ${ORIGIN}/api/sync/github`)
    expect(output).toContain('Generate a private key')
  })

  it('with --private-key-file connects the sign-in App: checks the key with GET /app, sets a new webhook secret, uploads the four secrets, waits for the install and seeds', async () => {
    const f = fake()
    account(f, [])
    existingRepo(f)
    const github = signInAppOnGitHub(f)
    const installs = [404, 200]
    f.http('/installation', (_url, init) => {
      expect(jwtClaims(init).iss).toBe('4242')
      return installs.shift() === 200
        ? Response.json({ id: 99 })
        : Response.json({ message: 'Not Found' }, { status: 404 })
    })
    const upload = recordUpload(f)
    seedReplies(f, ['disabled', 'seeded'])

    await syncInit(f.session, {
      ...baseOptions,
      privateKeyFile: keyFile(),
    })

    expect(github.hooks).toHaveLength(1)
    const hook = github.hooks[0]!
    expect(hook).toMatchObject({ url: `${ORIGIN}/api/sync/github`, content_type: 'json' })
    expect(hook.secret).toMatch(/^[0-9a-f]{64}$/)
    const secrets = upload.body!.secrets
    expect(Object.keys(secrets).sort()).toEqual([...ALL_SECRETS].sort())
    expect(secrets.GITHUB_SYNC_APP_ID!.text).toBe('4242')
    expect(secrets.GITHUB_SYNC_PRIVATE_KEY!.text).toBe(toPkcs8(PKCS1_PEM))
    expect(secrets.GITHUB_SYNC_WEBHOOK_SECRET!.text).toBe(hook.secret)
    expect(JSON.parse(secrets.GITHUB_SYNC_REPOS!.text)).toEqual({ personal: 'octocat/kioku-vault@main' })
    expect(f.calls.flatMap(c => c.args).join(' ')).not.toContain(hook.secret)
    const output = f.output.join('\n')
    expect(output).toContain('https://github.com/apps/kioku-octocat/installations/new')
    expect(output).toContain('seed commit abc123')
    expect(output).not.toContain(hook.secret)
    expect(output).not.toContain('PRIVATE KEY')
  })

  it('refuses a key whose App lacks contents write or the push event, before it changes the webhook or the Worker', async () => {
    const f = fake()
    account(f, [])
    existingRepo(f)
    const github = signInAppOnGitHub(f, {
      permissions: { metadata: 'read' },
      events: [],
    })
    const upload = recordUpload(f)

    await expect(syncInit(f.session, {
      ...baseOptions,
      privateKeyFile: keyFile(),
    }))
      .rejects
      .toThrow('does not have step 1 (Contents: Read and write) and step 2 (the Push event)')
    expect(github.hooks).toEqual([])
    expect(upload.path).toBeUndefined()
  })

  it('refuses a key of another App than the sign-in App', async () => {
    const f = fake()
    account(f, [])
    existingRepo(f)
    const github = signInAppOnGitHub(f, { client_id: 'Iv1.other', slug: 'other-app' })

    await expect(syncInit(f.session, {
      ...baseOptions,
      privateKeyFile: keyFile(),
    })).rejects.toThrow(/belongs to the App other-app, not to the sign-in App Iv1\.signin/)
    expect(github.hooks).toEqual([])
  })

  it('on a rerun with the same repository keeps the App and every secret and only calls the seed again', async () => {
    const f = fake()
    account(f, ALL_SECRETS)
    existingRepo(f)
    f.http('/api/sync', () => Response.json({
      app: { id: 4242, slug: 'kioku-octocat' },
      remotes: { personal: 'octocat/kioku-vault@main' },
    }))
    seedReplies(f, ['not_installed', 'seeded'])

    await syncInit(f.session, baseOptions)

    expect(f.cfCalls().some(l => l.includes('bulk-edit'))).toBe(false)
    expect(f.requests.some(r => r.url.includes('app-manifests'))).toBe(false)
    expect(f.calls.some(c => c.command === 'gh' && c.args[0] === 'repo' && c.args[1] === 'create')).toBe(false)
    expect(seedCalls(f)).toHaveLength(2)
    expect(f.output.join('\n')).toContain('seed commit abc123')
  })

  it('for a second vault keeps the App, merges GITHUB_SYNC_REPOS and uploads only that secret', async () => {
    const f = fake()
    account(f, ALL_SECRETS)
    existingRepo(f)
    f.http('/api/sync', () => Response.json({
      app: { id: 4242, slug: 'kioku-octocat' },
      remotes: { personal: 'octocat/notes@main' },
    }))
    const upload = recordUpload(f)
    seedReplies(f, ['disabled', 'disabled', 'seeded'])

    await syncInit(f.session, { ...baseOptions, vault: 'work' })

    expect(Object.keys(upload.body!.secrets)).toEqual(['GITHUB_SYNC_REPOS'])
    expect(JSON.parse(upload.body!.secrets.GITHUB_SYNC_REPOS!.text)).toEqual({ personal: 'octocat/notes@main', work: 'octocat/kioku-vault@main' })
    expect(f.output.join('\n')).toContain('https://github.com/apps/kioku-octocat/installations/new')
    expect(seedCalls(f).map(r => r.url)).toEqual(Array.from({ length: 3 }).fill(`${ORIGIN}/api/sync/seed?vault=work`))
  })

  it('does not replace the repository of a vault without a yes from the user', async () => {
    const f = fake()
    account(f, ALL_SECRETS)
    existingRepo(f)
    f.http('/api/sync', () => Response.json({
      app: { id: 4242, slug: 'kioku-octocat' },
      remotes: { personal: 'octocat/old@main' },
    }))
    const upload = recordUpload(f)

    await expect(syncInit(f.session, baseOptions)).rejects.toThrow(/keeps syncing with octocat\/old@main/)
    expect(upload.path).toBeUndefined()
  })

  it('refuses a vault that the Worker does not have before it touches the repository or the Worker', async () => {
    const f = fake()
    account(f, ALL_SECRETS)
    const upload = recordUpload(f)

    await expect(syncInit(f.session, { ...baseOptions, vault: 'persnal' })).rejects.toThrow('The Worker has no vault persnal. Its vaults are personal, work. Nothing changed.')
    expect(upload.path).toBeUndefined()
    expect(f.calls.filter(c => c.command === 'gh')).toEqual([])
  })

  it('refuses a repository that another vault syncs with, also on another branch, and uploads nothing', async () => {
    const f = fake()
    account(f, ALL_SECRETS)
    existingRepo(f)
    f.http('/api/sync', () => Response.json({
      app: { id: 4242, slug: 'kioku-octocat' },
      remotes: { personal: 'Octocat/Kioku-Vault@notes' },
    }))
    const upload = recordUpload(f)

    await expect(syncInit(f.session, { ...baseOptions, vault: 'work' })).rejects.toThrow('The vault personal syncs with Octocat/Kioku-Vault@notes. One repository can sync with one vault only')
    expect(upload.path).toBeUndefined()
    expect(seedCalls(f)).toEqual([])
  })

  it('stops without an upload when the Worker has GITHUB_SYNC_REPOS but /api/sync reports no App, even with only some App secrets and --private-key-file', async () => {
    const f = fake()
    account(f, ['GITHUB_SYNC_APP_ID', 'GITHUB_SYNC_PRIVATE_KEY', 'GITHUB_SYNC_REPOS'])
    existingRepo(f)
    f.http('/api/sync', () => Response.json({ app: null, remotes: {} }))
    const upload = recordUpload(f)

    await expect(syncInit(f.session, {
      ...baseOptions,
      vault: 'work',
      privateKeyFile: keyFile(),
    })).rejects.toThrow('reports no App')
    expect(upload.path).toBeUndefined()
  })

  it('stops at once with the server message when the repository already has files (not_empty)', async () => {
    const f = fake()
    seedReplies(f, ['not_empty'])
    await expect(seed(f.session, {
      origin: ORIGIN,
      token: TOKEN,
      vault: 'personal',
      poll: { intervalMs: 1, limitMs: 1000 },
    }))
      .rejects
      .toThrow('HTTP 409 (not_empty): sync seed: not_empty')
    expect(seedCalls(f)).toHaveLength(1)
  })

  it('stops with the last answer when the vault stays disabled past the limit', async () => {
    const f = fake()
    seedReplies(f, Array.from({ length: 1000 }, () => 'disabled' as const))
    await expect(seed(f.session, {
      origin: ORIGIN,
      token: TOKEN,
      vault: 'personal',
      poll: { intervalMs: 1, limitMs: 0 },
    }))
      .rejects
      .toThrow(/\(disabled\)/)
  })

  it('in a dry run creates no repository or secret, changes no App, passes --dry-run to cf and sends no seed', async () => {
    const f = fake({ dryRun: true })
    account(f, [])
    f.command('gh', 'repo view', MISSING_REPO)
    f.answers['does not exist'] = true
    recordUpload(f)

    await syncInit(f.session, { ...baseOptions, token: undefined })

    expect(f.calls.filter(c => c.command === 'gh').map(c => c.args.slice(0, 2).join(' '))).toEqual(['repo view'])
    expect(f.cfCalls().find(l => l.includes('bulk-edit'))).toMatch(/ --dry-run$/)
    expect(f.requests).toEqual([])
    const output = f.output.join('\n')
    expect(output).toContain('set Contents to "Read and write"')
    expect(output).toContain('Would PATCH https://api.github.com/app/hook/config')
    expect(output).toContain('Would run: gh repo create octocat/kioku-vault --private')
    expect(output).toContain('Dry run complete. Nothing changed.')
  })

  it('needs KIOKU_TOKEN before it changes anything', async () => {
    const f = fake()
    await expect(syncInit(f.session, { ...baseOptions, token: undefined })).rejects.toThrow(/KIOKU_TOKEN/)
    expect(f.calls).toEqual([])
  })

  it('refuses a repository that is not <owner>/<name>', async () => {
    const f = fake()
    await expect(syncInit(f.session, { ...baseOptions, repo: 'kioku-vault' })).rejects.toThrow(/--repo must be <owner>\/<name>/)
  })
})
