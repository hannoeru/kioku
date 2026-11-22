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
  expiresAt: number
}

export interface TreeEntry {
  path: string
  mode: string
  type: 'blob' | 'tree' | 'commit'
  sha: string
}

export interface Commit {
  sha: string
  tree: string
  parents: string[]
}

export type TreeChange
  = | { path: string, content: string }
    | { path: string, sha: string | null }

export type RefUpdate = { status: 'updated', sha: string } | { status: 'not_fast_forward' }

export interface Comparison {
  files: ChangedFile[]
  // 'tree' when compare could not give the base-to-head diff (300-file limit, or the base is not an ancestor of head)
  via: 'compare' | 'tree'
}

function base64url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes)
    binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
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

// Returns `cached` while it has more than 5 minutes left, otherwise a new token for the remote's repository only.
// https://docs.github.com/en/rest/apps/apps#get-a-repository-installation-for-the-authenticated-app
// https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app
export async function installationToken(app: GitHubApp, remote: Pick<SyncRemote, 'owner' | 'repo'>, cached: InstallationToken | null, now = Date.now()): Promise<InstallationToken> {
  if (cached && cached.expiresAt - TOKEN_REFRESH_MARGIN_MS > now)
    return cached
  const jwt = await createAppJwt(app, now)
  const installation = await json<{ id: number }>(`/repos/${remote.owner}/${remote.repo}/installation`, jwt)
  const created = await json<{ token: string, expires_at: string }>(`/app/installations/${installation.id}/access_tokens`, jwt, {
    method: 'POST',
    body: {
      repositories: [remote.repo],
    },
  })
  return {
    token: created.token,
    expiresAt: Date.parse(created.expires_at),
  }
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
function diffTrees(base: TreeEntry[], head: TreeEntry[]): ChangedFile[] {
  const blobs = (entries: TreeEntry[]) => new Map(entries.filter(entry => entry.type === 'blob').map(entry => [entry.path, entry.sha]))
  const before = blobs(base)
  const after = blobs(head)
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

export class GitHubRepository {
  private readonly prefix: string

  constructor(private readonly token: string, remote: Pick<SyncRemote, 'owner' | 'repo'>) {
    this.prefix = `/repos/${remote.owner}/${remote.repo}`
  }

  // https://docs.github.com/en/rest/git/refs#get-a-reference
  async headCommit(branch: string): Promise<string> {
    const ref = await json<{ object: { sha: string } }>(`${this.prefix}/git/ref/heads/${branch}`, this.token)
    return ref.object.sha
  }

  // https://docs.github.com/en/rest/git/commits#get-a-commit-object
  async commit(sha: string): Promise<Commit> {
    const commit = await json<{ sha: string, tree: { sha: string }, parents: { sha: string }[] }>(`${this.prefix}/git/commits/${sha}`, this.token)
    return {
      sha: commit.sha,
      tree: commit.tree.sha,
      parents: commit.parents.map(parent => parent.sha),
    }
  }

  // Accepts a tree or a commit SHA. https://docs.github.com/en/rest/git/trees#get-a-tree
  async tree(sha: string): Promise<TreeEntry[]> {
    const tree = await json<{ truncated: boolean, tree: TreeEntry[] }>(`${this.prefix}/git/trees/${sha}?recursive=1`, this.token)
    if (tree.truncated)
      throw new Error(`GitHub tree ${sha} is larger than the recursive limit (100,000 entries or 7 MB)`)
    return tree.tree.map(({ path, mode, type, sha }) => ({ path, mode, type, sha }))
  }

  // https://docs.github.com/en/rest/commits/commits#compare-two-commits
  // Files appear only on the first page and stop at 300, so the commit list is cut to one entry and
  // a full or diverged comparison falls back to a diff of the two trees.
  async compare(base: string, head: string): Promise<Comparison> {
    const result = await json<{ status: 'ahead' | 'behind' | 'diverged' | 'identical', files?: Parameters<typeof changedFile>[0][] }>(
      `${this.prefix}/compare/${base}...${head}?per_page=1`,
      this.token,
    )
    const files = result.files ?? []
    if ((result.status === 'ahead' || result.status === 'identical') && files.length < COMPARE_FILE_LIMIT) {
      return {
        files: files.map(changedFile).filter(file => file !== null),
        via: 'compare',
      }
    }
    const [before, after] = await Promise.all([
      this.tree(base),
      this.tree(head),
    ])
    return {
      files: diffTrees(before, after),
      via: 'tree',
    }
  }

  // https://docs.github.com/en/rest/git/blobs#get-a-blob (raw media type)
  async blob(sha: string): Promise<Uint8Array> {
    const route = `${this.prefix}/git/blobs/${sha}`
    const response = await request(route, this.token, { accept: 'application/vnd.github.raw+json' })
    if (!response.ok)
      throw new GitHubError(response.status, route, await response.text())
    return new Uint8Array(await response.arrayBuffer())
  }

  // https://docs.github.com/en/rest/git/blobs#create-a-blob
  async createBlob(content: string): Promise<string> {
    const blob = await json<{ sha: string }>(`${this.prefix}/git/blobs`, this.token, {
      method: 'POST',
      body: { content, encoding: 'utf-8' },
    })
    return blob.sha
  }

  // `sha: null` deletes the path from the base tree. https://docs.github.com/en/rest/git/trees#create-a-tree
  async createTree(baseTree: string | null, changes: TreeChange[]): Promise<string> {
    const tree = await json<{ sha: string }>(`${this.prefix}/git/trees`, this.token, {
      method: 'POST',
      body: {
        ...(baseTree !== null && { base_tree: baseTree }),
        tree: changes.map(change => ({ mode: '100644', type: 'blob', ...change })),
      },
    })
    return tree.sha
  }

  // https://docs.github.com/en/rest/git/commits#create-a-commit
  async createCommit(input: { message: string, tree: string, parents: string[] }): Promise<string> {
    const commit = await json<{ sha: string }>(`${this.prefix}/git/commits`, this.token, { method: 'POST', body: input })
    return commit.sha
  }

  // Never forces. GitHub refuses a non-fast-forward update with 422. https://docs.github.com/en/rest/git/refs#update-a-reference
  async updateRef(branch: string, sha: string): Promise<RefUpdate> {
    const route = `${this.prefix}/git/refs/heads/${branch}`
    const response = await request(route, this.token, {
      method: 'PATCH',
      body: { sha, force: false },
    })
    if (response.ok)
      return { status: 'updated', sha }
    const body = await response.text()
    if (response.status === 422 && /fast[ -]forward/i.test(body))
      return { status: 'not_fast_forward' }
    throw new GitHubError(response.status, route, body)
  }
}

function hexBytes(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value))
    return null
  return Uint8Array.from(value.match(/../g)!, pair => Number.parseInt(pair, 16))
}

// HMAC-SHA256 of the raw body, compared in constant time by crypto.subtle.verify.
// https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
export async function verifyWebhookSignature(secret: string, body: BufferSource, header: string | null): Promise<boolean> {
  const signature = header?.startsWith('sha256=')
    ? hexBytes(header.slice('sha256='.length))
    : null
  if (!signature)
    return false
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
  return crypto.subtle.verify('HMAC', key, signature, body)
}

// Same value as `git hash-object`: SHA-1 of "blob <byte length>\0<content>".
export async function gitBlobSha(content: string | Uint8Array): Promise<string> {
  const bytes = typeof content === 'string'
    ? encoder.encode(content)
    : content
  const header = encoder.encode(`blob ${bytes.byteLength}\0`)
  const object = new Uint8Array(header.byteLength + bytes.byteLength)
  object.set(header)
  object.set(bytes, header.byteLength)
  return hex(await crypto.subtle.digest('SHA-1', object))
}
