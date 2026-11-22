#!/usr/bin/env node
import { Buffer } from 'node:buffer'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const worker = join(repo, 'packages/worker')
const cf = join(worker, 'node_modules/.bin/cf')
const runsDir = join(repo, '.verify-runs')
const verifyGithubId = 1

const usage = `usage:
  kioku-verify up                         start an isolated instance, print its run id
  kioku-verify doctor <run>               check that the instance is ours, current and healthy
  kioku-verify token <run> [scopes] [vaults]  mint a PAT (default: memory:read,memory:write,memory:admin on personal)
  kioku-verify mcp <run> <tool> [json]    call an MCP tool with the run's PAT
  kioku-verify rpc <run> <method> [json]  send any MCP JSON-RPC method with the run's PAT
  kioku-verify context <run> [query]      GET /api/context?<query> with the run's PAT
  kioku-verify export <run> [query]       GET /api/export?<query> with the run's PAT, save the zip, print its path
  kioku-verify session <run>              sign a dashboard session cookie for the allowlisted user
  kioku-verify api <run> <method> <path> [json]   call /api/v1<path> with the run's session (and CSRF for writes)
  kioku-verify http <run> <method> <path> [curl args...]   raw request, response saved as evidence
  kioku-verify mirror <run> <note path>   print the R2 mirror file of a note
  kioku-verify down <run>                 stop the instance and delete its state; evidence stays`

function fail(message) {
  console.error(`kioku-verify: ${message}`)
  process.exit(1)
}

function runPaths(run) {
  if (!/^[\w-]+$/.test(run ?? ''))
    fail(`bad run id ${JSON.stringify(run)}\n${usage}`)
  const dir = join(runsDir, run)
  if (!existsSync(join(dir, 'run.json')))
    fail(`no run ${run} in ${runsDir}`)
  return {
    dir,
    state: join(dir, 'state'),
    evidence: join(dir, 'evidence'),
    meta: JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')),
  }
}

function saveEvidence(run, label, content) {
  const { evidence } = runPaths(run)
  const index = String(readdirSync(evidence).filter(name => name.endsWith('.txt')).length + 1).padStart(3, '0')
  const file = join(evidence, `${index}-${label.replace(/\W+/g, '_').slice(0, 60)}.txt`)
  writeFileSync(file, content)
  return file
}

function freePort() {
  return new Promise((done, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => done(port))
    })
  })
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  }
  catch {
    return false
  }
}

async function health(origin) {
  try {
    const response = await fetch(`${origin}/api/health`)
    return { status: response.status, body: await response.text() }
  }
  catch (error) {
    return {
      status: 0,
      body: String(error),
    }
  }
}

async function servesDashboard(origin) {
  try {
    const response = await fetch(`${origin}/vaults/personal/notes`, {
      headers: { 'accept': 'text/html', 'sec-fetch-mode': 'navigate' },
    })
    return response.ok && (await response.text()).includes('id="app"')
  }
  catch {
    return false
  }
}

function listenerPids(port) {
  try {
    return execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number)
  }
  catch {
    return []
  }
}

function listenerGroups(port) {
  const groups = listenerPids(port).map(pid => Number(execFileSync('ps', [
    '-o',
    'pgid=',
    '-p',
    String(pid),
  ], { encoding: 'utf8' }).trim()))
  return [
    ...new Set(groups),
  ]
}

function groupAlive(group) {
  try {
    process.kill(-group, 0)
    return true
  }
  catch {
    return false
  }
}

function descendsFrom(pid, ancestor) {
  for (let current = pid; current > 1;) {
    if (current === ancestor)
      return true
    current = Number(execFileSync('ps', [
      '-o',
      'ppid=',
      '-p',
      String(current),
    ], { encoding: 'utf8' }).trim() || 0)
  }
  return false
}

function headRevision() {
  return execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
}

function viteConfig({ dir, port, origin }) {
  return `import { cloudflare } from ${JSON.stringify(join(worker, 'node_modules/@cloudflare/vite-plugin'))}
import { dashboard } from ${JSON.stringify(join(repo, 'packages/dashboard/plugins.ts'))}

export default {
  root: ${JSON.stringify(worker)},
  envDir: ${JSON.stringify(dir)},
  cacheDir: ${JSON.stringify(join(dir, 'vite-cache'))},
  server: { host: '127.0.0.1', port: ${port}, strictPort: true },
  plugins: [
    ...dashboard(),
    cloudflare({
      persistState: { path: ${JSON.stringify(join(dir, 'state'))} },
      types: { generate: false },
      config: loaded => ({
        ...loaded,
        worker: { ...loaded.worker, env: { ...loaded.worker.env, PUBLIC_ORIGIN: { type: 'text', value: ${JSON.stringify(origin)} } } },
      }),
    }),
  ],
}
`
}

