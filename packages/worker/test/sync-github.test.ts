import type { GitHubApp } from '../src/sync/github'
import type { SyncRemote } from '../src/sync/model'
import { beforeAll, describe, expect, it } from 'vitest'
import { appSlug, branchHead, compareCommits, createAppJwt, diffTrees, installationToken, readBlob, readTree, tokenExpiresSoon, verifyWebhookSignature } from '../src/sync/github'
import { blobSha as sha } from './fixtures/sync'
import { fakeGitHub } from './github'

const remote: SyncRemote = {
  vault: 'personal',
  owner: 'hannoeru',
  repo: 'kioku-vault-personal',
  branch: 'main',
}
const encoder = new TextEncoder()
const bytes = (text: string) => encoder.encode(text).buffer as ArrayBuffer

let app: GitHubApp
let publicKey: CryptoKey

function pem(der: ArrayBuffer): string {
  const base64 = btoa(String.fromCharCode(...new Uint8Array(der)))
  return `-----BEGIN PRIVATE KEY-----\n${base64.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`
}

function unbase64url(part: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))
}

async function repository(options: { files?: Record<string, string>, empty?: boolean } = {}) {
  const head = await fakeGitHub().createRepository(remote.owner, remote.repo, options)
  const { token } = await installationToken(app, remote)
  return { head: head!, token }
}

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  ) as CryptoKeyPair
  app = {
    appId: '123456',
    privateKey: pem(await crypto.subtle.exportKey('pkcs8', pair.privateKey) as ArrayBuffer),
  }
  publicKey = pair.publicKey
})

describe('gitHub App JWT', () => {
  it('is an RS256 JWT issued 60 seconds in the past for at most 10 minutes, signed by the App key', async () => {
    const now = Date.UTC(2026, 10, 22, 12, 0, 0)
    const jwt = await createAppJwt(app, now)
    const [header, payload, signature] = jwt.split('.') as [string, string, string]

    expect(JSON.parse(new TextDecoder().decode(unbase64url(header)))).toEqual({ alg: 'RS256', typ: 'JWT' })
    expect(JSON.parse(new TextDecoder().decode(unbase64url(payload)))).toEqual({
      iat: now / 1000 - 60,
      exp: now / 1000 + 540,
      iss: '123456',
    })
    expect(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, unbase64url(signature), encoder.encode(`${header}.${payload}`))).toBe(true)
  })

  it('refuses a PKCS#1 key with a message that says to convert it', async () => {
    await expect(createAppJwt({ appId: '1', privateKey: '-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----' }))
      .rejects
      .toThrow(/PKCS#8/)
  })

  it('reads the App slug from GET /app', async () => {
    expect(await appSlug(app)).toBe('kioku-sync-test')
  })
})

describe('installation token', () => {
  it('returns a token with its expiry, and the caller refreshes it 5 minutes before that', async () => {
    const start = Date.UTC(2026, 10, 22, 12, 0, 0)
    await fakeGitHub().setNow(start)
    await fakeGitHub().createRepository(remote.owner, remote.repo)

    const first = await installationToken(app, remote)
    expect(first.expires_at).toBe(new Date(start + 60 * 60_000).toISOString())
    expect(tokenExpiresSoon(first.expires_at, start + 54 * 60_000)).toBe(false)
    expect(tokenExpiresSoon(first.expires_at, start + 55 * 60_000)).toBe(true)

    const second = await installationToken(app, remote)
    expect(second.token).not.toBe(first.token)
    expect((await fakeGitHub().stats()).tokensIssued).toBe(2)
  })

  it('reaches the configured repository only', async () => {
    await fakeGitHub().createRepository(remote.owner, remote.repo)
    const other = await fakeGitHub().createRepository(remote.owner, 'other')
    const { token } = await installationToken(app, remote)
    await expect(readTree(token, { ...remote, repo: 'other' }, other!)).rejects.toMatchObject({ status: 404 })
  })
})

describe('reading a repository', () => {
  it('reads the branch head, every blob in the tree at a commit, and a blob as bytes', async () => {
    const note = '---\ntitle: 記憶\n---\n東京の天気は晴れです。\n'
    const { head, token } = await repository({
      files: { 'projects/kioku.md': note, '.obsidian/app.json': '{}' },
    })

    expect(await branchHead(token, remote)).toBe(head)
    const tree = await readTree(token, remote, head)
    expect(tree).toEqual(expect.arrayContaining([
      { path: 'projects/kioku.md', sha: await sha(note) },
      { path: '.obsidian/app.json', sha: await sha('{}') },
    ]))
    expect(tree).toHaveLength(2)
    expect(new TextDecoder().decode(await readBlob(token, remote, tree.find(entry => entry.path === 'projects/kioku.md')!.sha))).toBe(note)
  })

  it('gives no branch head for an empty repository or a missing branch', async () => {
    const { token } = await repository({ empty: true })
    expect(await branchHead(token, remote)).toBeNull()

    await fakeGitHub().reset()
    const filled = await repository()
    expect(await branchHead(filled.token, { ...remote, branch: 'missing' })).toBeNull()
  })
})

