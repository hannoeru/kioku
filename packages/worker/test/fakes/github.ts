// A fake of the GitHub REST API parts that the GitHub backup uses: App installations and tokens, and the Git Data API on one
// repository. Tests put its fetch in place of globalThis.fetch, so no request reaches GitHub.

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function hex(bytes: ArrayBuffer): string {
  return [
    ...new Uint8Array(bytes),
  ].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

async function sha1(text: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-1', encoder.encode(text)))
}

function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))
}

function pem(label: string, der: ArrayBuffer | Uint8Array): string {
  const base64 = btoa(String.fromCharCode(...new Uint8Array(der)))
  return `-----BEGIN ${label}-----\n${base64.match(/.{1,64}/g)!.join('\n')}\n-----END ${label}-----\n`
}

export interface AppKey {
  appId: string
  // What GitHub gives: PKCS#1 ("BEGIN RSA PRIVATE KEY").
  pkcs1: string
  pkcs8: string
  publicKey: CryptoKey
}

// RSA PKCS#8 from Web Crypto: a 26-byte header (SEQUENCE, version, rsaEncryption, OCTET STRING), then the PKCS#1 key.
export async function appKey(appId = '424242'): Promise<AppKey> {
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
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', pair.privateKey) as ArrayBuffer
  return {
    appId,
    pkcs1: pem('RSA PRIVATE KEY', new Uint8Array(pkcs8).slice(26)),
    pkcs8: pem('PRIVATE KEY', pkcs8),
    publicKey: pair.publicKey,
  }
}

interface Commit {
  tree: string
  parents: string[]
  message: string
}

// A tree object here is the flat list of its files (path -> blob SHA), so subtrees are derived on read.
type Files = Map<string, string>

export interface GitHubRequest {
  method: string
  path: string
  authorization: string
  body: string
}

export class FakeGitHub {
  readonly owner = 'owner'
  readonly repo = 'kioku-backup'
  installed = true
  canWrite = true
  readonly requests: GitHubRequest[] = []
  readonly tokens: string[] = []
  readonly blobs = new Map<string, string>()
  readonly trees = new Map<string, Files>()
  readonly commits = new Map<string, Commit>()
  readonly refs = new Map<string, string>()
  // Runs once, just before the next ref update, so a test can push a commit as another client would.
  beforeRefUpdate: (() => Promise<void>) | undefined

  private gate: Promise<void> | undefined

  constructor(private readonly key: AppKey) {}

  // Holds every answer until the returned function runs.
  pause(): () => void {
    let release!: () => void
    this.gate = new Promise(resolve => release = resolve)
    return () => {
      this.gate = undefined
      release()
    }
  }

  get fullName(): string {
    return `${this.owner}/${this.repo}`
  }

  async blob(content: string): Promise<string> {
    const bytes = encoder.encode(content)
    const sha = await sha1(`blob ${bytes.byteLength}\0${content}`)
    this.blobs.set(sha, content)
    return sha
  }

  private async tree(files: Files): Promise<string> {
    const sorted: Files = new Map([...files].sort(([a], [b]) => a.localeCompare(b)))
    const sha = await sha1(`tree ${JSON.stringify([...sorted])}`)
    this.trees.set(sha, sorted)
    return sha
  }

  // A commit made by someone else, as with git push.
  async push(branch: string, changes: Record<string, string | null>, message = 'Edit by hand'): Promise<string> {
    const head = this.refs.get(branch)
    const files: Files = new Map(head
      ? this.trees.get(this.commits.get(head)!.tree)
      : [])
    for (const [path, content] of Object.entries(changes)) {
      if (content === null)
        files.delete(path)
      else
        files.set(path, await this.blob(content))
    }
    const sha = await sha1(`commit ${Math.random()}`)
    this.commits.set(sha, {
      tree: await this.tree(files),
      parents: head
        ? [head]
        : [],
      message,
    })
    this.refs.set(branch, sha)
    return sha
  }

  // The files at the head of a branch, path -> text.
  files(branch = 'main'): Map<string, string> {
    const head = this.refs.get(branch)
    if (!head)
      return new Map()
    return new Map([
      ...this.trees.get(this.commits.get(head)!.tree)!,
    ].map(([path, sha]) => [
      path,
      this.blobs.get(sha)!,
    ]))
  }

  history(branch = 'main'): Commit[] {
    const list: Commit[] = []
    for (let sha = this.refs.get(branch); sha; sha = this.commits.get(sha)!.parents[0])
      list.push(this.commits.get(sha)!)
    return list
  }

  private async verifyJwt(authorization: string): Promise<boolean> {
    const [header, payload, signature] = authorization.replace(/^Bearer /, '').split('.')
    if (!header || !payload || !signature)
      return false
    const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', this.key.publicKey, fromBase64url(signature), encoder.encode(`${header}.${payload}`))
    const claims = JSON.parse(decoder.decode(fromBase64url(payload))) as { iss: string, exp: number }
    return valid && claims.iss === this.key.appId && claims.exp * 1000 > Date.now()
  }

