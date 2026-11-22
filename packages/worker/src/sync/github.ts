import type { ChangedFile, SyncRemote } from './model'

// GitHub REST API, version 2026-03-10: https://docs.github.com/en/rest
const API = 'https://api.github.com'
const API_VERSION = '2026-03-10'
// https://docs.github.com/en/rest/commits/commits#compare-two-commits: "up to 300 changed files for the entire comparison"
const COMPARE_FILE_LIMIT = 300
const TOKEN_REFRESH_MARGIN_MS = 5 * 60_000

const encoder = new TextEncoder()

export class GitHubError extends Error {
  constructor(readonly status: number, readonly route: string, readonly body: string) {
    super(`GitHub ${route} answered ${status}: ${body.slice(0, 200)}`)
    this.name = 'GitHubError'
  }
}

export interface GitHubApp {
  appId: string
  // PKCS#8 PEM ("BEGIN PRIVATE KEY"). GitHub issues PKCS#1; `kioku sync init` converts it once.
  privateKey: string
}

export interface InstallationToken {
  token: string
  expires_at: string
}

export interface TreeBlob {
  path: string
  sha: string
}

export type CompareStatus = 'ahead' | 'behind' | 'identical' | 'diverged'

// A file to set from text, or to point at a blob that is already in the repository (`sha`), or to delete (`sha: null`).
export type CommitFile
  = | { path: string, content: string }
    | { path: string, sha: string | null }

function base64url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes)
    binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64(text: string): string {
  let binary = ''
  for (const byte of encoder.encode(text))
    binary += String.fromCharCode(byte)
  return btoa(binary)
}

function hex(bytes: ArrayBuffer): string {
  return [
    ...new Uint8Array(bytes),
  ].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function pkcs8Der(pem: string): Uint8Array<ArrayBuffer> {
  if (pem.includes('BEGIN RSA PRIVATE KEY'))
    throw new Error('GitHub App private key is PKCS#1; convert it to PKCS#8 (BEGIN PRIVATE KEY)')
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '')
  return Uint8Array.from(atob(body), char => char.charCodeAt(0))
}

// https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app
export async function createAppJwt(app: GitHubApp, now = Date.now()): Promise<string> {
  const key = await crypto.subtle.importKey('pkcs8', pkcs8Der(app.privateKey), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const iat = Math.floor(now / 1000) - 60
  const header = base64url(encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })))
  const payload = base64url(encoder.encode(JSON.stringify({ iat, exp: iat + 600, iss: app.appId })))
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(`${header}.${payload}`))
  return `${header}.${payload}.${base64url(new Uint8Array(signature))}`
}

