// @vitest-environment node
import { build } from 'vite'
import { describe, expect, it } from 'vite-plus/test'
import { dashboard } from '../plugins.ts'

function buildEntry(code: string) {
  return build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      dashboard(),
      {
        name: 'entry',
        resolveId: id => id === 'virtual:entry'
          ? '\0entry'
          : undefined,
        load: id => id === '\0entry'
          ? code
          : undefined,
      },
    ],
    build: {
      write: false,
      rolldownOptions: { input: 'virtual:entry' },
    },
  })
}

describe('the dashboard CSP patches', () => {
  it('fail the build when @nuxt/ui no longer loads a patched runtime file', async () => {
    await expect(buildEntry('export const nothing = 1')).rejects.toThrow(/@nuxt\/ui no longer loads runtime\/plugins\/colors\.js/)
  }, 60_000)

  it('pass the build when the dashboard entry loads every patched file', async () => {
    await expect(buildEntry(`import '/dashboard/src/main.ts'`)).resolves.toBeDefined()
  }, 120_000)
})
