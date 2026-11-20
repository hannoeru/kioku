import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

describe('health', () => {
  it('reports ok on /api/health', async () => {
    const response = await exports.default.fetch('https://kioku.test/api/health')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
  })
})
