import { createScheduledController } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import migrations from '../drizzle/migrations.js'
import worker from '../src/index'
import { testEnv } from './fixtures/mcp'

async function health() {
  const response = await exports.default.fetch('https://kioku.test/api/health')
  expect(response.status).toBe(200)
  return response.json()
}

describe('health', () => {
  it('reports both FTS tables, the trigram tokenizer, the applied migrations and no snapshot yet for the default vault', async () => {
    expect(await health()).toEqual({
      ok: true,
      vault: {
        fts: true,
        trigram: true,
        migrations: migrations.journal.entries.length,
        last_snapshot_at: null,
      },
    })
  })

  it('reports the time of the last nightly snapshot, which the vault records, so health makes no R2 call', async () => {
    const before = Date.now()
    await worker.scheduled(createScheduledController({
      scheduledTime: new Date(),
    }), testEnv)

    const { vault } = await health() as { vault: { last_snapshot_at: string } }

    expect(Date.parse(vault.last_snapshot_at)).toBeGreaterThanOrEqual(before)
  })
})
