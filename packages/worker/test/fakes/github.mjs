import { WorkerEntrypoint } from 'cloudflare:workers'

// Fake GitHub REST API for tests. The test Worker's outbound fetch comes here (vitest.config.ts outboundService).
// Objects are real Git objects, so blob, tree and commit SHAs match `git hash-object` and GitHub.

const encoder = new TextEncoder()
const COMPARE_FILE_LIMIT = 300
const TOKEN_TTL_MS = 60 * 60_000
const FAKE_APP_SLUG = 'kioku-sync-test'

const repos = new Map()
const tokens = new Map()
let state = freshState()

function freshState() {
  return {
    tokensIssued: 0,
    requests: [],
    nextInstallation: 1,
    now: null,
  }
}

function now() {
  return state.now ?? Date.now()
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

function hex(bytes) {
  return [
    ...new Uint8Array(bytes),
  ].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function base64(bytes) {
  let binary = ''
  for (const byte of bytes)
    binary += String.fromCharCode(byte)
  return btoa(binary)
}

function unbase64(text) {
  return Uint8Array.from(atob(text.replace(/\s+/g, '')), char => char.charCodeAt(0))
}

async function writeObject(repo, type, content, data) {
  const sha = hex(await crypto.subtle.digest('SHA-1', concat(encoder.encode(`${type} ${content.byteLength}\0`), content)))
  repo.objects.set(sha, { type, ...data })
  return sha
}

function writeBlob(repo, bytes) {
  return writeObject(repo, 'blob', bytes, { bytes })
}

// entries: [{ name, mode, type, sha }]; Git sorts tree entries by name, with "/" after directory names.
async function writeTree(repo, entries) {
  const key = entry => entry.type === 'tree'
    ? `${entry.name}/`
    : entry.name
  const sorted = [...entries].sort((a, b) => key(a) < key(b)
    ? -1
    : key(a) > key(b)
      ? 1
      : 0)
  const content = concat(...sorted.flatMap(entry => [
    encoder.encode(`${entry.type === 'tree'
      ? '40000'
      : entry.mode} ${entry.name}\0`),
    Uint8Array.from(entry.sha.match(/../g), pair => Number.parseInt(pair, 16)),
  ]))
  return writeObject(repo, 'tree', content, { entries: sorted })
}

async function writeCommit(repo, { tree, parents, message }) {
  const when = `${Math.floor(now() / 1000)} +0000`
  const author = `Fake User <user@example.com> ${when}`
  const text = [
    `tree ${tree}`,
    ...parents.map(parent => `parent ${parent}`),
    `author ${author}`,
    `committer ${author}`,
    '',
    message,
  ].join('\n')
  return writeObject(repo, 'commit', encoder.encode(text), { tree, parents, message })
}

function object(repo, sha, type) {
  const found = repo.objects.get(sha)
  return found?.type === type
    ? found
    : null
}

// A commit SHA resolves to its tree, like GitHub's tree endpoint.
function treeOf(repo, sha) {
  const commit = object(repo, sha, 'commit')
  return commit
    ? commit.tree
    : object(repo, sha, 'tree')
      ? sha
      : null
}

// Flat map of every blob path in a tree: path -> { mode, sha }
function flatten(repo, treeSha, prefix = '', out = new Map()) {
  for (const entry of object(repo, treeSha, 'tree').entries) {
    const path = `${prefix}${entry.name}`
    if (entry.type === 'tree')
      flatten(repo, entry.sha, `${path}/`, out)
    else
      out.set(path, { mode: entry.mode, sha: entry.sha })
  }
  return out
}

function listTree(repo, treeSha, prefix = '', out = []) {
  for (const entry of object(repo, treeSha, 'tree').entries) {
    const path = `${prefix}${entry.name}`
    out.push({
      path,
      mode: entry.type === 'tree'
        ? '040000'
        : entry.mode,
      type: entry.type,
      sha: entry.sha,
    })
    if (entry.type === 'tree')
      listTree(repo, entry.sha, `${path}/`, out)
  }
  return out
}

async function buildTree(repo, files) {
  const root = new Map()
  for (const [path, file] of files) {
    const parts = path.split('/')
    let node = root
    for (const dir of parts.slice(0, -1)) {
      if (!node.has(dir))
        node.set(dir, new Map())
      node = node.get(dir)
    }
    node.set(parts.at(-1), file)
  }
  const write = async (node) => {
    const entries = []
    for (const [name, child] of node) {
      entries.push(child instanceof Map
        ? {
            name,
            mode: '040000',
            type: 'tree',
            sha: await write(child),
          }
        : {
            name,
            mode: child.mode,
            type: 'blob',
            sha: child.sha,
          })
    }
    return writeTree(repo, entries)
  }
  return write(root)
}

function ancestors(repo, sha) {
  const seen = new Set()
  const queue = [sha]
  while (queue.length > 0) {
    const next = queue.shift()
    if (seen.has(next))
      continue
    seen.add(next)
    queue.push(...object(repo, next, 'commit').parents)
  }
  return seen
}

function mergeBase(repo, base, head) {
  const fromBase = ancestors(repo, base)
  const queue = [head]
  const seen = new Set()
  while (queue.length > 0) {
    const next = queue.shift()
    if (fromBase.has(next))
      return next
    if (seen.has(next))
      continue
    seen.add(next)
    queue.push(...object(repo, next, 'commit').parents)
  }
  return null
}

function diffEntries(before, after) {
  const files = []
  const removed = new Map()
  for (const [path, file] of before) {
    if (!after.has(path))
      removed.set(file.sha, path)
  }
  for (const [path, file] of after) {
    const previous = before.get(path)
    if (previous?.sha === file.sha)
      continue
    if (previous) {
      files.push({ filename: path, status: 'modified', sha: file.sha })
    }
    else if (removed.has(file.sha)) {
      files.push({
        filename: path,
        status: 'renamed',
        previous_filename: removed.get(file.sha),
        sha: file.sha,
      })
      removed.delete(file.sha)
    }
    else {
      files.push({ filename: path, status: 'added', sha: file.sha })
    }
  }
  for (const [sha, path] of removed)
    files.push({ filename: path, status: 'removed', sha })
  return files
}

function reply(body, status = 200) {
  return Response.json(body, { status })
}

function fail(status, message) {
  return reply({ message }, status)
}

function bearer(request) {
  return request.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1] ?? null
}

function isJwt(credential) {
  const parts = credential?.split('.') ?? []
  if (parts.length !== 3)
    return false
  try {
    return typeof JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))).iss === 'string'
  }
  catch {
    return false
  }
}

