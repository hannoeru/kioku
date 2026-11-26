import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      config: true,
      miniflare: {
        outboundService: 'outbound',
        serviceBindings: {
          AI: { name: 'fake-semantic', entrypoint: 'FakeAi' },
        },
        workers: [
          {
            name: 'fake-semantic',
            modules: true,
            scriptPath: './test/fakes/semantic.mjs',
            compatibilityDate: '2026-11-20',
          },
          {
            name: 'outbound',
            modules: true,
            scriptPath: './test/fakes/outbound.mjs',
            compatibilityDate: '2026-11-20',
          },
        ],
      },
    }),
  ],
  test: {
    setupFiles: ['./test/setup.ts'],
    testTimeout: 15_000,
  },
})