describe('compare', () => {
  it('lists added, modified, removed and renamed files with their blob SHAs when head is ahead', async () => {
    const { head: base, token } = await repository({
      files: { 'a.md': 'a\n', 'b.md': 'b\n', 'c.md': 'c\n' },
    })
    const head = await fakeGitHub().push(remote.owner, remote.repo, {
      files: {
        'a.md': 'a, edited\n',
        'b.md': null,
        'c.md': null,
        'folder/c.md': 'c\n',
        'Meeting notes.md': 'new\n',
      },
    })

    const result = await compareCommits(token, remote, base, head)
    expect(result.status).toBe('ahead')
    expect(result.files).toEqual(expect.arrayContaining([
      { path: 'a.md', status: 'modified', blob_sha: await sha('a, edited\n') },
      { path: 'b.md', status: 'removed', blob_sha: await sha('b\n') },
      {
        path: 'folder/c.md',
        status: 'renamed',
        previous_path: 'c.md',
        blob_sha: await sha('c\n'),
      },
      { path: 'Meeting notes.md', status: 'added', blob_sha: await sha('new\n') },
    ]))
    expect(result.files).toHaveLength(4)
  })

  it('returns identical with no files for the same commit', async () => {
    const { head, token } = await repository({
      files: { 'a.md': 'a\n' },
    })
    expect(await compareCommits(token, remote, head, head)).toEqual({ status: 'identical', files: [] })
  })

  it('answers a comparison that reaches the 300-file limit with a tree diff that lists every file', async () => {
    const { head: base, token } = await repository({
      files: { 'keep.md': 'keep\n' },
    })
    const files = Object.fromEntries(Array.from({ length: 305 }, (_, i) => [`bulk/${i}.md`, `note ${i}\n`]))
    const head = await fakeGitHub().push(remote.owner, remote.repo, { files })

    const result = await compareCommits(token, remote, base, head)
    expect(result.status).toBe('ahead')
    expect(result.files).toHaveLength(305)
    expect(result.files).toContainEqual({ path: 'bulk/304.md', status: 'added', blob_sha: await sha('note 304\n') })
  })

  it('reports a force push as diverged with no files, and a tree diff gives the change from base to head', async () => {
    const { head: root, token } = await repository({
      files: { 'a.md': 'a\n' },
    })
    const synced = await fakeGitHub().push(remote.owner, remote.repo, {
      files: { 'kioku.md': 'from kioku\n' },
    })
    const forced = await fakeGitHub().push(remote.owner, remote.repo, {
      parent: root,
      files: { 'a.md': 'rewritten\n' },
    })

    expect(await compareCommits(token, remote, synced, forced)).toEqual({ status: 'diverged', files: [] })
    const files = diffTrees(await readTree(token, remote, synced), await readTree(token, remote, forced))
    expect(files).toEqual(expect.arrayContaining([
      { path: 'a.md', status: 'modified', blob_sha: await sha('rewritten\n') },
      { path: 'kioku.md', status: 'removed', blob_sha: await sha('from kioku\n') },
    ]))
    expect(files).toHaveLength(2)
  })
})

describe('webhook signature', () => {
  const secret = 'webhook secret'
  const body = bytes('{"ref":"refs/heads/main","after":"abc"}')

  async function sign(key: string, data: ArrayBuffer) {
    const hmac = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    return `sha256=${[
      ...new Uint8Array(await crypto.subtle.sign('HMAC', hmac, data)),
    ].map(b => b.toString(16).padStart(2, '0')).join('')}`
  }

  it('accepts the HMAC-SHA256 of the raw body', async () => {
    expect(await verifyWebhookSignature(secret, body, await sign(secret, body))).toBe(true)
  })

  it('refuses a changed body, a wrong secret, and a missing or malformed header', async () => {
    const good = await sign(secret, body)
    expect(await verifyWebhookSignature(secret, bytes('{"ref":"refs/heads/evil"}'), good)).toBe(false)
    expect(await verifyWebhookSignature(secret, body, await sign('other secret', body))).toBe(false)
    expect(await verifyWebhookSignature(secret, body, null)).toBe(false)
    expect(await verifyWebhookSignature(secret, body, good.replace('sha256=', 'sha1='))).toBe(false)
    expect(await verifyWebhookSignature(secret, body, 'sha256=zz')).toBe(false)
  })
})