function repoFor(token, key) {
  const grant = tokens.get(token)
  const repo = repos.get(key)
  return grant && grant.expiresAt > now() && grant.repos.includes(key) && repo?.installation
    ? repo
    : null
}

const SHA = '([0-9a-f]{40})'

// Each route: method, path pattern, and who may call it ('app' = App JWT, 'repo' = installation token for the repository).
const routes = [
  {
    method: 'GET',
    path: /^\/app$/,
    auth: 'app',
    handle: () => reply({ id: 1, slug: FAKE_APP_SLUG, name: 'Kioku sync (test)' }),
  },
  {
    method: 'PUT',
    path: /^\/repos\/[^/]+\/[^/]+\/contents\/(.+)$/,
    auth: 'repo',
    handle: async ({ request, repo, match }) => {
      const { message, content, branch = repo.defaultBranch, sha: replaced } = await request.json()
      const path = match[1].split('/').map(decodeURIComponent).join('/')
      const base = repo.refs.get(branch)
      if (!base && repo.refs.size > 0)
        return fail(404, `Branch ${branch} not found`)
      const files = base
        ? flatten(repo, object(repo, base, 'commit').tree)
        : new Map()
      if (files.has(path) && files.get(path).sha !== replaced)
        return fail(422, '"sha" wasn\'t supplied.')
      const blob = await writeBlob(repo, unbase64(content))
      files.set(path, { mode: '100644', sha: blob })
      const tree = await buildTree(repo, files)
      const commit = await writeCommit(repo, {
        tree,
        parents: base
          ? [base]
          : [],
        message,
      })
      repo.refs.set(branch, commit)
      return reply({
        content: { path, sha: blob },
        commit: {
          sha: commit,
          tree: { sha: tree },
        },
      }, base ? 200 : 201)
    },
  },
  {
    method: 'POST',
    path: /^\/repos\/[^/]+\/[^/]+\/git\/refs$/,
    auth: 'repo',
    handle: async ({ request, repo }) => {
      const { ref, sha } = await request.json()
      const branch = ref.match(/^refs\/heads\/(.+)$/)?.[1]
      if (!branch)
        return fail(422, 'Reference name must start with refs/heads/')
      if (repo.refs.has(branch))
        return fail(422, 'Reference already exists')
      if (!object(repo, sha, 'commit'))
        return fail(422, 'Object does not exist')
      repo.refs.set(branch, sha)
      return reply({
        ref,
        object: { type: 'commit', sha },
      }, 201)
    },
  },
  {
    method: 'GET',
    path: /^\/repos\/([^/]+)\/([^/]+)\/installation$/,
    auth: 'app',
    handle: ({ match }) => {
      const repo = repos.get(`${match[1]}/${match[2]}`)
      return repo?.installation
        ? reply({ id: repo.installation })
        : fail(404, 'Not Found')
    },
  },
  {
    method: 'POST',
    path: /^\/app\/installations\/(\d+)\/access_tokens$/,
    auth: 'app',
    handle: async ({ request, match }) => {
      const installation = Number(match[1])
      const owned = [...repos].filter(([, repo]) => repo.installation === installation).map(([key]) => key)
      if (owned.length === 0)
        return fail(404, 'Not Found')
      const { repositories } = await request.json().catch(() => ({}))
      const granted = repositories
        ? owned.filter(key => repositories.includes(key.split('/')[1]))
        : owned
      const token = `ghs_fake${++state.tokensIssued}`
      const expiresAt = now() + TOKEN_TTL_MS
      tokens.set(token, { repos: granted, expiresAt })
      return reply({
        token,
        expires_at: new Date(expiresAt).toISOString(),
        repository_selection: 'selected',
      }, 201)
    },
  },
  {
    method: 'GET',
    path: /^\/repos\/([^/]+)\/([^/]+)$/,
    auth: 'repo',
    handle: ({ match, repo }) => reply({ full_name: `${match[1]}/${match[2]}`, default_branch: repo.defaultBranch }),
  },
  {
    method: 'GET',
    path: /^\/repos\/[^/]+\/[^/]+\/git\/ref\/heads\/(.+)$/,
    auth: 'repo',
    handle: ({ repo, match }) => {
      const sha = repo.refs.get(match[1])
      return sha
        ? reply({
            ref: `refs/heads/${match[1]}`,
            object: { type: 'commit', sha },
          })
        : fail(404, 'Not Found')
    },
  },
  {
    method: 'PATCH',
    path: /^\/repos\/[^/]+\/[^/]+\/git\/refs\/heads\/(.+)$/,
    auth: 'repo',
    handle: async ({ request, repo, match }) => {
      const { sha, force } = await request.json()
      const current = repo.refs.get(match[1])
      if (!current)
        return fail(422, 'Reference does not exist')
      if (!object(repo, sha, 'commit'))
        return fail(422, 'Object does not exist')
      if (!force && !ancestors(repo, sha).has(current))
        return fail(422, 'Update is not a fast forward')
      repo.refs.set(match[1], sha)
      return reply({
        ref: `refs/heads/${match[1]}`,
        object: { type: 'commit', sha },
      })
    },
  },
  {
    method: 'GET',
    path: new RegExp(`^/repos/[^/]+/[^/]+/git/commits/${SHA}$`),
    auth: 'repo',
    handle: ({ repo, match }) => {
      const commit = object(repo, match[1], 'commit')
      return commit
        ? reply({
            sha: match[1],
            tree: { sha: commit.tree },
            parents: commit.parents.map(sha => ({ sha })),
            message: commit.message,
          })
        : fail(404, 'Not Found')
    },
  },
  {
    method: 'POST',
    path: /^\/repos\/[^/]+\/[^/]+\/git\/commits$/,
    auth: 'repo',
    handle: async ({ request, repo }) => {
      const { message, tree, parents = [] } = await request.json()
      if (!object(repo, tree, 'tree') || parents.some(parent => !object(repo, parent, 'commit')))
        return fail(422, 'Tree or parent SHA does not exist')
      const sha = await writeCommit(repo, { tree, parents, message })
      return reply({
        sha,
        tree: { sha: tree },
        parents: parents.map(sha => ({ sha })),
        message,
      }, 201)
    },
  },
  {
    method: 'GET',
    path: new RegExp(`^/repos/[^/]+/[^/]+/git/trees/${SHA}$`),
    auth: 'repo',
    handle: ({ repo, match, url }) => {
      const tree = treeOf(repo, match[1])
      if (!tree)
        return fail(404, 'Not Found')
      const entries = listTree(repo, tree)
      return reply({
        sha: tree,
        tree: url.searchParams.has('recursive')
          ? entries
          : entries.filter(entry => !entry.path.includes('/')),
        truncated: false,
      })
    },
  },
  {
    method: 'POST',
    path: /^\/repos\/[^/]+\/[^/]+\/git\/trees$/,
    auth: 'repo',
    handle: async ({ request, repo }) => {
      const body = await request.json()
      const files = body.base_tree
        ? flatten(repo, treeOf(repo, body.base_tree))
        : new Map()
      for (const entry of body.tree) {
        if ('content' in entry) {
          files.set(entry.path, { mode: entry.mode, sha: await writeBlob(repo, encoder.encode(entry.content)) })
        }
        else if (entry.sha === null) {
          if (!files.delete(entry.path))
            return fail(422, `GitRPC::BadObjectState: ${entry.path} does not exist`)
        }
        else {
          if (!object(repo, entry.sha, 'blob'))
            return fail(422, `Blob ${entry.sha} does not exist`)
          files.set(entry.path, { mode: entry.mode, sha: entry.sha })
        }
      }
      const sha = await buildTree(repo, files)
      return reply({
        sha,
        tree: listTree(repo, sha),
        truncated: false,
      }, 201)
    },
  },
  {
    method: 'GET',
    path: new RegExp(`^/repos/[^/]+/[^/]+/git/blobs/${SHA}$`),
    auth: 'repo',
    handle: ({ request, repo, match }) => {
      const blob = object(repo, match[1], 'blob')
      if (!blob)
        return fail(404, 'Not Found')
      if (request.headers.get('Accept') === 'application/vnd.github.raw+json')
        return new Response(blob.bytes)
      return reply({
        sha: match[1],
        size: blob.bytes.byteLength,
        encoding: 'base64',
        content: base64(blob.bytes),
      })
    },
  },
  {
    method: 'POST',
    path: /^\/repos\/[^/]+\/[^/]+\/git\/blobs$/,
    auth: 'repo',
    handle: async ({ request, repo }) => {
      const { content, encoding = 'utf-8' } = await request.json()
      const bytes = encoding === 'base64'
        ? unbase64(content)
        : encoder.encode(content)
      return reply({ sha: await writeBlob(repo, bytes) }, 201)
    },
  },
  {
    method: 'GET',
    path: new RegExp(`^/repos/[^/]+/[^/]+/compare/${SHA}\\.\\.\\.${SHA}$`),
    auth: 'repo',
    handle: ({ repo, match, url }) => compare(repo, match[1], match[2], url.searchParams),
  },
]

