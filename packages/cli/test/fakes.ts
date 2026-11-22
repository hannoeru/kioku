import type { Io, RunOptions, RunResult, Session } from '../src/session.ts'
import { generateKeyPairSync } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createSession } from '../src/session.ts'

export const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url))

export interface Call {
  command: string
  args: string[]
  options: RunOptions
}

export type Reply = RunResult | unknown[] | Record<string, unknown> | ((call: Call) => RunResult | Promise<RunResult>)

export function ok(value: unknown): RunResult {
  return {
    code: 0,
    stdout: typeof value === 'string'
      ? value
      : JSON.stringify(value),
    stderr: '',
  }
}

export function apiError(code: number, message = 'API error'): RunResult {
  return { code: 1, stdout: '', stderr: `┌ APIError\n│ [${code}] ${message}\n└` }
}

function toResult(reply: Reply): RunResult {
  return typeof reply === 'object' && reply !== null && 'code' in reply && 'stdout' in reply
    ? reply as RunResult
    : ok(reply)
}

export interface Fake {
  session: Session
  calls: Call[]
  output: string[]
  requests: { url: string, init?: RequestInit }[]
  cf: (prefix: string, reply: Reply) => void
  command: (command: string, prefix: string, reply: Reply) => void
  http: (match: string, respond: (url: string, init?: RequestInit) => Response | Promise<Response>) => void
  answers: Record<string, string | boolean>
  listen: (listener: (message: string) => void) => void
  cfCalls: () => string[]
}

export function fake(options: { dryRun?: boolean } = {}): Fake {
  const routes: { command?: string, prefix: string, reply: Reply }[] = []
  const httpRoutes: { match: string, respond: (url: string, init?: RequestInit) => Response | Promise<Response> }[] = []
  const calls: Call[] = []
  const output: string[] = []
  const requests: { url: string, init?: RequestInit }[] = []
  const answers: Record<string, string | boolean> = {}
  let onInfo: ((message: string) => void) | undefined

  function answer(question: string): string | boolean | undefined {
    const key = Object.keys(answers).find(k => question.includes(k))
    return key === undefined
      ? undefined
      : answers[key]
  }

  const io: Io = {
    info: (message) => {
      output.push(message)
      onInfo?.(message)
    },
    ask: async (question, fallback) => {
      const value = answer(question) ?? fallback
      if (typeof value !== 'string')
        throw new TypeError(`No answer for "${question}"`)
      return value
    },
    confirm: async (question, fallback) => {
      const value = answer(question)
      return typeof value === 'boolean'
        ? value
        : fallback
    },
    secret: async (question) => {
      const value = answer(question)
      if (typeof value !== 'string')
        throw new TypeError(`No secret for "${question}"`)
      return value
    },
  }

  const session = createSession({
    io,
    sleep: async () => {},
    run: async (command, args, runOptions = {}) => {
      const call = { command, args, options: runOptions }
      calls.push(call)
      const isCf = command.endsWith('/cf')
      const line = args.join(' ')
      const route = routes.findLast(r => (r.command === undefined
        ? isCf
        : r.command === command) && line.startsWith(r.prefix))
      if (!route)
        return { code: 1, stdout: '', stderr: `no fake for ${command} ${line}` }
      return typeof route.reply === 'function'
        ? route.reply(call)
        : toResult(route.reply)
    },
    fetch: async (input, init) => {
      const url = String(input)
      requests.push({ url, init })
      const route = httpRoutes.findLast(r => url.includes(r.match))
      if (!route)
        throw new Error(`no fake for ${url}`)
      return route.respond(url, init)
    },
  }, options.dryRun ?? false)

  return {
    session,
    calls,
    output,
    requests,
    answers,
    cf: (prefix, reply) => routes.push({ prefix, reply }),
    command: (command, prefix, reply) => routes.push({ command, prefix, reply }),
    http: (match, respond) => httpRoutes.push({ match, respond }),
    cfCalls: () => calls.filter(c => c.command.endsWith('/cf')).map(c => c.args.join(' ')),
    listen: (listener) => {
      onInfo = listener
    },
  }
}

export const ACCOUNT = { id: 'acc123', name: 'Test account' }

export function healthy(f: Fake): void {
  f.http('/api/health', () => Response.json({
    ok: true,
    vaults: [
      {
        name: 'personal',
        default: true,
        fts: true,
        trigram: true,
        migrations: 3,
        last_snapshot_at: null,
      },
    ],
  }))
  f.http('/mcp', () => new Response('unauthorized', { status: 401 }))
}

export function existingAccount(f: Fake): void {
  f.cf('auth whoami', {
    authenticated: true,
    accounts: [ACCOUNT],
  })
  f.cf('workers list', [
    {
      name: 'other',
      subdomain: { url: 'https://other.example-sub.workers.dev' },
    },
  ])
  f.cf('vectorize list', [
    {
      name: 'kioku-notes',
      config: { dimensions: 1024, metric: 'cosine' },
    },
  ])
  f.cf('vectorize metadata-index list', {
    metadataIndexes: [
      { propertyName: 'type' },
      { propertyName: 'status' },
      { propertyName: 'path_prefix' },
    ],
  })
  f.cf('workers secrets list', [
    'GITHUB_CLIENT_ID',
    'GITHUB_CLIENT_SECRET',
    'COOKIE_SECRET',
    'ALLOWED_GITHUB_IDS',
  ].map(name => ({ name, type: 'secret_text' })))
  f.cf('deploy', ok(''))
  f.cf('workers secrets bulk-edit', ok('{}'))
  f.command('gh', 'api user', ok('16288797\toctocat'))
  healthy(f)
}

export function freshAccount(f: Fake): void {
  f.cf('auth whoami', {
    authenticated: true,
    accounts: [ACCOUNT],
  })
  f.cf('workers list', [])
  f.cf('vectorize list', [])
  f.cf('vectorize create', ok('{}'))
  f.cf('vectorize metadata-index create', ok('{}'))
  f.cf('workers secrets list', apiError(10007, 'This Worker does not exist on your account.'))
  f.cf('deploy', ok(''))
  f.cf('workers secrets bulk-edit', ok('{}'))
  f.command('gh', 'api user', ok('16288797\toctocat'))
  healthy(f)
}

export const { privateKey: PKCS1_PEM, publicKey: PUBLIC_PEM } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})

export function convertedApp(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 4242,
    slug: 'kioku-octocat',
    html_url: 'https://github.com/apps/kioku-octocat',
    client_id: 'Iv1.client',
    client_secret: 'github-client-secret',
    pem: PKCS1_PEM,
    webhook_secret: 'github-made-webhook-secret',
    ...overrides,
  }
}
