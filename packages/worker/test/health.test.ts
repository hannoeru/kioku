import { createScheduledController } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import migrations from '../drizzle/migrations.js'
import worker from '../src/index'
import { call, origin, testEnv } from './fixtures/mcp'
import { api, dashboard } from './fixtures/session'

async function vaultHealth() {
  const response = await api(await dashboard(), '/health')
  expect(response.status).toBe(200)
  return response.json<{ ok: boolean, last_snapshot_at: string | null }>()
}

describe('public health', () => {
  it('reports only ok and trigram to a caller without a sign-in', async () => {
    const response = await exports.default.fetch('https://kioku.test/api/health')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      ok: true,
      trigram: true,
    })
  })

  it('limits the requests from one address like the sign-in routes', async () => {
    const address = `203.0.113.${Math.floor(Math.random() * 200) + 1}`
    for (let index = 0; index < 10; index++) {
      expect((await call(`${origin}/api/health`, {
        headers: { 'CF-Connecting-IP': address },
      })).status).toBe(200)
    }

    const limited = await call(`${origin}/api/health`, {
      headers: { 'CF-Connecting-IP': address },
    })

    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBe('60')
  })
})

describe('vault health for the dashboard', () => {
  it('needs a session', async () => {
    const response = await call(`${origin}/api/v1/health`)
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: 'unauthorized' })
  })

  it('reports both FTS tables, the trigram tokenizer, the applied migrations and no snapshot yet', async () => {
    expect(await vaultHealth()).toEqual({
      ok: true,
      fts: true,
      trigram: true,
      migrations: migrations.journal.entries.length,
      last_snapshot_at: null,
    })
  })

  it('reports the time of the last nightly snapshot, which the vault records, so health makes no R2 call', async () => {
    const before = Date.now()
    await worker.scheduled(createScheduledController({
      scheduledTime: new Date(),
    }), testEnv)

    const { last_snapshot_at } = await vaultHealth()

    expect(Date.parse(last_snapshot_at!)).toBeGreaterThanOrEqual(before)
  })
})
