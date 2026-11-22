import type { SyncInitOptions } from '../src/sync.ts'
import type { Call, Fake } from './fakes.ts'
import { Buffer } from 'node:buffer'
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { readSyncApp, syncAppManifest } from '../src/github-app.ts'
import { appJwt, ensureRepository, GITIGNORE, seed, syncInit } from '../src/sync.ts'
import { ACCOUNT, fake, ok, REPO_ROOT } from './fakes.ts'

const ORIGIN = 'https://kioku.example.com'
const { privateKey: PKCS1_PEM, publicKey: PUBLIC_PEM } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})
const WEBHOOK_SECRET = 'github-made-webhook-secret'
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
  f.command('gh', 'api user', ok('16288797\toctocat'))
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

type SeedReply = 'seeded' | 'already_seeded' | 'disabled' | 'not_empty'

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

function githubCompletesManifest(f: Fake) {
  f.http('app-manifests/', () => Response.json({
    id: 4242,
    slug: 'kioku-sync-octocat',
    html_url: 'https://github.com/apps/kioku-sync-octocat',
    client_id: 'Iv1.sync',
    client_secret: 'unused-client-secret',
    pem: PKCS1_PEM,
    webhook_secret: WEBHOOK_SECRET,
  }, { status: 201 }))
  f.listen((message) => {
    const base = message.match(/^Open (http:\/\/127\.0\.0\.1:\d+\/) to create/)?.[1]
    if (!base)
      return
    void (async () => {
      const page = await (await fetch(base)).text()
      const state = page.match(/state=([0-9a-f]+)/)![1]!
      await fetch(`${base}created?state=${state}&code=manifest-code`)
    })()
  })
}

