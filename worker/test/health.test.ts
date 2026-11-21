import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import migrations from '../drizzle/migrations.js'

// The first call through exports.default starts the Worker, which takes seconds when all test files start together.
describe('health', () => {
  it('reports both FTS tables, the trigram tokenizer and the applied migrations of the default vault', async () => {
    const response = await exports.default.fetch('https://kioku.test/api/health')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      ok: true,
      vault: { fts: true, trigram: true, migrations: migrations.journal.entries.length },
    })
  }, 15_000)
})