// Three-dot compare: commits and files from the merge base to head. Files only on page 1, at most 300.
function compare(repo, base, head, params) {
  if (!object(repo, base, 'commit') || !object(repo, head, 'commit'))
    return fail(404, 'Not Found')
  const common = mergeBase(repo, base, head)
  const shared = ancestors(repo, common)
  const ahead = [
    ...ancestors(repo, head),
  ].filter(sha => !shared.has(sha))
  const behind = [
    ...ancestors(repo, base),
  ].filter(sha => !shared.has(sha))
  const status = behind.length === 0
    ? ahead.length === 0
      ? 'identical'
      : 'ahead'
    : ahead.length === 0
      ? 'behind'
      : 'diverged'
  const perPage = Number(params.get('per_page') ?? 250)
  const page = Number(params.get('page') ?? 1)
  const files = diffEntries(flatten(repo, treeOf(repo, common)), flatten(repo, treeOf(repo, head))).slice(0, COMPARE_FILE_LIMIT)
  return reply({
    status,
    ahead_by: ahead.length,
    behind_by: behind.length,
    total_commits: ahead.length,
    merge_base_commit: { sha: common },
    commits: ahead.reverse().slice((page - 1) * perPage, page * perPage).map(sha => ({ sha })),
    ...(page === 1 && { files }),
  })
}

