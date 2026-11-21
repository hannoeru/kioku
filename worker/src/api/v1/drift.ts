import type { MiddlewareHandler } from 'hono'
import type { ApiError, DriftReport } from './contract'
import { Hono } from 'hono'
import { defaultVaults } from '../../auth/props'
import { vaultStub } from '../../vault/stub'

// Mount under API_BASE with the session middleware: app.route(API_BASE, driftRoutes(requireSession)).
export function driftRoutes(requireSession: MiddlewareHandler) {
  const app = new Hono<{ Bindings: Env }>()

  app.get('/vaults/:vault/drift', requireSession, async (c) => {
    const vault = c.req.param('vault')
    c.header('Cache-Control', 'no-store')
    if (!defaultVaults.includes(vault))
      return c.json<ApiError>({ error: 'not_found', message: `vault ${vault} does not exist` }, 404)
    return c.json<DriftReport>(await vaultStub(c.env, vault).drift())
  })

  return app
}