async function request(route: string, credential: string, init: { method?: string, body?: unknown, accept?: string } = {}): Promise<Response> {
  return fetch(`${API}${route}`, {
    method: init.method ?? 'GET',
    headers: {
      'Accept': init.accept ?? 'application/vnd.github+json',
      'Authorization': `Bearer ${credential}`,
      'User-Agent': 'kioku-sync',
      'X-GitHub-Api-Version': API_VERSION,
      ...(init.body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: init.body === undefined
      ? undefined
      : JSON.stringify(init.body),
  })
}

async function json<T>(route: string, credential: string, init?: { method?: string, body?: unknown }): Promise<T> {
  const response = await request(route, credential, init)
  if (!response.ok)
    throw new GitHubError(response.status, route, await response.text())
  return response.json<T>()
}

function repoRoute(remote: SyncRemote): string {
  return `/repos/${remote.owner}/${remote.repo}`
}

// https://docs.github.com/en/rest/apps/apps#get-the-authenticated-app
export async function appSlug(app: GitHubApp): Promise<string> {
  const found = await json<{ slug: string }>('/app', await createAppJwt(app))
  return found.slug
}

// A new token that reaches the remote's repository only. Installation tokens last 1 hour; the caller keeps it
// and asks again when `tokenExpiresSoon` says so.
// https://docs.github.com/en/rest/apps/apps#get-a-repository-installation-for-the-authenticated-app
// https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app
export async function installationToken(app: GitHubApp, remote: SyncRemote): Promise<InstallationToken> {
  const jwt = await createAppJwt(app)
  const installation = await json<{ id: number }>(`${repoRoute(remote)}/installation`, jwt)
  const created = await json<InstallationToken>(`/app/installations/${installation.id}/access_tokens`, jwt, {
    method: 'POST',
    body: {
      repositories: [remote.repo],
    },
  })
  return { token: created.token, expires_at: created.expires_at }
}

export function tokenExpiresSoon(expiresAt: string, now = Date.now()): boolean {
  return Date.parse(expiresAt) - TOKEN_REFRESH_MARGIN_MS <= now
}

// null when the branch does not exist or the repository is empty (the Git Data API answers 409 for an empty repository:
// https://docs.github.com/en/rest/guides/using-the-rest-api-to-interact-with-your-git-database).
// GitHub also answers 404 when the token cannot reach the repository, so a 404 means "no branch" only when the repository answers.
// https://docs.github.com/en/rest/git/refs#get-a-reference
// https://docs.github.com/en/rest/repos/repos#get-a-repository
export async function branchHead(token: string, remote: SyncRemote): Promise<string | null> {
  const route = `${repoRoute(remote)}/git/ref/heads/${remote.branch}`
  const response = await request(route, token)
  if (response.status === 409)
    return null
  if (response.status === 404) {
    await json(repoRoute(remote), token)
    return null
  }
  if (!response.ok)
    throw new GitHubError(response.status, route, await response.text())
  return (await response.json<{ object: { sha: string } }>()).object.sha
}

type DiffStatus = 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged'

function changedFile(file: { filename: string, status: DiffStatus, sha: string, previous_filename?: string }): ChangedFile | null {
  switch (file.status) {
    case 'unchanged':
      return null
    case 'copied':
      return { path: file.filename, status: 'added', blob_sha: file.sha }
    case 'changed':
      return { path: file.filename, status: 'modified', blob_sha: file.sha }
    case 'renamed':
      return {
        path: file.filename,
        status: 'renamed',
        previous_path: file.previous_filename!,
        blob_sha: file.sha,
      }
    default:
      return { path: file.filename, status: file.status, blob_sha: file.sha }
  }
}

// Tree diff has no rename detection: a moved file is one removed and one added entry.
export function diffTrees(base: TreeBlob[], head: TreeBlob[]): ChangedFile[] {
  const before = new Map(base.map(entry => [entry.path, entry.sha]))
  const after = new Map(head.map(entry => [entry.path, entry.sha]))
  const files: ChangedFile[] = []
  for (const [path, sha] of after) {
    const previous = before.get(path)
    if (previous === undefined)
      files.push({ path, status: 'added', blob_sha: sha })
    else if (previous !== sha)
      files.push({ path, status: 'modified', blob_sha: sha })
  }
  for (const [path, sha] of before) {
    if (!after.has(path))
      files.push({ path, status: 'removed', blob_sha: sha })
  }
  return files
}

// Three-dot compare diffs from the merge base, so its files are base-to-head only when head is ahead of base.
// For 'behind' and 'diverged' the files are empty; the caller diffs the two trees.
// Files appear only on the first page and stop at 300 for the whole comparison, so paging gives no more files:
// the commit list is cut to one entry, and a comparison that reaches 300 files is answered by a tree diff here.
// https://docs.github.com/en/rest/commits/commits#compare-two-commits
export async function compareCommits(token: string, remote: SyncRemote, base: string, head: string): Promise<{ status: CompareStatus, files: ChangedFile[] }> {
  const result = await json<{ status: CompareStatus, files?: Parameters<typeof changedFile>[0][] }>(
    `${repoRoute(remote)}/compare/${base}...${head}?per_page=1`,
    token,
  )
  if (result.status !== 'ahead' && result.status !== 'identical')
    return { status: result.status, files: [] }
  const files = result.files ?? []
  if (files.length < COMPARE_FILE_LIMIT) {
    return {
      status: result.status,
      files: files.map(changedFile).filter(file => file !== null),
    }
  }
  const [before, after] = await Promise.all([
    readTree(token, remote, base),
    readTree(token, remote, head),
  ])
  return {
    status: result.status,
    files: diffTrees(before, after),
  }
}

// Every blob under a commit (GitHub accepts a commit SHA for the tree endpoint, measured with `gh api`).
// https://docs.github.com/en/rest/git/trees#get-a-tree
export async function readTree(token: string, remote: SyncRemote, commit: string): Promise<TreeBlob[]> {
  const tree = await json<{ truncated: boolean, tree: { path: string, type: string, sha: string }[] }>(
    `${repoRoute(remote)}/git/trees/${commit}?recursive=1`,
    token,
  )
  if (tree.truncated)
    throw new Error(`GitHub tree ${commit} is larger than the recursive limit (100,000 entries or 7 MB)`)
  return tree.tree.filter(entry => entry.type === 'blob').map(({ path, sha }) => ({ path, sha }))
}

// https://docs.github.com/en/rest/git/blobs#get-a-blob (raw media type)
export async function readBlob(token: string, remote: SyncRemote, sha: string): Promise<Uint8Array> {
  const route = `${repoRoute(remote)}/git/blobs/${sha}`
  const response = await request(route, token, { accept: 'application/vnd.github.raw+json' })
  if (!response.ok)
    throw new GitHubError(response.status, route, await response.text())
  return new Uint8Array(await response.arrayBuffer())
}

// One commit that sets or deletes each file on top of `parent`'s tree. With no author, GitHub writes the App's bot as
// author and committer. It does not move the branch, except for an empty
// repository (`parent: null`): the Git Data API answers 409 there, so the first file goes in through the Contents API,
// which makes the first commit and the branch, and the other files are committed on top of it.
// https://docs.github.com/en/rest/guides/using-the-rest-api-to-interact-with-your-git-database
// https://docs.github.com/en/rest/repos/contents#create-or-update-file-contents
// https://docs.github.com/en/rest/git/trees#create-a-tree
// https://docs.github.com/en/rest/git/commits#create-a-commit
export async function createCommit(token: string, remote: SyncRemote, input: { parent: string | null, message: string, files: CommitFile[] }): Promise<string> {
  let parent = input.parent
  let files = input.files
  if (parent === null) {
    const [first, ...rest] = files
    if (!first || !('content' in first))
      throw new Error('the first commit in an empty repository needs a file with content first')
    const created = await json<{ commit: { sha: string } }>(`${repoRoute(remote)}/contents/${first.path.split('/').map(encodeURIComponent).join('/')}`, token, {
      method: 'PUT',
      body: {
        message: input.message,
        content: base64(first.content),
        branch: remote.branch,
      },
    })
    if (rest.length === 0)
      return created.commit.sha
    parent = created.commit.sha
    files = rest
  }
  const base = await json<{ tree: { sha: string } }>(`${repoRoute(remote)}/git/commits/${parent}`, token)
  const tree = await json<{ sha: string }>(`${repoRoute(remote)}/git/trees`, token, {
    method: 'POST',
    body: {
      base_tree: base.tree.sha,
      tree: files.map(file => ({
        path: file.path,
        mode: '100644',
        type: 'blob',
        ...('content' in file
          ? { content: file.content }
          : { sha: file.sha }),
      })),
    },
  })
  const commit = await json<{ sha: string }>(`${repoRoute(remote)}/git/commits`, token, {
    method: 'POST',
    body: {
      message: input.message,
      tree: tree.sha,
      parents: [parent],
    },
  })
  return commit.sha
}

// Moves the branch to `sha`, never forced. `create: true` makes the branch, and a branch that already exists
// (an empty repository's first commit made it) is fast-forwarded instead. GitHub refuses a non-fast-forward with 422.
// https://docs.github.com/en/rest/git/refs#create-a-reference
// https://docs.github.com/en/rest/git/refs#update-a-reference
export async function updateRef(token: string, remote: SyncRemote, input: { sha: string, create: boolean }): Promise<'updated' | 'not_fast_forward'> {
  if (input.create) {
    const route = `${repoRoute(remote)}/git/refs`
    const response = await request(route, token, {
      method: 'POST',
      body: { ref: `refs/heads/${remote.branch}`, sha: input.sha },
    })
    if (response.ok)
      return 'updated'
    const body = await response.text()
    if (response.status !== 422 || !/already exists/i.test(body))
      throw new GitHubError(response.status, route, body)
  }
  const route = `${repoRoute(remote)}/git/refs/heads/${remote.branch}`
  const response = await request(route, token, {
    method: 'PATCH',
    body: { sha: input.sha, force: false },
  })
  if (response.ok)
    return 'updated'
  const body = await response.text()
  if (response.status === 422 && /fast[ -]forward/i.test(body))
    return 'not_fast_forward'
  throw new GitHubError(response.status, route, body)
}

function hexBytes(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value))
    return null
  return Uint8Array.from(value.match(/../g)!, pair => Number.parseInt(pair, 16))
}

// HMAC-SHA256 of the raw body, compared in constant time by crypto.subtle.verify.
// https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
export async function verifyWebhookSignature(secret: string, body: ArrayBuffer, header: string | null): Promise<boolean> {
  const signature = header?.startsWith('sha256=')
    ? hexBytes(header.slice('sha256='.length))
    : null
  if (!signature)
    return false
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
  return crypto.subtle.verify('HMAC', key, signature, body)
}

// Same value as `git hash-object`: SHA-1 of "blob <byte length>\0<content>".
export async function gitBlobSha(content: Uint8Array): Promise<string> {
  const header = encoder.encode(`blob ${content.byteLength}\0`)
  const object = new Uint8Array(header.byteLength + content.byteLength)
  object.set(header)
  object.set(content, header.byteLength)
  return hex(await crypto.subtle.digest('SHA-1', object))
}
