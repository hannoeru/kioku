import type { GitHubApp } from '../src/sync/github'
import { beforeAll, describe, expect, it } from 'vitest'
import { createAppJwt, gitBlobSha, GitHubRepository, installationToken, verifyWebhookSignature } from '../src/sync/github'
import { fakeGitHub } from './github'

const remote = { owner: 'hannoeru', repo: 'kioku-vault-personal' }
const encoder = new TextEncoder()

let app: GitHubApp
let publicKey: CryptoKey

function pem(der: ArrayBuffer): string {
  const base64 = btoa(String.fromCharCode(...new Uint8Array(der)))
  return `-----BEGIN PRIVATE KEY-----\n${base64.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`
}

function unbase64url(part: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))
}

async function repository(files: Record<string, string> = {}) {
  const head = await fakeGitHub().createRepository(remote.owner, remote.repo, { files })
  const { token } = await installationToken(app, remote, null)
  return {
    head,
    repo: new GitHubRepository(token, remote),
  }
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
})

describe('installation token', () => {
  it('keeps the cached token until 5 minutes before it expires, then gets a new one', async () => {
    const start = Date.UTC(2026, 10, 22, 12, 0, 0)
    await fakeGitHub().setNow(start)
    await fakeGitHub().createRepository(remote.owner, remote.repo)

    const first = await installationToken(app, remote, null, start)
    expect(first.expiresAt).toBe(start + 60 * 60_000)

    expect(await installationToken(app, remote, first, start + 54 * 60_000)).toBe(first)
    expect((await fakeGitHub().stats()).tokensIssued).toBe(1)

    await fakeGitHub().setNow(start + 56 * 60_000)
    const second = await installationToken(app, remote, first, start + 56 * 60_000)
    expect(second.token).not.toBe(first.token)
    expect((await fakeGitHub().stats()).tokensIssued).toBe(2)
  })

  it('is scoped to the configured repository only', async () => {
    await fakeGitHub().createRepository(remote.owner, remote.repo)
    const other = await fakeGitHub().createRepository(remote.owner, 'other')
    const { token } = await installationToken(app, remote, null)
    await expect(new GitHubRepository(token, { owner: remote.owner, repo: 'other' }).commit(other)).rejects.toMatchObject({ status: 404 })
  })
})

describe('reading a repository', () => {
  it('reads the head, the commit, the tree at a commit and a blob as bytes', async () => {
    const note = '---\ntitle: 記憶\n---\n東京の天気は晴れです。\n'
    const { head, repo } = await repository({ 'projects/kioku.md': note, '.obsidian/app.json': '{}' })

    expect(await repo.headCommit('main')).toBe(head)
    const commit = await repo.commit(head)
    expect(commit.parents).toEqual([])
    const tree = await repo.tree(head)
    expect(tree).toEqual(await repo.tree(commit.tree))
    const file = tree.find(entry => entry.path === 'projects/kioku.md')!
    expect(file).toEqual({
      path: 'projects/kioku.md',
      mode: '100644',
      type: 'blob',
      sha: await gitBlobSha(note),
    })
    expect(tree.find(entry => entry.path === 'projects')?.type).toBe('tree')
    expect(new TextDecoder().decode(await repo.blob(file.sha))).toBe(note)
  })
})

describe('compare', () => {
  it('lists added, modified, removed and renamed files with their blob SHAs', async () => {
    const { head: base, repo } = await repository({ 'a.md': 'a\n', 'b.md': 'b\n', 'c.md': 'c\n' })
    const head = await fakeGitHub().push(remote.owner, remote.repo, {
      files: {
        'a.md': 'a, edited\n',
        'b.md': null,
        'c.md': null,
        'folder/c.md': 'c\n',
        'Meeting notes.md': 'new\n',
      },
    })

    const result = await repo.compare(base, head)
    expect(result.via).toBe('compare')
    expect(result.files).toEqual(expect.arrayContaining([
      { path: 'a.md', status: 'modified', blob_sha: await gitBlobSha('a, edited\n') },
      { path: 'b.md', status: 'removed', blob_sha: await gitBlobSha('b\n') },
      {
        path: 'folder/c.md',
        status: 'renamed',
        previous_path: 'c.md',
        blob_sha: await gitBlobSha('c\n'),
      },
      { path: 'Meeting notes.md', status: 'added', blob_sha: await gitBlobSha('new\n') },
    ]))
    expect(result.files).toHaveLength(4)
  })

  it('returns no files for the same commit', async () => {
    const { head, repo } = await repository({ 'a.md': 'a\n' })
    expect(await repo.compare(head, head)).toEqual({ files: [], via: 'compare' })
  })

  it('falls back to a tree diff when compare reaches its 300-file limit, and still lists every file', async () => {
    const { head: base, repo } = await repository({ 'keep.md': 'keep\n' })
    const files = Object.fromEntries(Array.from({ length: 305 }, (_, i) => [`bulk/${i}.md`, `note ${i}\n`]))
    const head = await fakeGitHub().push(remote.owner, remote.repo, { files })

    const result = await repo.compare(base, head)
    expect(result.via).toBe('tree')
    expect(result.files).toHaveLength(305)
    expect(result.files).toContainEqual({ path: 'bulk/304.md', status: 'added', blob_sha: await gitBlobSha('note 304\n') })
  })

  it('diffs base against head, not against the merge base, after a force push', async () => {
    const { head: root, repo } = await repository({ 'a.md': 'a\n' })
    const synced = await fakeGitHub().push(remote.owner, remote.repo, {
      files: { 'kioku.md': 'from kioku\n' },
    })
    const forced = await fakeGitHub().push(remote.owner, remote.repo, {
      parent: root,
      files: { 'a.md': 'rewritten\n' },
    })

    const result = await repo.compare(synced, forced)
    expect(result.via).toBe('tree')
    expect(result.files).toEqual(expect.arrayContaining([
      { path: 'a.md', status: 'modified', blob_sha: await gitBlobSha('rewritten\n') },
      { path: 'kioku.md', status: 'removed', blob_sha: await gitBlobSha('from kioku\n') },
    ]))
    expect(result.files).toHaveLength(2)
  })
})

