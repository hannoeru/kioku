import type { AuthBindings } from '../auth/routes'
import { Hono } from 'hono'
import { vaultStub } from '../vault/stub'
import { authenticatePat, noStore, refuseVault } from './pat'

export function reindexRoutes() {
  const app = new Hono<{ Bindings: AuthBindings }>()

  app.post('/api/reindex', async (c) => {
    const access = await authenticatePat(c.env, c.req.header('Authorization'))
    if (access instanceof Response)
      return access
    const { record } = access
    const vault = c.req.query('vault') ?? record.vaults[0]!
    const refused = refuseVault(record, 'memory:admin', vault)
    if (refused)
      return refused
    const { enqueued } = await vaultStub(c.env, vault).reindex()
    return c.json({ vault, enqueued }, 200, noStore)
  })

  return app
}
