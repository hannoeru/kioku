const API = 'https://api.github.com'
const API_VERSION = '2026-03-10'

const encoder = new TextEncoder()

export class GitHubError extends Error {
  constructor(readonly status: number, readonly route: string, body: string) {
    super(`GitHub ${route} answered ${status}: ${githubMessage(body)}`)
    this.name = 'GitHubError'
  }
}

function githubMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { message?: unknown }
    if (typeof parsed.message === 'string')
      return parsed.message.slice(0, 200)
  }
  catch {}
  return body.slice(0, 200)
}

export interface GitHubApp {
  appId: string
  privateKey: string
}

// The optional secrets GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY. Without both, backup to GitHub is not set up.
export function githubApp(env: Env): GitHubApp | null {
  const appId = env.GITHUB_APP_ID?.trim()
  const privateKey = env.GITHUB_APP_PRIVATE_KEY?.trim()
  return appId && privateKey
    ? { appId, privateKey }
    : null
}

export interface Repository {
  owner: string
  name: string
}

export function parseRepository(full: string): Repository {
  const [owner, name] = full.split('/') as [string, string]
  return { owner, name }
}

function base64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes)
    binary += String.fromCharCode(byte)
  return btoa(binary)
}

function base64url(bytes: Uint8Array): string {
  return base64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function hex(bytes: ArrayBuffer): string {
  return [
    ...new Uint8Array(bytes),
  ].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function derLength(length: number): number[] {
  if (length < 0x80)
    return [length]
  const bytes: number[] = []
  for (let rest = length; rest > 0; rest >>= 8)
    bytes.unshift(rest & 0xFF)
  return [0x80 | bytes.length, ...bytes]
}

// SEQUENCE { INTEGER 0, SEQUENCE { OID rsaEncryption, NULL }, OCTET STRING <PKCS#1 key> } (RFC 5208).
function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array<ArrayBuffer> {
  const version = [0x02, 0x01, 0x00]
  const algorithm = [
    0x30,
    0x0D,
    0x06,
    0x09,
    0x2A,
    0x86,
    0x48,
    0x86,
    0xF7,
    0x0D,
    0x01,
    0x01,
    0x01,
    0x05,
    0x00,
  ]
  const octets = [
    0x04,
    ...derLength(pkcs1.length),
  ]
  const content = version.length + algorithm.length + octets.length + pkcs1.length
  const head = [
    0x30,
    ...derLength(content),
    ...version,
    ...algorithm,
    ...octets,
  ]
  const der = new Uint8Array(head.length + pkcs1.length)
  der.set(head)
  der.set(pkcs1, head.length)
  return der
}

// GitHub gives the App private key as PKCS#1 ("BEGIN RSA PRIVATE KEY"). Web Crypto imports PKCS#8 only, so a PKCS#1 key is
// wrapped here, and the owner can store the downloaded .pem file as it is.
function pkcs8Der(pem: string): Uint8Array<ArrayBuffer> {
  const match = /-----BEGIN (RSA )?PRIVATE KEY-----([\s\S]+?)-----END (?:RSA )?PRIVATE KEY-----/.exec(pem)
  if (!match)
    throw new Error('GITHUB_APP_PRIVATE_KEY is not a PEM private key. Store the .pem file that GitHub gives you.')
  const der = Uint8Array.from(atob(match[2]!.replace(/\\n|\s/g, '')), char => char.charCodeAt(0))
  return match[1]
    ? pkcs1ToPkcs8(der)
    : der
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

interface RequestInit {
  method?: string
  body?: unknown
}

async function request(route: string, credential: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${API}${route}`, {
    method: init.method ?? 'GET',
    headers: {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${credential}`,
      'User-Agent': 'kioku-backup',
      'X-GitHub-Api-Version': API_VERSION,
      ...(init.body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: init.body === undefined
      ? undefined
      : JSON.stringify(init.body),
  })
}

async function json<T>(route: string, credential: string, init?: RequestInit): Promise<T> {
  const response = await request(route, credential, init)
  if (!response.ok)
    throw new GitHubError(response.status, route, await response.text())
  return response.json<T>()
}

function repoRoute(repo: Repository): string {
  return `/repos/${repo.owner}/${repo.name}`
}

function refRoute(repo: Repository, branch: string): string {
  return `${repoRoute(repo)}/git/refs/heads/${branch.split('/').map(encodeURIComponent).join('/')}`
}

// A token for the one repository, with Contents write only. It lasts one hour, longer than a backup run.
// https://docs.github.com/en/rest/apps/apps#get-a-repository-installation-for-the-authenticated-app
// https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app
export async function installationToken(app: GitHubApp, repo: Repository): Promise<string> {
  const jwt = await createAppJwt(app)
  const route = `${repoRoute(repo)}/installation`
  const response = await request(route, jwt)
  if (response.status === 404)
    throw new Error(`The GitHub App is not installed on ${repo.owner}/${repo.name}. Install it on that repository (GitHub, the App settings, Install App).`)
  if (!response.ok)
    throw new GitHubError(response.status, route, await response.text())
  const installation = await response.json<{ id: number }>()
  const tokenRoute = `/app/installations/${installation.id}/access_tokens`
  const created = await request(tokenRoute, jwt, {
    method: 'POST',
    body: {
      repositories: [repo.name],
      permissions: { contents: 'write' },
    },
  })
  if (created.status === 422 || created.status === 403)
    throw new Error(`The GitHub App cannot write to ${repo.owner}/${repo.name}. Give it the Repository permission Contents: Read and write, and accept the new permission on the installation.`)
  if (!created.ok)
    throw new GitHubError(created.status, tokenRoute, await created.text())
  return (await created.json<{ token: string }>()).token
}

export type BranchHead
  = | { status: 'found', sha: string }
    | { status: 'empty' }
    | { status: 'missing' }

// The Git Data API answers 409 for an empty repository, and 404 for a branch that does not exist.
// https://docs.github.com/en/rest/guides/using-the-rest-api-to-interact-with-your-git-database
// https://docs.github.com/en/rest/git/refs#get-a-reference
export async function branchHead(token: string, repo: Repository, branch: string): Promise<BranchHead> {
  const route = refRoute(repo, branch).replace('/git/refs/', '/git/ref/')
  const response = await request(route, token)
  if (response.status === 409)
    return { status: 'empty' }
  if (response.status === 404)
    return { status: 'missing' }
  if (!response.ok)
    throw new GitHubError(response.status, route, await response.text())
  return { status: 'found', sha: (await response.json<{ object: { sha: string } }>()).object.sha }
}

export async function commitTree(token: string, repo: Repository, commit: string): Promise<string> {
  return (await json<{ tree: { sha: string } }>(`${repoRoute(repo)}/git/commits/${commit}`, token)).tree.sha
}

export interface TreeEntry {
  path: string
  type: 'blob' | 'tree' | 'commit'
  sha: string
}

// https://docs.github.com/en/rest/git/trees#get-a-tree
export async function readTree(token: string, repo: Repository, sha: string, recursive: boolean): Promise<TreeEntry[]> {
  const tree = await json<{ truncated: boolean, tree: TreeEntry[] }>(
    `${repoRoute(repo)}/git/trees/${sha}${recursive
      ? '?recursive=1'
      : ''}`,
    token,
  )
  if (tree.truncated)
    throw new Error(`The GitHub tree ${sha} is larger than GitHub lists at once (100,000 entries or 7 MB).`)
  return tree.tree
}

// A file to set from text, or to delete (`sha: null`).
export type TreeChange
  = | { path: string, content: string }
    | { path: string, sha: null }

// https://docs.github.com/en/rest/git/trees#create-a-tree
export async function createTree(token: string, repo: Repository, base: string, changes: TreeChange[]): Promise<string> {
  const tree = await json<{ sha: string }>(`${repoRoute(repo)}/git/trees`, token, {
    method: 'POST',
    body: {
      base_tree: base,
      tree: changes.map(change => ({ mode: '100644', type: 'blob', ...change })),
    },
  })
  return tree.sha
}

export interface Commit {
  sha: string
  html_url: string
}

// With no author, GitHub writes the App's bot as author and committer.
// https://docs.github.com/en/rest/git/commits#create-a-commit
export async function createCommit(token: string, repo: Repository, input: { message: string, tree: string, parent: string }): Promise<Commit> {
  const commit = await json<Commit>(`${repoRoute(repo)}/git/commits`, token, {
    method: 'POST',
    body: {
      message: input.message,
      tree: input.tree,
      parents: [input.parent],
    },
  })
  return { sha: commit.sha, html_url: commit.html_url }
}

// The first commit of an empty repository, which the Git Data API cannot make. It also makes the branch.
// https://docs.github.com/en/rest/repos/contents#create-or-update-file-contents
export async function createFirstFile(token: string, repo: Repository, input: { branch: string, path: string, content: string, message: string }): Promise<Commit> {
  const created = await json<{ commit: Commit }>(`${repoRoute(repo)}/contents/${input.path}`, token, {
    method: 'PUT',
    body: {
      message: input.message,
      content: base64(encoder.encode(input.content)),
      branch: input.branch,
    },
  })
  return { sha: created.commit.sha, html_url: created.commit.html_url }
}

// Never forced: GitHub refuses a commit that is not a descendant of the branch head with 422.
// https://docs.github.com/en/rest/git/refs#update-a-reference
export async function updateRef(token: string, repo: Repository, branch: string, sha: string): Promise<'updated' | 'not_fast_forward'> {
  const route = refRoute(repo, branch)
  const response = await request(route, token, {
    method: 'PATCH',
    body: { sha, force: false },
  })
  if (response.ok)
    return 'updated'
  const body = await response.text()
  if (response.status === 422 && /fast[ -]forward/i.test(body))
    return 'not_fast_forward'
  throw new GitHubError(response.status, route, body)
}

// Same value as `git hash-object`: SHA-1 of "blob <byte length>\0<content>".
export async function gitBlobSha(content: Uint8Array): Promise<string> {
  const header = encoder.encode(`blob ${content.byteLength}\0`)
  const object = new Uint8Array(header.byteLength + content.byteLength)
  object.set(header)
  object.set(content, header.byteLength)
  return hex(await crypto.subtle.digest('SHA-1', object))
}