async function up() {
  const run = `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${randomBytes(3).toString('hex')}`
  const dir = join(runsDir, run)
  mkdirSync(join(dir, 'evidence'), { recursive: true })
  const port = await freePort()
  const origin = `http://localhost:${port}`
  writeFileSync(join(dir, '.dev.vars'), [
    'GITHUB_CLIENT_ID=verify-client',
    'GITHUB_CLIENT_SECRET=verify-secret',
    `COOKIE_SECRET=${randomBytes(32).toString('hex')}`,
    `ALLOWED_GITHUB_IDS=${verifyGithubId}`,
    '',
  ].join('\n'))
  writeFileSync(join(dir, 'vite.config.mjs'), viteConfig({ dir, port, origin }))
  const log = openSync(join(dir, 'dev.log'), 'a')
  const child = spawn(cf, [
    'dev',
    '--',
    '--config',
    join(dir, 'vite.config.mjs'),
  ], {
    cwd: worker,
    detached: true,
    stdio: ['ignore', log, log],
  })
  child.unref()
  const meta = {
    run,
    pid: child.pid,
    groups: [],
    port,
    origin,
    revision: headRevision(),
    startedAt: new Date().toISOString(),
  }
  const writeMeta = () => writeFileSync(join(dir, 'run.json'), JSON.stringify(meta, null, 2))
  writeMeta()

  const deadline = Date.now() + 120_000
  let last = 'no answer'
  while (Date.now() < deadline) {
    if (!alive(child.pid))
      fail(`cf dev exited during startup; see ${join(dir, 'dev.log')}; run: kioku-verify down ${run}`)
    const { status, body } = await health(origin)
    last = `${status} ${body}`
    if (status === 200 && isReady(body)) {
      meta.groups = listenerGroups(port)
      writeMeta()
      console.log(run)
      console.error(`ready at ${origin} (pid ${child.pid}, listener groups ${meta.groups.join(', ')}); health ${body}`)
      return
    }
    await new Promise(done => setTimeout(done, 500))
  }
  fail(`not ready after 120 s (last /api/health: ${last.slice(0, 300)}); see ${join(dir, 'dev.log')}; run: kioku-verify down ${run}`)
}

function isReady(body) {
  try {
    const { ok, vaults } = JSON.parse(body)
    return ok === true && Array.isArray(vaults) && vaults.length > 0 && vaults.every(vault => vault.fts === true && vault.trigram === true)
  }
  catch {
    return false
  }
}

async function doctor(run) {
  const { meta } = runPaths(run)
  const problems = []
  if (!alive(meta.pid))
    problems.push(`process ${meta.pid} is not running`)
  const owners = listenerPids(meta.port)
  if (owners.length === 0 || !owners.every(pid => descendsFrom(pid, meta.pid)))
    problems.push(`port ${meta.port} is not owned by this run (listeners: ${owners.join(', ') || 'none'})`)
  const revision = headRevision()
  if (revision !== meta.revision)
    problems.push(`HEAD moved from ${meta.revision.slice(0, 7)} to ${revision.slice(0, 7)}; Vite reloads source changes, but restart if you switched branches`)
  if (!readFileSync(join(runPaths(run).dir, 'dev.log'), 'utf8').includes(`Delegating to '${join(worker, 'node_modules/vite/bin/vite.js')}' dev`))
    problems.push('cf dev did not start the Vite dev server of this checkout; restart with kioku-verify up')
  const { status, body } = await health(meta.origin)
  if (status !== 200)
    problems.push(`/api/health returned ${status}: ${body}`)
  if (!await servesDashboard(meta.origin))
    problems.push('a page navigation to /vaults/personal/notes did not return the dashboard index.html')
  console.log(JSON.stringify({
    run,
    origin: meta.origin,
    pid: meta.pid,
    revision: revision.slice(0, 12),
    health: body,
    problems,
  }, null, 2))
  if (problems.length > 0)
    process.exit(1)
}

async function kvNamespaceId(origin, title) {
  const response = await fetch(`${origin}/cdn-cgi/local/explorer/api/storage/kv/namespaces`)
  const namespace = (await response.json()).result?.find(entry => entry.title === title)
  if (!namespace)
    fail(`the run has no local KV namespace ${title}`)
  return namespace.id
}

async function token(run, scopes = 'memory:read,memory:write,memory:admin', vaults = 'personal') {
  const { dir, state, meta } = runPaths(run)
  const plaintext = `kioku_pat_${randomBytes(32).toString('base64url')}`
  const now = Math.floor(Date.now() / 1000)
  const record = JSON.stringify({
    id: randomUUID(),
    name: 'verify',
    scopes: scopes.split(','),
    vaults: vaults.split(','),
    githubId: verifyGithubId,
    login: 'verify',
    createdAt: now,
    expiresAt: now + 86_400,
  })
  const key = `kioku-pat:${createHash('sha256').update(plaintext).digest('hex')}`
  execFileSync(cf, [
    'kv',
    'keys',
    'put',
    key,
    '--local',
    '--persist-to',
    state,
    '--namespace-id',
    await kvNamespaceId(meta.origin, 'OAUTH_KV'),
    '--body',
    record,
    '--metadata',
    record,
  ], { cwd: worker, stdio: 'ignore' })
  appendFileSync(join(dir, 'tokens'), `${scopes} ${plaintext}\n`)
  console.log(plaintext)
}