async function handle(request) {
  const url = new URL(request.url)
  if (url.origin !== 'https://api.github.com')
    return fail(502, `fake GitHub refuses outbound fetch to ${url.origin}`)
  state.requests.push(`${request.method} ${url.pathname}${url.search}`)
  const route = routes.find(route => route.method === request.method && route.path.test(url.pathname))
  if (!route)
    return fail(404, `fake GitHub has no route ${request.method} ${url.pathname}`)
  const match = url.pathname.match(route.path)
  const credential = bearer(request)
  if (route.auth === 'app') {
    return isJwt(credential)
      ? route.handle({ request, url, match })
      : fail(401, 'A JSON web token could not be decoded')
  }
  const [, owner, name] = url.pathname.split('/').slice(1)
  const repo = repoFor(credential, `${owner}/${name}`)
  if (!repo) {
    return tokens.has(credential)
      ? fail(404, 'Not Found')
      : fail(401, 'Bad credentials')
  }
  if (repo.refs.size === 0 && /^\/repos\/[^/]+\/[^/]+\/(?:git|compare)\//.test(url.pathname))
    return fail(409, 'Git Repository is empty.')
  return route.handle({ request, url, match, repo })
}

function repository(owner, name) {
  const repo = repos.get(`${owner}/${name}`)
  if (!repo)
    throw new Error(`fake GitHub has no repository ${owner}/${name}`)
  return repo
}

export default {
  fetch: handle,
}

export class FakeGitHub extends WorkerEntrypoint {
  async reset() {
    repos.clear()
    tokens.clear()
    state = freshState()
  }

  // Pins the fake's clock (ms) for token expiry; null returns to the real clock.
  async setNow(ms) {
    state.now = ms
  }

  async stats() {
    return {
      tokensIssued: state.tokensIssued,
      requests: [...state.requests],
    }
  }

  // Makes a repository where the sync App is installed, with one commit of `files` on `branch`, and returns its SHA.
  // `empty: true` makes a repository with no commit and no branch (as GitHub makes it without a README), and returns null.
  async createRepository(owner, name, { branch = 'main', files = {}, empty = false } = {}) {
    const repo = {
      objects: new Map(),
      refs: new Map(),
      defaultBranch: branch,
      installation: state.nextInstallation++,
    }
    repos.set(`${owner}/${name}`, repo)
    if (empty)
      return null
    const entries = new Map()
    for (const [path, content] of Object.entries(files))
      entries.set(path, { mode: '100644', sha: await writeBlob(repo, encoder.encode(content)) })
    const sha = await writeCommit(repo, { tree: await buildTree(repo, entries), parents: [], message: 'Initial commit' })
    repo.refs.set(branch, sha)
    return sha
  }

  // A user push: one commit on top of `parent` (default: the branch head) that sets each path to its
  // content or removes it (null), then moves the branch there, as a force push would when `parent` is older.
  async push(owner, name, { branch = 'main', files = {}, message = 'Edit from Obsidian', parent } = {}) {
    const repo = repository(owner, name)
    const base = parent ?? repo.refs.get(branch)
    const entries = base
      ? flatten(repo, object(repo, base, 'commit').tree)
      : new Map()
    for (const [path, content] of Object.entries(files)) {
      if (content === null) {
        entries.delete(path)
      }
      else {
        entries.set(path, { mode: '100644', sha: await writeBlob(repo, typeof content === 'string'
          ? encoder.encode(content)
          : content) })
      }
    }
    const sha = await writeCommit(repo, {
      tree: await buildTree(repo, entries),
      parents: base
        ? [base]
        : [],
      message,
    })
    repo.refs.set(branch, sha)
    return sha
  }

  // Removes the sync App from the repository (its tokens stop reaching it, and no new token can be made for it), or installs it again.
  async setInstalled(owner, name, installed) {
    repository(owner, name).installation = installed
      ? state.nextInstallation++
      : null
  }

  async head(owner, name, branch = 'main') {
    return repository(owner, name).refs.get(branch) ?? null
  }

  // path -> UTF-8 content of every file at `ref` (a commit SHA or a branch name)
  async files(owner, name, ref = 'main') {
    const repo = repository(owner, name)
    const commit = repo.refs.get(ref) ?? ref
    if (!object(repo, commit, 'commit'))
      return {}
    const decoder = new TextDecoder()
    return Object.fromEntries([
      ...flatten(repo, object(repo, commit, 'commit').tree),
    ]
      .map(([path, file]) => [
        path,
        decoder.decode(object(repo, file.sha, 'blob').bytes),
      ]))
  }
}
