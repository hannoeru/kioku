import { createScheduledController } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import migrations from '../drizzle/migrations.js'
import worker from '../src/index'
import { vaultRegistry } from '../src/vault/registry'
import { testEnv } from './fixtures/mcp'

async function health() {
  const response = await exports.default.fetch('https://kioku.test/api/health')
  expect(response.status).toBe(200)
  return response.json()
}

describe('health', () => {
  it('reports both FTS tables, the trigram tokenizer, the applied migrations and no snapshot yet for every registered vault', async () => {
    await vaultRegistry(env).create('work')
    const vault = (name: string, isDefault: boolean) => ({
      name,
      default: isDefault,
      fts: true,
      trigram: true,
      migrations: migrations.journal.entries.length,
      last_snapshot_at: null,
    })
    expect(await health()).toEqual({
      ok: true,
      vaults: [
        vault('personal', true),
        vault('work', false),
      ],
    })
  })

  it('reports the time of the last nightly snapshot, which the vault records, so health makes no R2 call', async () => {
    const before = Date.now()
    await worker.scheduled(createScheduledController({
      scheduledTime: new Date(),
    }), testEnv)

    const { vaults: [vault] } = await health() as { vaults: { last_snapshot_at: string }[] }

    expect(Date.parse(vault!.last_snapshot_at)).toBeGreaterThanOrEqual(before)
  })
})
