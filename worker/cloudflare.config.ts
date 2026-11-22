import { bindings, defineConfig, defineWorker, exports, triggers } from 'cf/config'
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' }

const kioku = defineWorker({
  name: 'kioku',
  entrypoint,
  compatibilityDate: '2026-11-20',
  compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
  observability: { enabled: true },
  assets: {
    notFoundHandling: 'single-page-application',
    runWorkerFirst: [
      '/api/*',
      '/mcp',
      '/oauth/*',
      '/authorize',
      '/login',
      '/recover',
      '/.well-known/*',
    ],
  },
  exports: {
    VaultDurableObject: exports.durableObject({ storage: 'sqlite' }),
    DailyLimits: exports.durableObject({ storage: 'sqlite' }),
    VaultRegistry: exports.durableObject({ storage: 'sqlite' }),
    GitSync: exports.durableObject({ storage: 'sqlite' }),
  },
  triggers: [
    triggers.queue({ name: 'kioku-index', maxBatchSize: 10, maxRetries: 5 }),
    // 03:00 in Asia/Tokyo: the nightly snapshot and reconcile (worker/src/ops/).
    triggers.scheduled({ schedule: '0 18 * * *' }),
  ],
})

const devOrigin = 'http://localhost:8788'

// eslint-disable-next-line node/prefer-global/process -- the worker has no @types/node, but Node evaluates this file
const { env: processEnv } = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process

function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname)
}

function productionOrigin(): string {
  const value = processEnv.KIOKU_PUBLIC_ORIGIN
  if (!value)
    throw new Error('KIOKU_PUBLIC_ORIGIN is not set. Set it to the public origin of Kioku, for example KIOKU_PUBLIC_ORIGIN=https://kioku.example.com, before cf build or cf deploy.')
  const url = URL.parse(value)
  const secure = url?.protocol === 'https:' || (url?.protocol === 'http:' && isLoopback(url.hostname))
  if (!url || !secure || url.pathname !== '/' || url.search || url.hash || url.username || url.password)
    throw new Error(`KIOKU_PUBLIC_ORIGIN must be an https origin with no path, for example https://kioku.example.com (http is allowed only for localhost). Got ${JSON.stringify(value)}.`)
  return url.origin
}

export default defineConfig(({ mode }) => {
  const publicOrigin = mode === 'production'
    ? productionOrigin()
    : devOrigin
  return {
    worker: {
      ...kioku,
      env: {
        PUBLIC_ORIGIN: bindings.text(publicOrigin),
        GITHUB_CLIENT_ID: bindings.secret(),
        GITHUB_CLIENT_SECRET: bindings.secret(),
        COOKIE_SECRET: bindings.secret(),
        ALLOWED_GITHUB_IDS: bindings.secret(),
        // Optional, so production declares nothing: a declared secret must exist before cf deploy, and an undeclared one is not loaded from .dev.vars.
        BREAK_GLASS_TOKEN: mode !== 'production' && bindings.secret(),
        // Optional in the same way: Git sync (docs/sync.md) is off for a vault until all four exist and GITHUB_SYNC_REPOS lists it.
        GITHUB_SYNC_APP_ID: mode !== 'production' && bindings.secret(),
        GITHUB_SYNC_PRIVATE_KEY: mode !== 'production' && bindings.secret(),
        GITHUB_SYNC_WEBHOOK_SECRET: mode !== 'production' && bindings.secret(),
        GITHUB_SYNC_REPOS: mode !== 'production' && bindings.secret(),
        VAULT: bindings.durableObject({ worker: kioku, exportName: 'VaultDurableObject' as const }),
        DAILY_LIMITS: bindings.durableObject({ worker: kioku, exportName: 'DailyLimits' as const }),
        VAULT_REGISTRY: bindings.durableObject({ worker: kioku, exportName: 'VaultRegistry' as const }),
        GIT_SYNC: bindings.durableObject({ worker: kioku, exportName: 'GitSync' as const }),
        BURST_LIMITER: bindings.rateLimit({
          namespace: '1001',
          simple: { limit: 10, period: 60 },
        }),
        OAUTH_KV: bindings.kv(),
        MIRROR: bindings.r2({ name: 'kioku-mirror' }),
        INDEX_QUEUE: bindings.queue({ name: 'kioku-index' }),
        AI: bindings.ai(),
        VECTORIZE: bindings.vectorize({ name: 'kioku-notes' }),
      },
    },
  }
})
