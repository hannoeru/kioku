import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { contextRoutes } from '../src/api/context'
import { call, origin, patConnection, testEnv } from './fixtures/mcp'
import { testVaultName } from './fixtures/vault'

const routes: [method: string, path: string, scope: 'memory:read' | 'memory:write' | 'memory:admin'][] = [
  ['GET', '/api/context', 'memory:read'],
  ['GET', '/api/export', 'memory:read'],
  ['POST', '/api/import', 'memory:write'],
  ['POST', '/api/reindex', 'memory:admin'],
  ['GET', '/api/collections', 'memory:read'],
  ['PUT', '/api/collections/handbook', 'memory:write'],
]

async function expectApiError(response: Response, status: number, error: string) {
  expect(response.status).toBe(status)
  expect(response.headers.get('Content-Type')).toMatch(/^application\/json/)
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  const body = await response.json<Record<string, unknown>>()
  expect(body).toEqual({
    error,
    message: expect.any(String),
  })
  return body.message as string
}

describe('pAT REST errors', () => {
  it('answers 401 on every PAT route as JSON unauthorized, with the WWW-Authenticate challenge', async () => {
    for (const [method, path] of routes) {
      const response = await call(`${origin}${path}`, {
        method,
        headers: { Authorization: 'Bearer nope' },
      })
      await expectApiError(response, 401, 'unauthorized')
      expect(response.headers.get('WWW-Authenticate'), path).toBe('Bearer realm="kioku", error="invalid_token"')
    }
  })

  it('answers a missing scope and a vault that the token lacks as JSON forbidden on every PAT route', async () => {
    const { token: reader } = await patConnection(['memory:read'])
    const { token: admin } = await patConnection(['memory:admin'])
    for (const [method, path, scope] of routes) {
      if (scope !== 'memory:read') {
        const missingScope = await call(`${origin}${path}`, {
          method,
          headers: { Authorization: `Bearer ${reader}` },
        })
        expect(await expectApiError(missingScope, 403, 'forbidden'), path).toBe(`This token does not have the ${scope} scope.`)
      }
      const otherVault = await call(`${origin}${path}?vault=someone-else`, {
        method,
        headers: { Authorization: `Bearer ${admin}` },
      })
      expect(await expectApiError(otherVault, 403, 'forbidden'), path).toContain('Vault "someone-else" is not available to this token')
    }
  })

  it('answers a bad request as JSON invalid_request on context and import', async () => {
    const { token } = await patConnection(['memory:write'])
    const context = await call(`${origin}/api/context?budget_tokens=5`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(await expectApiError(context, 400, 'invalid_request')).toContain('budget_tokens')
    const imported = await call(`${origin}/api/import`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: 'not json',
    })
    expect(await expectApiError(imported, 400, 'invalid_request')).toBe('The request body is not JSON.')
  })

  it('answers JSON internal when the MCP endpoint behind /api/context fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { token } = await patConnection(['memory:read'], [
      testVaultName(),
    ])
    const app = contextRoutes(origin, {
      fetch: async () => new Response('upstream broke', { status: 502 }),
    })
    const ctx = createExecutionContext()
    const response = await app.fetch(new Request(`${origin}/api/context`, {
      headers: { Authorization: `Bearer ${token}` },
    }), {
      ...env,
      ...testEnv,
    }, ctx)
    await waitOnExecutionContext(ctx)
    expect(await expectApiError(response, 500, 'internal')).toBe('Kioku could not load the context. Try again later.')
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })
})
