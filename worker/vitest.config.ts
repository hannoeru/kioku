import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      config: true,
      miniflare: {
        outboundService: 'fake-github',
        serviceBindings: {
          AI: { name: 'fake-semantic', entrypoint: 'FakeAi' },
          VECTORIZE: { name: 'fake-semantic', entrypoint: 'FakeVectorize' },
          FAKE_GITHUB: { name: 'fake-github', entrypoint: 'FakeGitHub' },
        },
        workers: [
          {
            name: 'fake-semantic',
            modules: true,
            scriptPath: './test/fakes/semantic.mjs',
            compatibilityDate: '2026-11-20',
          },
          {
            name: 'fake-github',
            modules: true,
            scriptPath: './test/fakes/github.mjs',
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