  private treeListing(files: Files, recursive: boolean): Promise<{ path: string, type: string, sha: string, mode: string }[]> {
    const entries = new Map<string, Promise<{ path: string, type: string, sha: string, mode: string }>>()
    for (const [path, sha] of files) {
      const parts = path.split('/')
      for (let depth = 1; depth < parts.length; depth++) {
        const folder = parts.slice(0, depth).join('/')
        if ((recursive || depth === 1) && !entries.has(folder)) {
          const sub: Files = new Map([...files].filter(([file]) => file.startsWith(`${folder}/`)).map(([file, blob]) => [
            file.slice(folder.length + 1),
            blob,
          ]))
          entries.set(folder, this.tree(sub).then(tree => ({
            path: folder,
            type: 'tree',
            sha: tree,
            mode: '040000',
          })))
        }
      }
      if (recursive || parts.length === 1) {
        entries.set(path, Promise.resolve({
          path,
          type: 'blob',
          sha,
          mode: '100644',
        }))
      }
    }
    return Promise.all(entries.values())
  }

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.origin !== 'https://api.github.com')
      throw new Error(`Unexpected outbound fetch to ${url.href}`)
    const body = await request.text()
    const authorization = request.headers.get('Authorization') ?? ''
    this.requests.push({
      method: request.method,
      path: url.pathname + url.search,
      authorization,
      body,
    })
    await this.gate
    return this.route(request.method, url, authorization, body)
  }

  private async route(method: string, url: URL, authorization: string, text: string): Promise<Response> {
    const path = url.pathname
    const body = text
      ? JSON.parse(text) as Record<string, any>
      : {}
    const notFound = () => Response.json({ message: 'Not Found' }, { status: 404 })
    const repoPath = `/repos/${this.fullName}`

    if (method === 'GET' && path === `${repoPath}/installation`) {
      if (!await this.verifyJwt(authorization))
        return Response.json({ message: 'A JSON web token could not be decoded' }, { status: 401 })
      return this.installed
        ? Response.json({ id: 7 })
        : notFound()
    }
    if (method === 'POST' && path === '/app/installations/7/access_tokens') {
      if (!await this.verifyJwt(authorization))
        return Response.json({ message: 'A JSON web token could not be decoded' }, { status: 401 })
      if (!this.canWrite)
        return Response.json({ message: 'The permissions requested are not granted to this installation.' }, { status: 422 })
      const token = `ghs_${crypto.randomUUID().replaceAll('-', '')}`
      this.tokens.push(token)
      return Response.json({
        token,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      }, { status: 201 })
    }
    if (!path.startsWith(`${repoPath}/`))
      return notFound()
    if (!this.tokens.includes(authorization.replace(/^Bearer /, '')))
      return Response.json({ message: 'Bad credentials' }, { status: 401 })
    const rest = path.slice(repoPath.length + 1)

    let match = /^git\/ref\/heads\/(.+)$/.exec(rest)
    if (method === 'GET' && match) {
      if (this.refs.size === 0)
        return Response.json({ message: 'Git Repository is empty.' }, { status: 409 })
      const sha = this.refs.get(decodeURIComponent(match[1]!))
      return sha
        ? Response.json({
            ref: `refs/heads/${match[1]}`,
            object: { sha, type: 'commit' },
          })
        : notFound()
    }
    match = /^git\/commits\/([0-9a-f]+)$/.exec(rest)
    if (method === 'GET' && match) {
      const commit = this.commits.get(match[1]!)
      return commit
        ? Response.json({
            sha: match[1],
            tree: { sha: commit.tree },
            parents: commit.parents.map(sha => ({ sha })),
          })
        : notFound()
    }
    match = /^git\/trees\/([0-9a-f]+)$/.exec(rest)
    if (method === 'GET' && match) {
      const files = this.trees.get(match[1]!)
      if (!files)
        return notFound()
      return Response.json({ sha: match[1], truncated: false, tree: await this.treeListing(files, url.searchParams.get('recursive') === '1') })
    }
    if (method === 'POST' && rest === 'git/trees') {
      const base = this.trees.get(body.base_tree)
      if (!base)
        return Response.json({ message: 'base_tree is not a valid tree' }, { status: 422 })
      const files: Files = new Map(base)
      for (const entry of body.tree as { path: string, content?: string, sha?: string | null }[]) {
        if (entry.sha === null) {
          if (!files.delete(entry.path))
            return Response.json({ message: `tree.path ${entry.path} does not exist` }, { status: 422 })
        }
        else {
          files.set(entry.path, await this.blob(entry.content!))
        }
      }
      return Response.json({ sha: await this.tree(files) }, { status: 201 })
    }
    if (method === 'POST' && rest === 'git/commits') {
      const sha = await sha1(`commit ${body.tree} ${body.parents.join(',')} ${body.message} ${Math.random()}`)
      this.commits.set(sha, { tree: body.tree, parents: body.parents, message: body.message })
      return Response.json({ sha, html_url: `https://github.com/${this.fullName}/commit/${sha}` }, { status: 201 })
    }
    match = /^git\/refs\/heads\/(.+)$/.exec(rest)
    if (method === 'PATCH' && match) {
      const branch = decodeURIComponent(match[1]!)
      const hook = this.beforeRefUpdate
      this.beforeRefUpdate = undefined
      await hook?.()
      const head = this.refs.get(branch)
      if (!head)
        return Response.json({ message: 'Reference does not exist' }, { status: 422 })
      if (!body.force && this.commits.get(body.sha)?.parents[0] !== head)
        return Response.json({ message: 'Update is not a fast forward' }, { status: 422 })
      this.refs.set(branch, body.sha)
      return Response.json({
        ref: `refs/heads/${branch}`,
        object: { sha: body.sha },
      })
    }
    match = /^contents\/(.+)$/.exec(rest)
    if (method === 'PUT' && match) {
      if (this.refs.size > 0)
        return Response.json({ message: 'this fake makes the first commit of an empty repository only' }, { status: 422 })
      const sha = await this.push(body.branch, {
        [match[1]!]: decoder.decode(fromBase64url(body.content)),
      }, body.message)
      return Response.json({
        commit: { sha, html_url: `https://github.com/${this.fullName}/commit/${sha}` },
      }, { status: 201 })
    }
    return Response.json({ message: `the fake GitHub has no ${method} ${path}` }, { status: 501 })
  }
}