function tokenFor(run, dir) {
  const path = join(dir, 'tokens')
  const first = existsSync(path)
    ? readFileSync(path, 'utf8').split('\n')[0]
    : ''
  if (!first)
    fail(`run ${run} has no token yet; run: kioku-verify token ${run}`)
  return first.split(' ')[1]
}

async function rpc(run, method, params = '{}', bearer) {
  const { dir, meta } = runPaths(run)
  const request = {
    jsonrpc: '2.0',
    id: Date.now(),
    method,
    params: JSON.parse(params),
  }
  const response = await fetch(`${meta.origin}/mcp`, {
    method: 'POST',
    headers: {
      'authorization': `Bearer ${bearer ?? process.env.KIOKU_VERIFY_TOKEN ?? tokenFor(run, dir)}`,
      'content-type': 'application/json',
      'accept': 'application/json, text/event-stream',
    },
    body: JSON.stringify(request),
  })
  const text = await response.text()
  const data = text.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n') || text
  const file = saveEvidence(run, `${method}-${request.params.name ?? ''}`, `> POST /mcp ${JSON.stringify(request)}\n< HTTP ${response.status}\n${data}\n`)
  console.log(data)
  console.error(`HTTP ${response.status}; evidence ${file}`)
  if (!response.ok)
    process.exit(1)
}

async function context(run, query = '') {
  const { dir, meta } = runPaths(run)
  const path = `/api/context${query
    ? `?${query}`
    : ''}`
  const response = await fetch(`${meta.origin}${path}`, {
    headers: { authorization: `Bearer ${process.env.KIOKU_VERIFY_TOKEN ?? tokenFor(run, dir)}` },
  })
  const text = await response.text()
  const file = saveEvidence(run, `context-${query}`, `> GET ${path} (Authorization: Bearer <run PAT>)\n< HTTP ${response.status}\n< content-type: ${response.headers.get('content-type')}\n${text}\n`)
  console.log(text)
  console.error(`HTTP ${response.status}; evidence ${file}`)
  if (!response.ok)
    process.exit(1)
}

async function exportZip(run, query = '') {
  const { dir, meta } = runPaths(run)
  const path = `/api/export${query
    ? `?${query}`
    : ''}`
  const response = await fetch(`${meta.origin}${path}`, {
    headers: { authorization: `Bearer ${process.env.KIOKU_VERIFY_TOKEN ?? tokenFor(run, dir)}` },
  })
  const headers = [...response.headers].map(([name, value]) => `< ${name}: ${value}`).join('\n')
  const body = Buffer.from(await response.arrayBuffer())
  const file = saveEvidence(run, `export-${query}`, '')
  const zip = response.ok
    ? file.replace(/\.txt$/, '.zip')
    : undefined
  const summary = zip
    ? `zip saved to ${zip} (${body.length} bytes)`
    : body.toString('utf8')
  writeFileSync(file, `> GET ${path} (Authorization: Bearer <run PAT>)\n< HTTP ${response.status}\n${headers}\n${summary}\n`)
  if (zip)
    writeFileSync(zip, body)
  console.log(zip ?? summary)
  console.error(`HTTP ${response.status}; evidence ${file}`)
  if (!response.ok)
    process.exit(1)
}

function devVar(dir, name) {
  const line = readFileSync(join(dir, '.dev.vars'), 'utf8').split('\n').find(entry => entry.startsWith(`${name}=`))
  if (!line)
    fail(`run has no ${name} in .dev.vars`)
  return line.slice(name.length + 1)
}

// Signs the cookie the same way sessionCookie in packages/worker/src/auth/session.ts does (Hono signed cookie, HMAC-SHA256).
function session(run) {
  const { dir } = runPaths(run)
  const value = JSON.stringify({
    sid: randomBytes(32).toString('base64url'),
    githubId: verifyGithubId,
    login: 'verify',
    expiresAt: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
  })
  const signature = createHmac('sha256', devVar(dir, 'COOKIE_SECRET')).update(value).digest('base64')
  const cookie = `__Host-kioku_session=${encodeURIComponent(`${value}.${signature}`)}`
  writeFileSync(join(dir, 'session'), cookie)
  console.log(`session cookie for GitHub ID ${verifyGithubId} saved to ${join(dir, 'session')}`)
}