describe('the sync GitHub App', () => {
  it('asks for contents write and push events, with an active webhook at /api/sync/github', () => {
    expect(syncAppManifest('kioku-sync-octocat', ORIGIN, 'http://127.0.0.1:1/created')).toMatchObject({
      public: false,
      default_permissions: { contents: 'write' },
      default_events: ['push'],
      hook_attributes: { url: `${ORIGIN}/api/sync/github`, active: true },
    })
  })

  it('keeps the App ID, the webhook secret and the private key converted from PKCS#1 to PKCS#8', () => {
    const app = readSyncApp({
      id: 7,
      slug: 's',
      pem: PKCS1_PEM,
      webhook_secret: 'w',
      client_secret: 'c',
    })!
    expect(PKCS1_PEM).toContain('BEGIN RSA PRIVATE KEY')
    expect(app.privateKey).toMatch(/^-----BEGIN PRIVATE KEY-----\n/)
    expect(app).toMatchObject({ id: '7', slug: 's', webhookSecret: 'w' })
    expect(JSON.stringify(app)).not.toContain('"c"')
  })

  it('refuses a conversion without a private key or webhook secret', () => {
    expect(readSyncApp({
      id: 7,
      slug: 's',
      pem: PKCS1_PEM,
      webhook_secret: null,
    })).toBeUndefined()
  })

  it('signs an RS256 App JWT that the App public key verifies, valid for less than 10 minutes', () => {
    const now = Date.UTC(2026, 10, 22)
    const jwt = appJwt('4242', readSyncApp({
      id: 4242,
      slug: 's',
      pem: PKCS1_PEM,
      webhook_secret: 'w',
    })!.privateKey, now)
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
  it('on a first run creates the App, waits for the install, uploads the four secrets from a 0600 file, then seeds', async () => {
    const f = fake()
    account(f, ['GITHUB_CLIENT_ID', 'COOKIE_SECRET'])
    f.command('gh', 'repo view', MISSING_REPO)
    f.command('gh', 'repo create', ok(''))
    f.command('gh', 'api --method PUT', ok('{}'))
    githubCompletesManifest(f)
    const installs = [404, 404, 200]
    f.http('/installation', (_url, init) => {
      expect(new Headers(init?.headers).get('authorization')).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/)
      const status = installs.shift()!
      return status === 200
        ? Response.json({ id: 99 })
        : Response.json({ message: 'Not Found' }, { status })
    })
    const upload = recordUpload(f)
    seedReplies(f, ['disabled', 'seeded'])

    await syncInit(f.session, baseOptions)

    expect(upload.mode).toBe(0o600)
    expect(existsSync(upload.path!)).toBe(false)
    const secrets = upload.body!.secrets
    expect(Object.keys(secrets).sort()).toEqual([
      'GITHUB_SYNC_APP_ID',
      'GITHUB_SYNC_PRIVATE_KEY',
      'GITHUB_SYNC_REPOS',
      'GITHUB_SYNC_WEBHOOK_SECRET',
    ])
    expect(secrets.GITHUB_SYNC_APP_ID).toEqual({ type: 'secret_text', name: 'GITHUB_SYNC_APP_ID', text: '4242' })
    expect(secrets.GITHUB_SYNC_PRIVATE_KEY!.text).toMatch(/^-----BEGIN PRIVATE KEY-----/)
    expect(secrets.GITHUB_SYNC_WEBHOOK_SECRET!.text).toBe(WEBHOOK_SECRET)
    expect(JSON.parse(secrets.GITHUB_SYNC_REPOS!.text)).toEqual({ personal: 'octocat/kioku-vault@main' })

    const cfLines = f.cfCalls()
    expect(cfLines.find(l => l.startsWith('workers secrets bulk-edit'))).toMatch(/^workers secrets bulk-edit --worker kioku --file \S+$/)
    expect(f.calls.flatMap(c => c.args).join(' ')).not.toContain(WEBHOOK_SECRET)
    const seeds = seedCalls(f)
    expect(seeds).toHaveLength(2)
    expect(seeds[0]!.url).toBe(`${ORIGIN}/api/sync/seed?vault=personal`)
    expect(new Headers(seeds[0]!.init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`)
    const output = f.output.join('\n')
    expect(output).toContain('seed commit abc123, 12 notes')
    expect(output).not.toContain(WEBHOOK_SECRET)
    expect(output).not.toContain(TOKEN)
    expect(output).not.toContain('PRIVATE KEY')
  })

  it('on a rerun with the same repository keeps the App and every secret and only calls the seed again', async () => {
    const f = fake()
    account(f, [
      'GITHUB_SYNC_APP_ID',
      'GITHUB_SYNC_PRIVATE_KEY',
      'GITHUB_SYNC_WEBHOOK_SECRET',
      'GITHUB_SYNC_REPOS',
    ])
    existingRepo(f)
    f.http('/api/sync', () => Response.json({
      app: { id: 4242, slug: 'kioku-sync-octocat' },
      remotes: { personal: 'octocat/kioku-vault@main' },
    }))
    seedReplies(f, ['already_seeded'])

    await syncInit(f.session, baseOptions)

    expect(f.cfCalls().some(l => l.includes('bulk-edit'))).toBe(false)
    expect(f.requests.some(r => r.url.includes('app-manifests'))).toBe(false)
    expect(f.calls.some(c => c.command === 'gh' && c.args[0] === 'repo' && c.args[1] === 'create')).toBe(false)
    expect(seedCalls(f)).toHaveLength(1)
    expect(f.output.join('\n')).toContain('the repository was seeded before')
  })

  it('for a second vault keeps the App, merges GITHUB_SYNC_REPOS and uploads only that secret', async () => {
    const f = fake()
    account(f, [
      'GITHUB_SYNC_APP_ID',
      'GITHUB_SYNC_PRIVATE_KEY',
      'GITHUB_SYNC_WEBHOOK_SECRET',
      'GITHUB_SYNC_REPOS',
    ])
    existingRepo(f)
    f.http('/api/sync', () => Response.json({
      app: { id: 4242, slug: 'kioku-sync-octocat' },
      remotes: { personal: 'octocat/notes@main' },
    }))
    const upload = recordUpload(f)
    seedReplies(f, ['disabled', 'disabled', 'seeded'])

    await syncInit(f.session, { ...baseOptions, vault: 'work' })

    expect(Object.keys(upload.body!.secrets)).toEqual(['GITHUB_SYNC_REPOS'])
    expect(JSON.parse(upload.body!.secrets.GITHUB_SYNC_REPOS!.text)).toEqual({ personal: 'octocat/notes@main', work: 'octocat/kioku-vault@main' })
    expect(f.output.join('\n')).toContain('https://github.com/apps/kioku-sync-octocat/installations/new')
    expect(seedCalls(f).map(r => r.url)).toEqual(Array.from({ length: 3 }).fill(`${ORIGIN}/api/sync/seed?vault=work`))
  })

  it('does not replace the repository of a vault without a yes from the user', async () => {
    const f = fake()
    account(f, [
      'GITHUB_SYNC_APP_ID',
      'GITHUB_SYNC_PRIVATE_KEY',
      'GITHUB_SYNC_WEBHOOK_SECRET',
      'GITHUB_SYNC_REPOS',
    ])
    existingRepo(f)
    f.http('/api/sync', () => Response.json({
      app: { id: 4242, slug: 'kioku-sync-octocat' },
      remotes: { personal: 'octocat/old@main' },
    }))
    const upload = recordUpload(f)

    await expect(syncInit(f.session, baseOptions)).rejects.toThrow(/keeps syncing with octocat\/old@main/)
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

  it('in a dry run creates no repository, App or secret, passes --dry-run to cf and sends no seed', async () => {
    const f = fake({ dryRun: true })
    account(f, [])
    f.command('gh', 'repo view', MISSING_REPO)
    f.answers['does not exist'] = true
    recordUpload(f)

    await syncInit(f.session, { ...baseOptions, token: undefined })

    expect(f.calls.filter(c => c.command === 'gh').map(c => c.args.slice(0, 2).join(' '))).toEqual(['repo view', 'api user'])
    expect(f.cfCalls().find(l => l.includes('bulk-edit'))).toMatch(/ --dry-run$/)
    expect(f.requests).toEqual([])
    const output = f.output.join('\n')
    expect(output).toContain('"default_permissions": {\n    "contents": "write"\n  }')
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
