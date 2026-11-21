import { bindings, defineConfig, defineWorker, exports, triggers } from 'cf/config'
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' }

const kioku = defineWorker({
  name: 'kioku',
  entrypoint,
  compatibilityDate: '2026-11-20',
  compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
  observability: { enabled: true },
  exports: {
    VaultDurableObject: exports.durableObject({ storage: 'sqlite' }),
    DailyLimits: exports.durableObject({ storage: 'sqlite' }),
  },
  triggers: [
    triggers.queue({ name: 'kioku-index', maxBatchSize: 10, maxRetries: 5 }),
  ],
})

const devOrigin = 'http://localhost:8788'
const productionOrigin = 'http://localhost:8788'

export default defineConfig(({ mode }) => {
  const publicOrigin = mode === 'production'
    ? productionOrigin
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
        VAULT: bindings.durableObject({ worker: kioku, exportName: 'VaultDurableObject' as const }),
        DAILY_LIMITS: bindings.durableObject({ worker: kioku, exportName: 'DailyLimits' as const }),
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
