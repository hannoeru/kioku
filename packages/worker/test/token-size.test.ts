import { describe, expect, it } from 'vitest'
import { api, dashboard } from './fixtures/session'

describe('token size', () => {
  it('refuses with 400 invalid_request a token whose record would not fit in 1,024 bytes of KV metadata, and stores nothing', async () => {
    const session = await dashboard()
    const vaults = Array.from({ length: 16 }, (_, index) => `v${String(index).padStart(2, '0')}${'x'.repeat(29)}`)
    for (const name of vaults) {
      expect((await api(session, '/vaults', {
        method: 'POST',
        body: { name },
      })).status).toBe(201)
    }

    const response = await api(session, '/tokens', {
      method: 'POST',
      body: {
        name: '記'.repeat(100),
        scopes: ['memory:read'],
        vaults,
      },
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      error: 'invalid_request',
      message: expect.stringContaining('1024 bytes'),
    })
    expect((await (await api(session, '/tokens')).json<{ tokens: unknown[] }>()).tokens).toEqual([])
  })
})