describe('writing a commit', () => {
  it('creates blobs, a tree on the head tree, a commit, and fast-forwards the branch', async () => {
    const { head, repo } = await repository({ 'a.md': 'a\n', 'old.md': 'old\n', '.obsidian/app.json': '{}' })
    const blob = await repo.createBlob('東京\n')
    expect(blob).toBe(await gitBlobSha('東京\n'))

    const tree = await repo.createTree((await repo.commit(head)).tree, [
      { path: 'b.md', sha: blob },
      { path: 'c.md', content: 'c\n' },
      { path: 'old.md', sha: null },
    ])
    const commit = await repo.createCommit({
      message: 'Kioku: 3 notes',
      tree,
      parents: [head],
    })

    expect(await repo.updateRef('main', commit)).toEqual({ status: 'updated', sha: commit })
    expect(await fakeGitHub().files(remote.owner, remote.repo)).toEqual({
      'a.md': 'a\n',
      'b.md': '東京\n',
      'c.md': 'c\n',
      '.obsidian/app.json': '{}',
    })
  })

  it('reports a ref update that is not a fast-forward as a result and leaves the branch alone', async () => {
    const { head, repo } = await repository({ 'a.md': 'a\n' })
    const userPush = await fakeGitHub().push(remote.owner, remote.repo, {
      files: { 'a.md': 'user edit\n' },
    })

    const tree = await repo.createTree((await repo.commit(head)).tree, [
      { path: 'a.md', content: 'kioku edit\n' },
    ])
    const commit = await repo.createCommit({
      message: 'Kioku',
      tree,
      parents: [head],
    })

    expect(await repo.updateRef('main', commit)).toEqual({ status: 'not_fast_forward' })
    expect(await repo.headCommit('main')).toBe(userPush)
  })

  it('throws a GitHubError for other failures', async () => {
    const { repo } = await repository()
    await expect(repo.updateRef('missing', '0'.repeat(40))).rejects.toMatchObject({ name: 'GitHubError', status: 422 })
  })
})

describe('webhook signature', () => {
  const secret = 'webhook secret'
  const body = encoder.encode('{"ref":"refs/heads/main","after":"abc"}')

  async function sign(key: string, data: BufferSource) {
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
    expect(await verifyWebhookSignature(secret, encoder.encode('{"ref":"refs/heads/evil"}'), good)).toBe(false)
    expect(await verifyWebhookSignature(secret, body, await sign('other secret', body))).toBe(false)
    expect(await verifyWebhookSignature(secret, body, null)).toBe(false)
    expect(await verifyWebhookSignature(secret, body, good.replace('sha256=', 'sha1='))).toBe(false)
    expect(await verifyWebhookSignature(secret, body, 'sha256=zz')).toBe(false)
  })
})

describe('git blob SHA', () => {
  it('equals `git hash-object` for ASCII, Japanese and empty content', async () => {
    expect(await gitBlobSha('hello world\n')).toBe('3b18e512dba79e4c8300dd08aeb37f8e728b8dad')
    expect(await gitBlobSha('---\ntitle: 記憶\n---\n東京の天気は晴れです。\n')).toBe('9d5d4e3ee50656f068192a55e6d076cb501c2fd6')
    expect(await gitBlobSha(new Uint8Array())).toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391')
  })
})