function sessionFor(run, dir) {
  const path = join(dir, 'session')
  if (!existsSync(path))
    fail(`run ${run} has no session yet; run: kioku-verify session ${run}`)
  return readFileSync(path, 'utf8')
}

async function api(run, method, path, body) {
  const { dir, meta } = runPaths(run)
  const cookie = sessionFor(run, dir)
  const headers = { cookie }
  if (method !== 'GET') {
    const current = await fetch(`${meta.origin}/api/v1/session`, { headers })
    if (!current.ok)
      fail(`GET /api/v1/session answered ${current.status}`)
    headers.origin = meta.origin
    headers['x-kioku-csrf'] = (await current.json()).csrfToken
  }
  if (body !== undefined)
    headers['content-type'] = 'application/json'
  const response = await fetch(`${meta.origin}/api/v1${path}`, {
    method,
    headers,
    ...(body !== undefined && { body }),
  })
  const type = response.headers.get('content-type') ?? ''
  const data = type.startsWith('application/zip')
    ? `<zip, ${(await response.arrayBuffer()).byteLength} bytes>`
    : (await response.text()).replace(/"csrfToken":"[^"]*"/g, '"csrfToken":"<redacted>"')
  const shown = [...response.headers].filter(([name]) => ['content-type', 'content-disposition', 'cache-control'].includes(name)).map(([name, value]) => `< ${name}: ${value}`).join('\n')
  const file = saveEvidence(run, `api-${method}-${path}`, `> ${method} /api/v1${path} (session cookie${method === 'GET'
    ? ''
    : ', Origin, X-Kioku-CSRF'})${body === undefined
    ? ''
    : `\n> ${body}`}\n< HTTP ${response.status}\n${shown}\n${data}\n`)
  console.log(data)
  console.error(`HTTP ${response.status}; evidence ${file}`)
  if (!response.ok)
    process.exit(1)
}

function http(run, method, path, extra) {
  const { meta } = runPaths(run)
  const out = execFileSync('curl', [
    '-sS',
    '-i',
    '-X',
    method,
    `${meta.origin}${path}`,
    ...extra,
  ], { encoding: 'utf8' })
  const file = saveEvidence(run, `${method}-${path}`, `> ${method} ${path} ${extra.join(' ')}\n${out}`)
  console.log(out)
  console.error(`evidence ${file}`)
}

function mirror(run, notePath) {
  const { state } = runPaths(run)
  let out = ''
  try {
    out = execFileSync(cf, [
      'r2',
      'objects',
      'get',
      `notes/personal/${notePath}.md`,
      '--bucket-name',
      'kioku-mirror',
      '--local',
      '--persist-to',
      state,
      '--text',
    ], {
      cwd: worker,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  }
  catch {}
  if (!out) {
    saveEvidence(run, `mirror-missing-${notePath}`, `no R2 object at notes/personal/${notePath}.md\n`)
    fail(`no mirror object for ${notePath}`)
  }
  const file = saveEvidence(run, `mirror-${notePath}`, out)
  console.log(out)
  console.error(`evidence ${file}`)
}

async function down(run) {
  const { dir, meta } = runPaths(run)
  const groups = [
    ...new Set([meta.pid, ...meta.groups]),
  ].filter(groupAlive)
  for (const group of groups)
    process.kill(-group, 'SIGTERM')
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline && (groups.some(groupAlive) || listenerPids(meta.port).length > 0))
    await new Promise(done => setTimeout(done, 250))
  if (listenerPids(meta.port).length > 0)
    fail(`port ${meta.port} still has a listener after 30 s; check it before you kill anything`)
  for (const name of [
    'state',
    '.dev.vars',
    'tokens',
    'session',
    'vite-cache',
  ])
    rmSync(join(dir, name), { recursive: true, force: true })
  console.log(`stopped ${run}; evidence kept in ${join(dir, 'evidence')} and ${join(dir, 'dev.log')}`)
}

const [command, run, ...rest] = process.argv.slice(2)
switch (command) {
  case 'up': await up()
    break
  case 'doctor': await doctor(run)
    break
  case 'token': await token(run, rest[0], rest[1])
    break
  case 'mcp': await rpc(run, 'tools/call', JSON.stringify({
    name: rest[0],
    arguments: JSON.parse(rest[1] ?? '{}'),
  }))
    break
  case 'rpc': await rpc(run, rest[0], rest[1])
    break
  case 'context': await context(run, rest[0])
    break
  case 'export': await exportZip(run, rest[0])
    break
  case 'session': session(run)
    break
  case 'api': await api(run, rest[0], rest[1], rest[2])
    break
  case 'http': http(run, rest[0], rest[1], rest.slice(2))
    break
  case 'mirror': mirror(run, rest[0])
    break
  case 'down': await down(run)
    break
  default: fail(usage)
}
